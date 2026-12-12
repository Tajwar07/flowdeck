// Online sync: your Flowdeck data lives in your Google Drive, reached through
// your own Google Apps Script (app/backend/Code.gs). Every device keeps a full
// copy, so the app works offline; changes are merged when devices meet.
import { store } from './store.js';
import { merge3way, same } from './merge.js';

const CFG = 'flowdeck:cloud', BASE = 'flowdeck:cloudbase', DEV = 'flowdeck:device';
export const SCRIPT_URL_RE = /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]{20,}\/exec$/;

export class CloudError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/* --------------------------------------------------------------- config */
export function cloudConfig() {
  try { const c = JSON.parse(localStorage.getItem(CFG) || 'null'); return c?.url && c?.key ? c : null; } catch { return null; }
}
export function setCloudConfig(c) {
  if (c) localStorage.setItem(CFG, JSON.stringify(c));
  else { localStorage.removeItem(CFG); localStorage.removeItem(BASE); base = { rev: null, data: null }; }
}
export function deviceId() {
  let id = localStorage.getItem(DEV);
  if (!id) { id = 'dev-' + (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2)); localStorage.setItem(DEV, id); }
  return id;
}
export function newKey() {
  const b = new Uint8Array(24);
  crypto.getRandomValues(b);
  return Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
}

/* ------------------------------------------------------------ transport */
let transport = null; // tests swap in a fake: (cfg, bodyText) => parsed reply
export function setCloudTransport(fn) { transport = fn; }

export async function callCloud(action, params = {}, cfg = cloudConfig(), { timeout = 45000 } = {}) {
  if (!cfg) throw new CloudError('not_configured', 'Online sync is not set up on this device.');
  const body = JSON.stringify({ key: cfg.key, action, ...params });
  let reply;
  if (transport) reply = await transport(cfg, body);
  else {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeout);
    let r;
    try {
      // text/plain keeps this a "simple" request, which Apps Script accepts from any site
      r = await fetch(cfg.url, { method: 'POST', body, headers: { 'Content-Type': 'text/plain;charset=utf-8' }, cache: 'no-store', redirect: 'follow', signal: ctrl.signal });
    } catch {
      throw new CloudError('offline', navigator.onLine === false ? 'You’re offline. Changes are kept on this device and sync when you’re back online.' : 'Could not reach your Google script. Check the address and your connection.');
    } finally { clearTimeout(t); }
    const text = await r.text();
    try { reply = JSON.parse(text); } catch {
      throw new CloudError('bad_reply', /<html|<!doctype/i.test(text)
        ? 'Google answered with a web page instead of data. In Apps Script, check the deployment: “Execute as: Me” and “Who has access: Anyone”.'
        : 'Unexpected answer from your Google script.');
    }
  }
  if (reply?.error) throw new CloudError(reply.error, reply.message || reply.error);
  return reply;
}

/* ---------------------------------------------------------------- state */
let base = (() => { try { return JSON.parse(localStorage.getItem(BASE) || 'null') || { rev: null, data: null }; } catch { return { rev: null, data: null }; } })();
function setBase(rev, data) {
  base = { rev, data };
  try { localStorage.setItem(BASE, JSON.stringify(base)); } catch { /* storage full: next sync re-reads */ }
}

