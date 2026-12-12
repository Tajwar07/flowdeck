/**
 * Flowdeck online backend (Google Apps Script).
 *
 * Runs in your own Google account. It:
 *  - keeps your Flowdeck data in a file in your Google Drive (folder "Flowdeck"),
 *    with one dated backup per day (the last 14 are kept),
 *  - makes sure two devices can't overwrite each other's changes,
 *  - passes Google Calendar requests through for two-way calendar sync,
 *  - fetches calendar links (.ics), e.g. your Outlook calendar, for the app.
 *
 * Only someone who has this web app's address AND the key below can use it.
 * Setup: Flowdeck → Settings → Online sync walks you through every step.
 */
const FLOWDECK_KEY = 'PASTE-YOUR-KEY-HERE'; // Flowdeck fills this in when you copy the script
const VERSION = 1;
const FOLDER_NAME = 'Flowdeck';
const DATA_NAME = 'Flowdeck data.json';
const KEEP_BACKUPS = 14;
const DRIVE = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const CALENDAR_API = /^https:\/\/www\.googleapis\.com\/calendar\/v3\//;
const MAX_FEED = 15 * 1024 * 1024;
const LEASE_MS_MAX = 5 * 60 * 1000;

/* ------------------------------------------------------------------ web app */
function doGet() {
  return json_({ ok: true, app: 'flowdeck', version: VERSION }); // proves the address works; no data without the key
}

function doPost(e) {
  let req;
  try { req = JSON.parse(e.postData.contents); } catch (err) { return json_({ error: 'bad_json', message: 'Flowdeck sent something unreadable.' }); }
  if (FLOWDECK_KEY.indexOf('PASTE-') === 0) return json_({ error: 'no_key', message: 'The script has no key yet. Copy it again from Flowdeck → Settings → Online sync.' });
  if (!safeEqual_(String(req.key || ''), FLOWDECK_KEY)) return json_({ error: 'bad_key', message: 'Wrong key. Use the key from Flowdeck → Settings → Online sync.' });
  try {
    switch (req.action) {
      case 'ping': return json_({ ok: true, version: VERSION, email: Session.getEffectiveUser().getEmail() });
      case 'head': return json_({ rev: rev_() });
      case 'load': return json_(load_());
      case 'save': return json_(save_(req.baseRev, req.data));
      case 'lease': return json_(lease_(String(req.device || ''), Number(req.ms) || 120000));
      case 'release': return json_(release_(String(req.device || '')));
      case 'api': return json_({ results: api_(req.requests || []) });
      case 'feed': return json_(feed_(req.url));
      default: return json_({ error: 'bad_action', message: 'Unknown action. Update the script from Flowdeck → Settings.' });
    }
  } catch (err) {
    return json_({ error: 'server', message: String((err && err.message) || err) });
  }
}

/* --------------------------------------------------------------------- data */
function props_() { return PropertiesService.getScriptProperties(); }
function rev_() { return Number(props_().getProperty('rev') || 0); }

function drive_(method, url, payload, contentType) {
  const opt = { method: method, headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true };
  if (payload != null) { opt.payload = payload; opt.contentType = contentType || 'application/json'; }
  const r = UrlFetchApp.fetch(url, opt);
  const code = r.getResponseCode();
  if (code >= 300) {
    const err = new Error('Google Drive answered ' + code + ': ' + r.getContentText().slice(0, 300));
    err.code = code;
    throw err;
  }
  return r.getContentText();
}

function alive_(id) {
  if (!id) return false;
  try { return !JSON.parse(drive_('get', DRIVE + '/files/' + id + '?fields=id,trashed')).trashed; } catch (err) { return false; }
}

function folderId_() {
  const id = props_().getProperty('folderId');
  if (alive_(id)) return id;
  const meta = JSON.parse(drive_('post', DRIVE + '/files?fields=id', JSON.stringify({ name: FOLDER_NAME, mimeType: 'application/vnd.google-apps.folder' })));
  props_().setProperty('folderId', meta.id);
  return meta.id;
}

function dataId_(create) {
  const id = props_().getProperty('dataId');
  if (id || !create) return id || null;
  const meta = JSON.parse(drive_('post', DRIVE + '/files?fields=id', JSON.stringify({ name: DATA_NAME, mimeType: 'application/json', parents: [folderId_()] })));
  props_().setProperty('dataId', meta.id);
  return meta.id;
}

function load_() {
  const id = dataId_(false);
  if (!id) return { rev: rev_(), data: null };
  let text;
  try { text = drive_('get', DRIVE + '/files/' + id + '?alt=media'); } catch (err) {
    if (err.code === 404) { props_().deleteProperty('dataId'); return { rev: rev_(), data: null }; } // file was deleted in Drive
    throw err;
  }
  return { rev: rev_(), data: text ? JSON.parse(text) : null };
}

