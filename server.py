#!/usr/bin/env python3
"""Flowdeck - local server (Python standard library only).

* serves the app from ./app
* keeps your data in ./data/db.json, with one dated backup per day in ./data/backups
* fetches calendar feeds (ICS links from Outlook, Google, iCloud...) for the app,
  because a browser page is not allowed to read them directly (CORS)
* signs you in to Microsoft 365 for two-way Outlook / To Do sync (OAuth 2.0
  authorization code + PKCE, public client, no secret). The sign-in token is
  kept in ./data/ms_auth.json, encrypted for your Windows user account.

    python server.py               start on http://localhost:5180
    python server.py --open        start and open the app in its own window
    python server.py --open --browser   ...or in a normal browser tab
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import html
import ipaddress
import json
import os
import re
import secrets
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from datetime import date
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


def _is_loopback(host: str) -> bool:
    """True if host resolves to this machine (keeps the feed proxy off local services)."""
    try:
        infos = socket.getaddrinfo(host, None)
    except OSError:
        return False  # let the fetch report the DNS error
    for info in infos:
        try:
            ip = ipaddress.ip_address(info[4][0].split("%")[0])
        except ValueError:
            continue
        if ip.is_loopback or ip.is_unspecified:
            return True
    return False

ROOT = Path(__file__).resolve().parent
APP_DIR = ROOT / "app"
DATA_DIR = ROOT / "data"
DB_FILE = DATA_DIR / "db.json"
BACKUP_DIR = DATA_DIR / "backups"
KEEP_BACKUPS = 30
MAX_BODY = 50 * 1024 * 1024
MAX_FEED = 15 * 1024 * 1024
API_HEADER = "X-Flowdeck"
STATIC_ONLY = False
LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}

_db_lock = threading.Lock()


def read_db() -> bytes | None:
    try:
        return DB_FILE.read_bytes()
    except FileNotFoundError:
        return None


def write_db(raw: bytes) -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    with _db_lock:
        _daily_backup()
        tmp = DB_FILE.with_suffix(".tmp")
        tmp.write_bytes(raw)
        os.replace(tmp, DB_FILE)  # atomic: never leaves a half-written file


def _daily_backup() -> None:
    if not DB_FILE.exists():
        return
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    target = BACKUP_DIR / f"db-{date.today().isoformat()}.json"
    if target.exists():
        return
    shutil.copy2(DB_FILE, target)
    for old in sorted(BACKUP_DIR.glob("db-*.json"))[:-KEEP_BACKUPS]:
        old.unlink(missing_ok=True)


# ---------------------------------------------------------------------------
# Microsoft 365 sign-in (for Outlook calendar + Microsoft To Do sync)
#
# The app registration is the user's own ("Mobile and desktop applications",
# redirect http://localhost:<port>/auth/callback). Tokens never leave this
# machine; the page only ever receives short-lived access tokens.
# ---------------------------------------------------------------------------
MS_AUTH_FILE = DATA_DIR / "ms_auth.json"
MS_LOGIN = "https://login.microsoftonline.com"
MS_SCOPES = "openid profile offline_access User.Read Calendars.ReadWrite Tasks.ReadWrite"
MS_PENDING_TTL = 15 * 60
GUID_RE = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
TENANT_RE = re.compile(r"^(common|organizations|consumers|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+)$")

_ms_lock = threading.Lock()
_ms_pending: dict[str, dict] = {}


class MsAuthError(Exception):
    def __init__(self, code: str, message: str, status: int = 401):
        super().__init__(message)
        self.code, self.message, self.status = code, message, status


def _dpapi(data: bytes, protect: bool) -> bytes:
    """Encrypt/decrypt with Windows DPAPI (tied to the current Windows user)."""
    import ctypes
    from ctypes import wintypes

    class Blob(ctypes.Structure):
        _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]

    crypt32, kernel32 = ctypes.windll.crypt32, ctypes.windll.kernel32
    fn = crypt32.CryptProtectData if protect else crypt32.CryptUnprotectData
    fn.argtypes = [ctypes.POINTER(Blob), ctypes.c_wchar_p, ctypes.POINTER(Blob), ctypes.c_void_p,
                   ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(Blob)]
    fn.restype = wintypes.BOOL
    kernel32.LocalFree.argtypes = [ctypes.c_void_p]
    buf = ctypes.create_string_buffer(data, len(data))
    blob_in = Blob(len(data), ctypes.cast(buf, ctypes.POINTER(ctypes.c_char)))
    blob_out = Blob()
    ok = fn(ctypes.byref(blob_in), "Flowdeck" if protect else None, None, None, None, 0x1, ctypes.byref(blob_out))
    if not ok:
        raise OSError("Windows could not " + ("encrypt" if protect else "decrypt") + " the sign-in token")
    try:
        return ctypes.string_at(blob_out.pbData, blob_out.cbData)
    finally:
        kernel32.LocalFree(blob_out.pbData)


def ms_load() -> dict | None:
    try:
        raw = MS_AUTH_FILE.read_bytes()
    except FileNotFoundError:
        return None
    try:
        if raw.startswith(b"DPAPI1\n"):
            raw = _dpapi(base64.b64decode(raw[7:]), protect=False)
        return json.loads(raw)
    except (OSError, ValueError):
        return None  # unreadable (e.g. copied from another PC): treat as signed out


def ms_save(data: dict) -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    raw = json.dumps(data).encode("utf-8")
    if sys.platform == "win32":
        raw = b"DPAPI1\n" + base64.b64encode(_dpapi(raw, protect=True))
    tmp = MS_AUTH_FILE.with_suffix(".tmp")
    tmp.write_bytes(raw)
    try:
        os.chmod(tmp, 0o600)
    except OSError:
        pass
    os.replace(tmp, MS_AUTH_FILE)


def ms_clear() -> None:
    MS_AUTH_FILE.unlink(missing_ok=True)


def _b64url(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode("ascii")


def _jwt_claims(token: str) -> dict:
    """Read (not verify) the claims of the id_token, only to show who is signed in."""
    try:
        part = token.split(".")[1]
        return json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))
    except (IndexError, ValueError):
        return {}


def ms_redirect_uri(port: int) -> str:
    return f"http://localhost:{port}/auth/callback"


def ms_begin(client_id: str, tenant: str, port: int) -> str:
    if not GUID_RE.match(client_id or ""):
        raise MsAuthError("bad_client_id", "The Application (client) ID should look like 1a2b3c4d-....-............ (36 characters).", 400)
    tenant = (tenant or "common").strip()
    if not TENANT_RE.match(tenant):
        raise MsAuthError("bad_tenant", "Directory (tenant) should be 'common', a tenant ID or a domain like contoso.com.", 400)
    verifier = _b64url(secrets.token_bytes(48))
    challenge = _b64url(hashlib.sha256(verifier.encode("ascii")).digest())
    state = secrets.token_urlsafe(24)
    now = time.time()
    with _ms_lock:
        for k in [k for k, v in _ms_pending.items() if now - v["created"] > MS_PENDING_TTL]:
            del _ms_pending[k]
        _ms_pending[state] = {"verifier": verifier, "client_id": client_id, "tenant": tenant,
                              "redirect": ms_redirect_uri(port), "created": now}
    query = urllib.parse.urlencode({
        "client_id": client_id, "response_type": "code", "redirect_uri": ms_redirect_uri(port),
        "response_mode": "query", "scope": MS_SCOPES, "state": state, "prompt": "select_account",
        "code_challenge": challenge, "code_challenge_method": "S256",
    })
    return f"{MS_LOGIN}/{urllib.parse.quote(tenant)}/oauth2/v2.0/authorize?{query}"


def _ms_token_request(tenant: str, form: dict) -> dict:
    req = urllib.request.Request(
        f"{MS_LOGIN}/{urllib.parse.quote(tenant)}/oauth2/v2.0/token",
        data=urllib.parse.urlencode(form).encode("ascii"),
        headers={"Content-Type": "application/x-www-form-urlencoded", "User-Agent": "Flowdeck/1.0"},
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return json.loads(resp.read())
    except urllib.error.HTTPError as exc:
        try:
            err = json.loads(exc.read())
        except ValueError:
            err = {}
        raise MsAuthError(err.get("error") or f"http_{exc.code}", err.get("error_description") or f"Microsoft answered with error {exc.code}.")
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise MsAuthError("network", f"Could not reach Microsoft: {getattr(exc, 'reason', exc)}", 502)


def _ms_store_tokens(base: dict, tok: dict) -> dict:
    data = dict(base)
    data["access_token"] = tok["access_token"]
    data["expires_at"] = time.time() + int(tok.get("expires_in", 3600))
    if tok.get("refresh_token"):
        data["refresh_token"] = tok["refresh_token"]  # rotates on every use
    if tok.get("id_token"):
        c = _jwt_claims(tok["id_token"])
        data["account"] = {"name": c.get("name") or "", "username": c.get("preferred_username") or c.get("email") or "",
                           "tid": c.get("tid") or ""}
    data.pop("needs_reauth", None)
    ms_save(data)
    return data


def ms_finish(state: str, code: str) -> dict:
    with _ms_lock:
        pending = _ms_pending.pop(state, None)
    if not pending or time.time() - pending["created"] > MS_PENDING_TTL:
        raise MsAuthError("bad_state", "This sign-in link has expired or was already used. Start again from Flowdeck → Settings.", 400)
    tok = _ms_token_request(pending["tenant"], {
        "client_id": pending["client_id"], "grant_type": "authorization_code", "code": code,
        "redirect_uri": pending["redirect"], "code_verifier": pending["verifier"], "scope": MS_SCOPES,
    })
    if not tok.get("refresh_token"):
        raise MsAuthError("no_refresh", "Microsoft did not return a long-lived sign-in. Check that offline_access is allowed.", 400)
    with _ms_lock:
        return _ms_store_tokens({"client_id": pending["client_id"], "tenant": pending["tenant"]}, tok)


def ms_access_token(force: bool = False) -> dict:
    with _ms_lock:
        data = ms_load()
        if not data or not data.get("refresh_token"):
            raise MsAuthError("not_connected", "Microsoft 365 is not connected.", 409)
        if data.get("needs_reauth"):
            raise MsAuthError("reauth", "Your Microsoft sign-in has expired. Reconnect in Settings.")
        if not force and data.get("access_token") and data.get("expires_at", 0) - time.time() > 120:
            return data
        try:
            tok = _ms_token_request(data["tenant"], {
                "client_id": data["client_id"], "grant_type": "refresh_token",
                "refresh_token": data["refresh_token"], "scope": MS_SCOPES,
            })
        except MsAuthError as exc:
            if exc.code in ("invalid_grant", "interaction_required", "invalid_client", "unauthorized_client"):
                data["needs_reauth"] = True
                data.pop("access_token", None)
                ms_save(data)
                raise MsAuthError("reauth", "Your Microsoft sign-in has expired or was revoked. Reconnect in Settings.")
            raise
        return _ms_store_tokens(data, tok)


MS_HINTS = {
    "AADSTS50011": "The redirect URI doesn't match. In your app registration → Authentication, add the platform "
                   "<b>Mobile and desktop applications</b> with the redirect URI shown in Flowdeck's setup guide.",
    "AADSTS700016": "Microsoft can't find that app. Check the Application (client) ID, and the Directory (tenant) setting in Flowdeck.",
    "AADSTS50194": "Your app registration only accepts accounts from one organization. Put its Directory (tenant) ID into "
                   "Flowdeck, or change <b>Supported account types</b> to include personal accounts.",
    "AADSTS9002327": "The redirect URI is registered as a Single-page application. Register it under "
                     "<b>Mobile and desktop applications</b> instead.",
    "AADSTS7000218": "Turn on <b>Allow public client flows</b> in your app registration → Authentication → Advanced settings.",
    "AADSTS65001": "Your organization needs an admin to approve these permissions, or you declined them.",
    "AADSTS90094": "Your organization needs an admin to approve these permissions.",
    "access_denied": "Sign-in was cancelled or the permissions were declined.",
}


def ms_hint(text: str) -> str:
    for key, hint in MS_HINTS.items():
        if key in (text or ""):
            return hint
    return ""


class Handler(SimpleHTTPRequestHandler):
    # Windows can map .js to text/plain in the registry, which breaks ES modules.
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".html": "text/html; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
        ".mjs": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".json": "application/json",
        ".svg": "image/svg+xml",
        ".webmanifest": "application/manifest+json",
        ".png": "image/png",
        ".ico": "image/x-icon",
    }
    server_version = "Flowdeck/1.0"

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(APP_DIR), **kwargs)

    # ---- guards -------------------------------------------------------
    def _host_ok(self) -> bool:
        host = (self.headers.get("Host") or "").rsplit(":", 1)[0].strip("[]").lower()
        return host in LOCAL_HOSTS

    def _origin_ok(self) -> bool:
        origin = self.headers.get("Origin")
        if not origin:
            return True
        try:
            parsed = urllib.parse.urlparse(origin)
        except ValueError:
            return False
        return parsed.hostname in LOCAL_HOSTS and parsed.port == self.server.server_port

    # ---- verbs --------------------------------------------------------
    def do_GET(self):
        self._route("GET")

    def do_HEAD(self):
        self._route("HEAD")

    def do_PUT(self):
        self._route("PUT")

    def do_POST(self):
        self._route("POST")

    def _route(self, method: str):
        if not self._host_ok():  # blocks DNS-rebinding tricks
            return self._send(421, b"Misdirected request", "text/plain")
        path = urllib.parse.urlsplit(self.path).path
        if STATIC_ONLY and (path.startswith("/api/") or path.startswith("/auth/")):
            return self._json(404, {"error": "not found"})  # behave like GitHub Pages: files only
        if path == "/auth/callback" and method == "GET":
            return self._ms_callback()
        if path.startswith("/api/"):
            return self._api(method, path)
        if method == "GET":
            return super().do_GET()
        if method == "HEAD":
            return super().do_HEAD()
        return self._json(405, {"error": "method not allowed"})

    # ---- API ----------------------------------------------------------
    def _api(self, method: str, path: str):
        # A custom header can only be sent by our own page: other websites
        # would need a CORS preflight, which this server never approves.
        if self.headers.get(API_HEADER) != "1" or not self._origin_ok():
            return self._json(403, {"error": "forbidden"})
        if path == "/api/health":
            return self._json(200, {"ok": True})
        if path == "/api/data":
            if method == "GET":
                raw = read_db()
                return self._send(200, raw if raw is not None else b"null", "application/json")
            if method in ("PUT", "POST"):
                length = int(self.headers.get("Content-Length") or 0)
                if length <= 0 or length > MAX_BODY:
                    return self._json(413, {"error": "payload size not accepted"})
                raw = self.rfile.read(length)
                try:
                    json.loads(raw)
                except ValueError:
                    return self._json(400, {"error": "invalid JSON"})
                write_db(raw)
                return self._json(200, {"ok": True})
        if path == "/api/feed" and method == "GET":
            query = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
            return self._feed((query.get("url") or [""])[0].strip())
        if path.startswith("/api/ms/"):
            return self._ms_api(method, path[len("/api/ms/"):])
        return self._json(404, {"error": "not found"})

    # ---- Microsoft 365 ------------------------------------------------
    def _read_json(self, limit: int = 64 * 1024) -> dict:
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            return {}
        if length > limit:
            raise MsAuthError("too_large", "Request too large.", 413)
        try:
            body = json.loads(self.rfile.read(length))
        except ValueError:
            raise MsAuthError("bad_json", "Invalid JSON.", 400)
        return body if isinstance(body, dict) else {}

    def _ms_api(self, method: str, action: str):
        try:
            if action == "status" and method == "GET":
                data = ms_load() or {}
                return self._json(200, {
                    "connected": bool(data.get("refresh_token")) and not data.get("needs_reauth"),
                    "needsReauth": bool(data.get("needs_reauth")),
                    "account": data.get("account"), "clientId": data.get("client_id"), "tenant": data.get("tenant"),
                    "redirectUri": ms_redirect_uri(self.server.server_port),
                })
            if action == "connect" and method == "POST":
                body = self._read_json()
                url = ms_begin(str(body.get("clientId", "")).strip(), str(body.get("tenant", "common")), self.server.server_port)
                return self._json(200, {"url": url, "redirectUri": ms_redirect_uri(self.server.server_port)})
            if action == "token" and method == "GET":
                force = "force=1" in (urllib.parse.urlsplit(self.path).query or "")
                data = ms_access_token(force=force)
                return self._json(200, {"accessToken": data["access_token"], "expiresAt": int(data["expires_at"] * 1000),
                                        "account": data.get("account")})
            if action == "disconnect" and method == "POST":
                with _ms_lock:
                    ms_clear()
                return self._json(200, {"ok": True})
        except MsAuthError as exc:
            return self._json(exc.status, {"error": exc.code, "message": exc.message})
        return self._json(404, {"error": "not found"})

    def _ms_callback(self):
        q = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
        get = lambda k: (q.get(k) or [""])[0]
        ok, title, detail = False, "Couldn't connect", ""
        if get("error"):
            desc = get("error_description") or get("error")
            detail = ms_hint(desc) or ms_hint(get("error"))
            detail = (detail + "<br><br>" if detail else "") + f"<small>{html.escape(desc)}</small>"
        elif get("code") and get("state"):
            try:
                data = ms_finish(get("state"), get("code"))
                acct = data.get("account") or {}
                ok, title = True, "Connected to Microsoft 365"
                detail = f"Signed in as <b>{html.escape(acct.get('username') or acct.get('name') or 'your account')}</b>. You can close this window; Flowdeck is syncing now."
            except MsAuthError as exc:
                detail = (ms_hint(exc.message) + "<br><br>" if ms_hint(exc.message) else "") + f"<small>{html.escape(exc.message)}</small>"
        else:
            detail = "This page is only used during Microsoft sign-in."
        page = f"""<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Flowdeck · Microsoft 365</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{{margin:0;min-height:100vh;display:grid;place-items:center;font:15px/1.55 'Segoe UI',system-ui,sans-serif;background:#0d0b16;color:#ece9f7}}
.c{{max-width:460px;padding:34px 36px;border-radius:20px;background:#17142a;border:1px solid #2c2748;box-shadow:0 30px 80px #0008;text-align:center}}
.i{{width:58px;height:58px;border-radius:50%;display:grid;place-items:center;margin:0 auto 14px;font-size:28px;background:{'#2ed3a033' if ok else '#ff6b6b33'};color:{'#2ed3a0' if ok else '#ff6b6b'}}}
h1{{font-size:20px;margin:0 0 8px}}p{{color:#b9b3d3;margin:0}}small{{color:#8d86ab;word-break:break-word}}a{{color:#9b87ff}}</style></head>
<body><div class="c"><div class="i">{'&#10003;' if ok else '!'}</div><h1>{title}</h1><p>{detail}</p>
<p style="margin-top:18px"><a href="/#/settings">Back to Flowdeck</a></p></div>
<script>try{{window.opener&&window.opener.postMessage({{flowdeck:'ms-auth',ok:{'true' if ok else 'false'}}},'*')}}catch(e){{}}
{'setTimeout(function(){if(window.opener){window.close()}else{location.replace("/#/settings")}},1600)' if ok else ''}</script></body></html>"""
        self._send(200 if ok else 400, page.encode("utf-8"), "text/html; charset=utf-8")

    def _feed(self, url: str):
        if url.lower().startswith("webcal://"):
            url = "https://" + url[len("webcal://"):]
        parts = urllib.parse.urlsplit(url)
        if parts.scheme not in ("http", "https") or not parts.hostname:
            return self._json(400, {"error": "Only http(s) and webcal calendar links are supported."})
        if _is_loopback(parts.hostname):
            return self._json(400, {"error": "Calendar links on this computer itself are not supported."})
        req = urllib.request.Request(url, headers={
            "User-Agent": "Flowdeck/1.0 (calendar sync)",
            "Accept": "text/calendar, text/plain, */*",
        })
        try:
            with urllib.request.urlopen(req, timeout=25) as resp:
                body = resp.read(MAX_FEED + 1)
        except urllib.error.HTTPError as exc:
            return self._json(502, {"error": f"The calendar server answered with error {exc.code}."})
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            reason = getattr(exc, "reason", exc)
            return self._json(502, {"error": f"Could not reach the calendar: {reason}"})
        if len(body) > MAX_FEED:
            return self._json(413, {"error": "That calendar feed is too large."})
        return self._send(200, body, "text/calendar; charset=utf-8")

    # ---- helpers ------------------------------------------------------
    def _send(self, code: int, body: bytes, ctype: str):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, code: int, obj):
        self._send(code, json.dumps(obj).encode("utf-8"), "application/json")

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        super().end_headers()

    def log_request(self, code="-", size="-"):
        try:
            if int(code) >= 400:
                super().log_request(code, size)
        except (TypeError, ValueError):
            pass


def port_in_use(port: int) -> bool:
    with socket.socket() as sock:
        sock.settimeout(0.3)
        return sock.connect_ex(("127.0.0.1", port)) == 0


def find_edge() -> Path | None:
    for base in (os.environ.get("ProgramFiles(x86)"), os.environ.get("ProgramFiles"), os.environ.get("LOCALAPPDATA")):
        if base:
            candidate = Path(base) / "Microsoft" / "Edge" / "Application" / "msedge.exe"
            if candidate.exists():
                return candidate
    return None


def open_app(url: str, app_window: bool = True) -> None:
    """Open as a chrome-less app window (Edge --app) when possible."""
    if app_window and sys.platform == "win32":
        edge = find_edge()
        if edge:
            subprocess.Popen([str(edge), f"--app={url}", "--window-size=1480,940"])
            return
    webbrowser.open(url)


def main() -> None:
    parser = argparse.ArgumentParser(description="Flowdeck local server")
    parser.add_argument("--port", type=int, default=int(os.environ.get("FLOWDECK_PORT", "5180")))
    parser.add_argument("--open", action="store_true", help="open the app once the server is ready")
    parser.add_argument("--browser", action="store_true", help="open in a normal browser tab, not an app window")
    parser.add_argument("--data", help="use another data folder (default: ./data), e.g. for testing")
    parser.add_argument("--static", action="store_true", help="serve files only, like GitHub Pages (for testing the online version)")
    args = parser.parse_args()

    if args.static:
        global STATIC_ONLY
        STATIC_ONLY = True

    if args.data:
        global DATA_DIR, DB_FILE, BACKUP_DIR, MS_AUTH_FILE
        DATA_DIR = Path(args.data).resolve()
        DB_FILE, BACKUP_DIR, MS_AUTH_FILE = DATA_DIR / "db.json", DATA_DIR / "backups", DATA_DIR / "ms_auth.json"

    url = f"http://localhost:{args.port}/"
    if port_in_use(args.port):
        print(f"Flowdeck is already running at {url}")
        if args.open:
            open_app(url, not args.browser)
        return

    httpd = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    print("")
    print("  Flowdeck is running")
    print(f"  -> {url}")
    print(f"  Data file: {DB_FILE}")
    print("  Keep this window open while you use the app. Press Ctrl+C to stop.")
    print("")
    if args.open:
        threading.Timer(0.5, open_app, (url, not args.browser)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n  Stopped.")
    finally:
        httpd.server_close()


if __name__ == "__main__":
    main()
