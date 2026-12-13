// Calendar subscriptions (read-only ICS links from Outlook, Google, iCloud…).
import { store } from './store.js';
import { uid } from './util.js';
import { icsToEvents } from './ics.js';
import { toast } from './ui.js';
import { cloudConfig, callCloud } from './cloud.js';

/** Fetch a calendar link: through the local server, or online through your Google script. */
async function fetchFeed(url) {
  if (store.noServer || (!store.serverOk && cloudConfig())) {
    if (!cloudConfig()) throw new Error('Calendar links need online sync (Settings → Online sync) or the local Flowdeck server.');
    return (await callCloud('feed', { url })).text;
  }
  const r = await fetch('api/feed?url=' + encodeURIComponent(url), { headers: { 'X-Flowdeck': '1' } });
  if (!r.ok) {
    let msg = `HTTP ${r.status}`;
    try { msg = (await r.json()).error || msg; } catch { /* not json */ }
    if (r.status === 404 || r.status === 405) msg = 'Calendar sync needs the Flowdeck server. Start the app with "Start Flowdeck.bat".';
    throw new Error(msg);
  }
  return r.text();
}

// When this device last checked each link. Kept on the device: writing it into the
// synced data on every check would make every other device refresh for nothing.
const CHECKED = 'flowdeck:feedcheck';
const checked = (() => { try { return JSON.parse(localStorage.getItem(CHECKED) || '{}'); } catch { return {}; } })();
function markChecked(id) { checked[id] = Date.now(); try { localStorage.setItem(CHECKED, JSON.stringify(checked)); } catch { /* full */ } }
/** When a calendar link was last read (here, or by any device if that's later). */
export const feedCheckedAt = id => Math.max(checked[id] || 0, store.state.feeds[id]?.syncedAt || 0) || null;

export async function syncFeed(cal) {
  try {
    const text = await fetchFeed(cal.url);
    if (!/BEGIN:VCALENDAR/i.test(text)) throw new Error('That link did not return a calendar (.ics) file.');
    const events = icsToEvents(text);
    const cur = store.state.feeds[cal.id];
    markChecked(cal.id);
    // only change the data (and so every device) when the calendar itself changed
    if (!cur || cur.error || JSON.stringify(cur.events) !== JSON.stringify(events)) {
      store.update(s => { s.feeds[cal.id] = { events, syncedAt: Date.now(), error: null }; }, { source: 'sync' });
    }
    return events.length;
  } catch (e) {
    const msg = e instanceof TypeError ? 'Calendar sync needs the Flowdeck server. Start the app with "Start Flowdeck.bat".' : e.message;
    if (store.state.feeds[cal.id]?.error !== msg) {
      store.update(s => { s.feeds[cal.id] = { events: s.feeds[cal.id]?.events || [], syncedAt: s.feeds[cal.id]?.syncedAt || null, error: msg }; }, { source: 'sync' });
    }
    throw new Error(msg);
  }
}

export async function syncAll({ quiet = false } = {}) {
  const cals = store.state.calendars.filter(c => c.type === 'ics' && c.url);
  if (!cals.length) { if (!quiet) toast('No calendar subscriptions yet. Add one in Settings → Calendars.', { icon: 'calendar' }); return; }
  let ok = 0, total = 0;
  for (const c of cals) {
    try { total += await syncFeed(c); ok++; } catch (e) { if (!quiet) toast(`${c.name}: ${e.message}`, { type: 'error', timeout: 7000 }); }
  }
  if (!quiet && ok) toast(`Synced ${ok} calendar${ok > 1 ? 's' : ''} · ${total} events`, { type: 'success', icon: 'refresh' });
}

export async function addSubscription({ name, url, color }) {
  const id = uid();
  const cal = { id, name: name || 'Subscribed calendar', url: url.trim(), color, type: 'ics', visible: true };
  store.update(s => { s.calendars.push(cal); });
  try {
    const n = await syncFeed(cal);
    toast(`Subscribed to “${cal.name}” · ${n} events`, { type: 'success', icon: 'calendar' });
  } catch (e) {
    toast(`Added, but the first sync failed: ${e.message}`, { type: 'warn', timeout: 8000 });
  }
  return id;
}

let timer = null;
export function startAutoSync() {
  clearInterval(timer);
  const mins = Math.max(5, +store.state.settings.feedInterval || 30);
  timer = setInterval(() => syncAll({ quiet: true }), mins * 60000);
  setTimeout(() => syncAll({ quiet: true }), 2500);
}