function write_(text) {
  let id = dataId_(true);
  try { drive_('patch', UPLOAD + '/files/' + id + '?uploadType=media', text, 'application/json'); } catch (err) {
    if (err.code !== 404) throw err;
    props_().deleteProperty('dataId'); // deleted in Drive: start a new file
    id = dataId_(true);
    drive_('patch', UPLOAD + '/files/' + id + '?uploadType=media', text, 'application/json');
  }
  return id;
}

function save_(baseRev, data) {
  if (!data || typeof data !== 'object' || !Array.isArray(data.tasks)) return { error: 'bad_data', message: 'That does not look like Flowdeck data.' };
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    const rev = rev_();
    if (Number(baseRev) !== rev) {
      const cur = load_();
      return { conflict: true, rev: cur.rev, data: cur.data }; // someone else saved first: merge and retry
    }
    const old = dataId_(false);
    if (old) backup_(old);
    write_(JSON.stringify(data));
    props_().setProperty('rev', String(rev + 1));
    return { ok: true, rev: rev + 1 };
  } finally {
    lock.releaseLock();
  }
}

function backup_(id) {
  const day = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  if (props_().getProperty('backupDay') === day) return;
  try {
    const folder = folderId_();
    drive_('post', DRIVE + '/files/' + id + '/copy?fields=id', JSON.stringify({ name: 'Flowdeck backup ' + day + '.json', parents: [folder] }));
    const q = encodeURIComponent("'" + folder + "' in parents and name contains 'Flowdeck backup' and trashed = false");
    const list = JSON.parse(drive_('get', DRIVE + '/files?q=' + q + '&orderBy=name desc&pageSize=100&fields=files(id,name)')).files || [];
    list.slice(KEEP_BACKUPS).forEach(function (f) { drive_('delete', DRIVE + '/files/' + f.id); });
    props_().setProperty('backupDay', day);
  } catch (err) {
    // a missed backup must never block saving
  }
}

/* --------------------------------------------------------- one syncer at a time */
function lease_(device, ms) {
  if (!device) return { ok: false, message: 'No device id.' };
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const cur = JSON.parse(props_().getProperty('lease') || 'null');
    const now = Date.now();
    if (cur && cur.device !== device && cur.until > now) return { ok: false, holder: cur.device, until: cur.until };
    const until = now + Math.min(Math.max(ms, 10000), LEASE_MS_MAX);
    props_().setProperty('lease', JSON.stringify({ device: device, until: until }));
    return { ok: true, until: until };
  } finally {
    lock.releaseLock();
  }
}

function release_(device) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const cur = JSON.parse(props_().getProperty('lease') || 'null');
    if (cur && cur.device === device) props_().deleteProperty('lease');
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

/* ------------------------------------------------------------- Google Calendar */
function api_(requests) {
  if (!Array.isArray(requests) || requests.length > 40) throw new Error('Send at most 40 calendar requests at once.');
  const token = ScriptApp.getOAuthToken();
  const fetches = requests.map(function (r) {
    const url = String(r.url || '');
    const method = String(r.method || 'get').toLowerCase();
    if (!CALENDAR_API.test(url)) throw new Error('Only Google Calendar requests are allowed.');
    if (['get', 'post', 'patch', 'put', 'delete'].indexOf(method) < 0) throw new Error('Method not allowed.');
    const o = { url: url, method: method, headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true };
    if (r.body != null) { o.payload = JSON.stringify(r.body); o.contentType = 'application/json'; }
    return o;
  });
  return UrlFetchApp.fetchAll(fetches).map(function (res) {
    const text = res.getContentText();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch (err) { body = { raw: text.slice(0, 500) }; }
    return { status: res.getResponseCode(), body: body };
  });
}

/* ------------------------------------------------------------ calendar links */
function feed_(url) {
  url = String(url || '').trim().replace(/^webcal:\/\//i, 'https://');
  if (!/^https?:\/\/[a-z0-9.-]+(:\d+)?(\/|$)/i.test(url)) return { error: 'bad_url', message: 'Only http(s) and webcal calendar links are supported.' };
  let r;
  try {
    r = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true, headers: { Accept: 'text/calendar, text/plain, */*' } });
  } catch (err) {
    return { error: 'unreachable', message: 'Could not reach the calendar: ' + err.message };
  }
  const code = r.getResponseCode();
  if (code >= 400) return { error: 'http', message: 'The calendar server answered with error ' + code + '.' };
  const text = r.getContentText();
  if (text.length > MAX_FEED) return { error: 'too_large', message: 'That calendar feed is too large.' };
  return { ok: true, text: text };
}

/* ------------------------------------------------------------------ helpers */
function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function safeEqual_(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Run this once from the editor if you want to check that Drive access works. */
function testFlowdeck() {
  Logger.log('Data revision: ' + rev_() + ', data file: ' + (dataId_(false) || 'not created yet'));
}
