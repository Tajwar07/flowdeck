// Runs the real backend script (backend/Code.gs) in the browser with stand-ins
// for Apps Script services, a simulated Google Drive and a FakeGoogle calendar.
const DRIVE = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';

class FakeDrive {
  constructor() { this.files = new Map(); this.n = 0; this.calls = []; }
  handle(method, url, payload) {
    method = method.toUpperCase();
    this.calls.push(`${method} ${url.split('?')[0].replace(DRIVE, '').replace(UPLOAD, 'upload:')}`);
    const [path, qs] = url.split('?');
    const q = new URLSearchParams(qs || '');
    const res = (code, body) => ({ code, text: body == null ? '' : typeof body === 'string' ? body : JSON.stringify(body) });
    if (path === `${DRIVE}/files` && method === 'POST') {
      const meta = JSON.parse(payload);
      const id = 'f' + (++this.n);
      this.files.set(id, { id, name: meta.name, mimeType: meta.mimeType, parents: meta.parents || [], content: '', trashed: false });
      return res(200, { id });
    }
    if (path === `${DRIVE}/files` && method === 'GET') {
      const qq = q.get('q') || '';
      const parent = /'([^']+)' in parents/.exec(qq)?.[1];
      const contains = /name contains '([^']+)'/.exec(qq)?.[1];
      let files = [...this.files.values()].filter(f => !f.trashed && (!parent || f.parents.includes(parent)) && (!contains || f.name.includes(contains)));
      if (/name desc/.test(q.get('orderBy') || '')) files.sort((a, b) => b.name.localeCompare(a.name));
      return res(200, { files: files.map(f => ({ id: f.id, name: f.name })) });
    }
    const m = /\/files\/([^/]+)(\/copy)?$/.exec(path);
    if (!m) return res(400, { error: { message: 'unknown drive route ' + path } });
    const f = this.files.get(m[1]);
    if (!f) return res(404, { error: { code: 404, message: 'File not found' } });
    if (m[2] && method === 'POST') {
      const meta = JSON.parse(payload);
      const id = 'f' + (++this.n);
      this.files.set(id, { ...f, id, name: meta.name, parents: meta.parents || f.parents });
      return res(200, { id });
    }
    if (method === 'GET') return q.get('alt') === 'media' ? res(200, f.content) : res(200, { id: f.id, trashed: f.trashed });
    if (method === 'PATCH' && path.startsWith(UPLOAD)) { f.content = payload; return res(200, { id: f.id }); }
    if (method === 'DELETE') { this.files.delete(f.id); return res(204, null); }
    return res(400, { error: { message: 'unsupported' } });
  }
}

/**
 * Load Code.gs with fake services.
 * Returns { call(bodyText) → reply object, drive, google, feeds, props }.
 * Pass `from` (an earlier sim) to "redeploy" new code over the same project
 * storage and Drive, like publishing a new version in Apps Script.
 */
export async function loadGas({ key, google, codeText, from } = {}) {
  const src = codeText || await (await fetch('backend/Code.gs', { cache: 'no-store' })).text();
  const code = key ? src.replace("'PASTE-YOUR-KEY-HERE'", JSON.stringify(key)) : src;
  const props = from?.props || new Map();
  const drive = from?.drive || new FakeDrive();
  const feeds = from?.feeds || new Map();
  google = google || from?.google;
  const respond = (code, text) => ({ getResponseCode: () => code, getContentText: () => text });
  const route = (url, opt = {}) => {
    const method = (opt.method || 'get').toUpperCase();
    if (opt.headers?.Authorization !== 'Bearer token-123' && /googleapis\.com/.test(url)) return respond(401, '{"error":{"message":"no auth"}}');
    if (url.startsWith(DRIVE) || url.startsWith(UPLOAD)) { const r = drive.handle(method, url, opt.payload); return respond(r.code, r.text); }
    if (url.startsWith('https://www.googleapis.com/calendar/v3/')) {
      const r = google.handle(method, url, opt.payload ? JSON.parse(opt.payload) : null);
      return respond(r.status, r.body == null ? '' : JSON.stringify(r.body));
    }
    if (feeds.has(url)) return respond(200, feeds.get(url));
    return respond(404, 'not found');
  };
  const services = {
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => (props.has(k) ? props.get(k) : null), setProperty: (k, v) => { props.set(k, String(v)); }, deleteProperty: k => { props.delete(k); } }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    ScriptApp: { getOAuthToken: () => 'token-123' },
    Session: { getEffectiveUser: () => ({ getEmail: () => 'test@example.com' }), getScriptTimeZone: () => 'Etc/UTC' },
    Utilities: { formatDate: d => d.toISOString().slice(0, 10) },
    ContentService: { MimeType: { JSON: 'application/json' }, createTextOutput: text => ({ text, setMimeType() { return this; }, getContent() { return this.text; } }) },
    UrlFetchApp: { fetch: (url, opt) => route(url, opt), fetchAll: reqs => reqs.map(r => route(r.url, r)) },
    Logger: { log() {} },
  };
  const names = Object.keys(services);
  // eslint-disable-next-line no-new-func
  const gas = new Function(...names, `${code}\nreturn { doGet, doPost, testFlowdeck };`)(...names.map(n => services[n]));
  return {
    gas, drive, google, feeds, props,
    call: bodyText => JSON.parse(gas.doPost({ postData: { contents: bodyText } }).getContent()),
  };
}