export const cloud = { status: 'off', lastSync: null, error: null, email: null };
const listeners = new Set();
export function onCloud(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function setCloud(patch) {
  Object.assign(cloud, patch);
  store.setCloudStatus?.(cloud.status === 'idle' ? 'saved' : cloud.status === 'syncing' ? 'saving' : cloud.status === 'off' ? null : 'offline');
  listeners.forEach(fn => { try { fn(cloud); } catch { /* ignore */ } });
}

/** Equal apart from the "last changed" stamp (which differs on every device). */
const sameData = (a, b) => !!a === !!b && (!a || same({ ...a, meta: { ...a.meta, updatedAt: 0 } }, { ...b, meta: { ...b.meta, updatedAt: 0 } }));

/** Nothing worth keeping yet: a brand-new or demo-only device adopts the online copy. */
const isFresh = s => !s || s.meta?.demo || (!s.tasks?.length && !s.events?.length && !s.notes?.length && !s.habits?.length && !s.calendars?.some(c => c.type === 'ics'));

/* ----------------------------------------------------------------- sync */
let running = null, again = false, pushTimer = null, lastPullAt = 0;

/** Bring in the online copy (if it changed) and merge it with this device's changes. */
async function pull({ force = false } = {}) {
  if (!force && base.rev != null) {
    const head = await callCloud('head');
    if (head.rev === base.rev) return false;
  }
  const res = await callCloud('load');
  await absorb(res.rev, res.data);
  return true;
}

/** Merge a server copy into this device. Returns true if this device still has changes to upload. */
async function absorb(rev, data) {
  const local = store.snapshot();
  if (!data) { setBase(rev, null); return true; } // nothing online yet
  let merged;
  if (base.data) merged = merge3way(base.data, local, data);
  else merged = isFresh(local) ? data : merge3way(undefined, local, data); // first meeting
  setBase(rev, data);
  if (!sameData(merged, local)) {
    merged.meta = { ...merged.meta, onboarded: true };
    store.replace(merged, { source: 'cloud' });
  }
  return !sameData(merged, data);
}

/** Upload this device's copy; on a clash, merge and try again. */
async function push() {
  for (let i = 0; i < 4; i++) {
    const data = store.snapshot();
    if (sameData(data, base.data)) return;
    const r = await callCloud('save', { baseRev: base.rev ?? 0, data });
    if (r.ok) { setBase(r.rev, data); return; }
    if (r.conflict) { if (!(await absorb(r.rev, r.data))) return; continue; }
  }
  throw new CloudError('busy', 'Another device kept saving at the same time. Trying again shortly.');
}

/** Full round: pull (if changed) then push. Safe to call often. */
export function cloudSync({ force = false } = {}) {
  if (!cloudConfig()) return Promise.resolve(null);
  if (running) { again = true; return running; }
  setCloud({ status: 'syncing' });
  running = (async () => {
    try {
      await pull({ force });
      await push();
      lastPullAt = Date.now();
      setCloud({ status: 'idle', lastSync: Date.now(), error: null, errorCode: null });
      return true;
    } catch (err) {
      setCloud({ status: err.code === 'offline' ? 'offline' : 'error', error: err.message, errorCode: err.code || null });
      return false;
    }
  })().finally(() => {
    running = null;
    if (again) { again = false; setTimeout(() => cloudSync(), 200); }
  });
  return running;
}

/** First connection on this device: check the script, then merge both copies. */
export async function connectCloud(url, key) {
  url = url.trim(); key = key.trim();
  if (!SCRIPT_URL_RE.test(url)) throw new CloudError('bad_url', url.endsWith('/dev') ? 'That is the test (“/dev”) address. Use the Web app address that ends in “/exec”.' : 'The Web app address should look like https://script.google.com/macros/s/…/exec');
  const ping = await callCloud('ping', {}, { url, key });
  setCloudConfig({ url, key, email: ping.email || null });
  base = { rev: null, data: null };
  localStorage.removeItem(BASE);
  cloud.email = ping.email || null;
  startCloud();
  await cloudSync({ force: true });
  if (cloud.status !== 'idle') throw new CloudError('sync', cloud.error || 'The first sync did not finish.');
  return ping;
}

export function disconnectCloud() {
  setCloudConfig(null);
  setCloud({ status: 'off', error: null, errorCode: null, lastSync: null });
}

/**
 * Switch this device to a new key (after the script was updated with it, here or
 * on another device). Keeps everything else, including the merge base, so no
 * changes are lost. Throws bad_key if the script doesn't have that key (yet).
 */
export async function updateKey(key) {
  const cfg = cloudConfig();
  if (!cfg) throw new CloudError('not_configured', 'Online sync is not set up on this device.');
  key = key.trim();
  let ping;
  try { ping = await callCloud('ping', {}, { url: cfg.url, key }); }
  catch (err) {
    if (err.code === 'bad_key') throw new CloudError('bad_key', 'Your Google script doesn’t accept that key yet. Check that you pasted the updated script and deployed a “New version” (Deploy → Manage deployments → Edit).');
    throw err;
  }
  setCloudConfig({ ...cfg, key, email: ping.email || cfg.email || null });
  await cloudSync({ force: true });
  return ping;
}

/** A link that sets up another device (it contains your key: share it only with yourself). */
export function deviceLink() {
  const c = cloudConfig();
  if (!c) return null;
  const href = location.href.split('#')[0];
  return `${href}#/link?u=${encodeURIComponent(c.url)}&k=${encodeURIComponent(c.key)}`;
}

let booted = false;
export function startCloud() {
  const c = cloudConfig();
  if (!c) { setCloud({ status: 'off' }); return; }
  cloud.email = c.email || cloud.email;
  if (booted) return;
  booted = true;
  store.subscribe(meta => {
    if (meta.source === 'cloud' || !cloudConfig()) return;
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => cloudSync(), 2000);
  });
  const maybePull = () => { if (cloudConfig() && document.visibilityState === 'visible' && Date.now() - lastPullAt > 10e3) cloudSync(); };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && cloudConfig()) cloudSync(); // phone going to the background: upload now
    else maybePull();
  });
  window.addEventListener('focus', maybePull);
  window.addEventListener('online', () => cloudSync());
  setInterval(() => { if (document.visibilityState === 'visible') cloudSync(); }, 45e3);
  setTimeout(() => cloudSync({ force: !base.data }), 600);
}
