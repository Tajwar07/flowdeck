// Microsoft Graph client. The local server holds the sign-in (refresh token)
// and hands this page short-lived access tokens; Graph is then called directly.
const HDR = { 'X-Flowdeck': '1' };
export const GRAPH = 'https://graph.microsoft.com/v1.0';

export class GraphError extends Error {
  constructor(status, code, message) {
    super(message || `Microsoft Graph error ${status}`);
    this.status = status; this.code = code || '';
  }
}
/** Sign-in is missing or expired: sync must stop until the user reconnects. */
export class AuthError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ------------------------------------------------------------ server side */
async function api(path, opts = {}) {
  let r;
  try {
    r = await fetch('api/ms/' + path, { cache: 'no-store', ...opts, headers: { ...HDR, ...(opts.body ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) } });
  } catch {
    throw new AuthError('server', 'Microsoft 365 sync needs the Flowdeck server. Start the app with "Start Flowdeck.bat".');
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 404 || r.status === 405) throw new AuthError('server', 'This Flowdeck server is too old for Microsoft 365 sync. Restart it.');
    if (r.status === 502) throw new GraphError(502, j.error, j.message);
    throw new AuthError(j.error || 'error', j.message || 'Microsoft sign-in failed.');
  }
  return j;
}
export const msStatus = () => api('status');
export const msConnect = (clientId, tenant) => api('connect', { method: 'POST', body: JSON.stringify({ clientId, tenant }) });
export const msDisconnect = () => { token = null; return api('disconnect', { method: 'POST' }); };

let token = null;
async function accessToken(force = false) {
  if (!force && token && token.expiresAt - Date.now() > 90e3) return token.accessToken;
  token = await api('token' + (force ? '?force=1' : ''));
  return token.accessToken;
}

/* ------------------------------------------------------------------ Graph */
export const graph = {
  async req(method, pathOrUrl, body, headers = {}) {
    const url = /^https:\/\//.test(pathOrUrl) ? pathOrUrl : GRAPH + pathOrUrl;
    if (!url.startsWith(GRAPH + '/')) throw new GraphError(0, 'bad_url', 'Refusing to send the sign-in token outside Microsoft Graph.');
    let refreshed = false;
    for (let attempt = 0; ; attempt++) {
      const t = await accessToken(refreshed);
      let r;
      try {
        r = await fetch(url, {
          method, body: body == null ? undefined : JSON.stringify(body), cache: 'no-store',
          headers: { Authorization: 'Bearer ' + t, ...(body == null ? {} : { 'Content-Type': 'application/json' }), ...headers },
        });
      } catch {
        if (attempt < 2) { await sleep(1500 * (attempt + 1)); continue; }
        throw new GraphError(0, 'network', 'Could not reach Microsoft 365. Check your internet connection.');
      }
      if (r.status === 401 && !refreshed) { refreshed = true; continue; }
      if ((r.status === 429 || r.status === 503 || r.status === 504) && attempt < 4) {
        const ra = +r.headers.get('Retry-After');
        await sleep((ra > 0 ? Math.min(ra, 30) : 2 ** attempt * 2) * 1000);
        continue;
      }
      if (r.status === 204) return null;
      const j = await r.json().catch(() => null);
      if (!r.ok) throw new GraphError(r.status, j?.error?.code, j?.error?.message || `Microsoft 365 answered with error ${r.status}.`);
      return j;
    }
  },
  get(p, h) { return this.req('GET', p, null, h); },
  post(p, b, h) { return this.req('POST', p, b, h); },
  patch(p, b, h) { return this.req('PATCH', p, b, h); },
  del(p) { return this.req('DELETE', p, null); },
  /** Follow @odata.nextLink pages; returns { items, deltaLink, complete }. */
  async all(p, h, max = 400) {
    const items = [];
    let url = p, deltaLink = null;
    for (let page = 0; url && page < max; page++) {
      const j = await this.get(url, h);
      items.push(...(j?.value || []));
      url = j?.['@odata.nextLink'] || null;
      deltaLink = j?.['@odata.deltaLink'] || deltaLink;
    }
    // complete=false means we stopped early: callers must not treat "missing" as "deleted"
    return { items, deltaLink, complete: !url };
  },
};
