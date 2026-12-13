// Two-way sync with Google Calendar, through your Google Apps Script (cloud.js).
// Same approach as mssync.js: each synced event remembers the Google version it
// last agreed with (`g.base`), pull before push, field-by-field merge, newest
// edit wins on a clash, and big deletions wait for your OK.
// Only one device syncs the calendar at a time (a short lease from the script),
// and it always starts from the latest online copy, so events aren't duplicated.
import { store, blankG } from './store.js';
import * as M from './model.js';
import { uid, dstr, addDays, addDaysStr, startOfDay } from './util.js';
import { normText, cleanBody, eventVals, merge3, EVENT_FIELDS } from './mssync.js';
import { callCloud, cloudConfig, cloudSync, deviceId } from './cloud.js';

export const WINDOW_PAST = 30, WINDOW_FUTURE = 180, DELETE_GUARD = 10;
const CAL = 'https://www.googleapis.com/calendar/v3';
const enc = encodeURIComponent;
const eq = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const upd = fn => store.update(fn, { source: 'gsync' });
const key = (cal, id) => `${cal}|${id}`;
const localTz = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } };

export class GError extends Error {
  constructor(status, reason, message) { super(message); this.status = status; this.reason = reason; }
}

/* ---------------------------------------------------------------- client */
const gErr = r => new GError(r.status, r.body?.error?.errors?.[0]?.reason || r.body?.error?.status || '', r.body?.error?.message || `Google Calendar answered with error ${r.status}.`);

/** A Calendar client around any batch function: reqs → [{ status, body }]. */
export function clientFrom(batchFn, extra = {}) {
  return {
    batch: batchFn,
    async req(method, url, body) {
      const [r] = await batchFn([{ method, url, body }]);
      if (r.status >= 400) throw gErr(r);
      return r.body;
    },
    lease: async () => ({ ok: true }),
    release: async () => {},
    ...extra,
  };
}

/** Google Calendar REST calls, sent in batches through your Apps Script. */
export const gcal = clientFrom(async reqs => {
  const out = [];
  for (let i = 0; i < reqs.length; i += 40) out.push(...(await callCloud('api', { requests: reqs.slice(i, i + 40) })).results);
  return out;
}, {
  lease: () => callCloud('lease', { device: deviceId(), ms: 150000 }),
  release: () => callCloud('release', { device: deviceId() }).catch(() => {}),
});

/* ---------------------------------------------------------------- mapping */
const minute = ms => Math.round(ms / 60000) * 60000;
const isoMin = v => (v == null || Number.isNaN(Date.parse(v)) ? null : new Date(minute(Date.parse(v))).toISOString());
const looksHtml = s => /<(br|p|div|a|b|i|ul|ol|li|span|strong|em)\b/i.test(s || '');

export function fromGoogleEvent(g, defaultReminder = null) {
  const allDay = !!g.start?.date;
  let start, end;
  if (allDay) {
    start = g.start.date;
    const endEx = g.end?.date || start;
    end = endEx > start ? addDaysStr(endEx, -1) : start; // Google's all-day end is exclusive
  } else {
    start = isoMin(g.start?.dateTime);
    end = isoMin(g.end?.dateTime) || start;
  }
  const popups = (g.reminders?.overrides || []).filter(o => o.method === 'popup').map(o => o.minutes).sort((a, b) => a - b);
  return {
    title: normText(g.summary) || '(No title)', allDay, start, end,
    location: normText(g.location),
    notes: cleanBody({ content: g.description || '', contentType: looksHtml(g.description) ? 'html' : 'text' }),
    reminder: g.reminders?.useDefault ? defaultReminder : (popups[0] ?? null),
  };
}

export function toGoogleEvent(e, fields = EVENT_FIELDS, tz = localTz()) {
  const v = eventVals(e), o = {}, has = f => fields.includes(f);
  if (has('title')) o.summary = v.title || '(No title)';
  if (has('start') || has('end') || has('allDay')) {
    if (v.allDay) {
      o.start = { date: v.start, dateTime: null, timeZone: null };
      o.end = { date: addDaysStr(v.end || v.start, 1), dateTime: null, timeZone: null };
    } else {
      o.start = { dateTime: v.start, timeZone: tz, date: null };
      o.end = { dateTime: v.end || v.start, timeZone: tz, date: null };
    }
  }
  if (has('location')) o.location = v.location;
  if (has('notes')) o.description = v.notes;
  if (has('reminder')) o.reminders = { useDefault: false, overrides: v.reminder != null ? [{ method: 'popup', minutes: v.reminder }] : [] };
  return o;
}

const untilDate = u => { if (!u) return null; const s = String(u); return /^\d{8}/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : s.slice(0, 10); };
export function googleRecurrence(rr, e) {
  if (!rr?.freq || !['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(rr.freq)) return null;
  const p = [`FREQ=${rr.freq}`];
  if ((+rr.interval || 1) > 1) p.push(`INTERVAL=${+rr.interval}`);
  if (rr.byday?.length) p.push(`BYDAY=${rr.byday.join(',')}`);
  const until = untilDate(rr.until);
  if (until) p.push(`UNTIL=${until.replace(/-/g, '')}${e.allDay ? '' : 'T235959Z'}`);
  else if (rr.count) p.push(`COUNT=${+rr.count}`);
  return [`RRULE:${p.join(';')}`];
}

function meta(g, c, vals) {
  const video = g.conferenceData?.entryPoints?.find(p => p.entryPointType === 'video')?.uri;
  return {
    id: g.id, cal: c.gId, etag: g.etag || '', master: g.recurringEventId || null,
    join: g.hangoutLink || video || '', web: g.htmlLink || '',
    organizer: g.organizer && g.organizer.self === false ? (g.organizer.displayName || g.organizer.email || '') : '',
    base: vals,
  };
}
function extras(e, g, c) {
  const invite = g.organizer && g.organizer.self === false && !g.guestsCanModify;
  e.readonly = c.canEdit === false || !!g.locked || ['birthday', 'fromGmail'].includes(g.eventType) || invite || undefined;
  e.transparent = g.transparency === 'transparent' || undefined;
}
export function gDirty(e) {
  if (!e.g?.base) return false;
  const v = eventVals(e);
  return EVENT_FIELDS.some(f => !eq(v[f], e.g.base[f]));
}

/* ----------------------------------------------------------- bookkeeping */
function log(s, kind, msg) { s.g.log.unshift({ t: Date.now(), kind, msg }); if (s.g.log.length > 60) s.g.log.length = 60; }
const index = (s, e) => { s.g.index[key(e.g.cal, e.g.id)] = { local: e.id, cal: e.g.cal, id: e.g.id, title: e.title }; };
function unlink(s, e) { if (e.g) delete s.g.index[key(e.g.cal, e.g.id)]; delete e.g; }
function link(s, e, g, c, vals) { e.g = meta(g, c, vals); extras(e, g, c); index(s, e); }
const gCals = s => s.calendars.filter(c => c.type === 'google' && c.gId && !c.gGone);

/* ------------------------------------------------------------------ pull */
async function refreshRemote(ctx) {
  const r = await ctx.client.req('GET', `${CAL}/users/me/calendarList?maxResults=250`);
  const cals = (r.items || []).filter(c => !c.deleted && !c.hidden).map(c => ({
    id: c.id, name: c.summaryOverride || c.summary || 'Calendar', color: c.backgroundColor || '', primary: !!c.primary,
    canEdit: c.accessRole === 'owner' || c.accessRole === 'writer',
    defaultReminder: (c.defaultReminders || []).filter(x => x.method === 'popup').map(x => x.minutes).sort((a, b) => a - b)[0] ?? null,
  }));
  // Nothing changed? Then leave the data alone, so other devices don't refresh for nothing.
  const cur = store.state;
  const flagsChanged = cur.calendars.filter(x => x.type === 'google').some(c => {
    const rc = cals.find(x => x.id === c.gId);
    return !rc ? !c.gGone : (!!c.gGone || c.canEdit !== rc.canEdit || (c.defaultReminder ?? null) !== rc.defaultReminder);
  });
  if (cur.g.remote?.at && eq(cur.g.remote.calendars, cals) && !flagsChanged) return;
  upd(s => {
    s.g.remote = { calendars: cals, at: Date.now() };
    for (const c of s.calendars.filter(x => x.type === 'google')) {
      const rc = cals.find(x => x.id === c.gId);
      if (!rc) { if (!c.gGone) { c.gGone = true; log(s, 'error', `The Google calendar “${c.name}” is no longer available.`); } continue; }
      c.gGone = false; c.canEdit = rc.canEdit; c.defaultReminder = rc.defaultReminder;
    }
  });
}

/** Read every synced calendar's window, following page tokens, in as few round trips as possible. */
async function fetchWindows(ctx, cals) {
  const from = startOfDay(addDays(new Date(), -WINDOW_PAST)).toISOString(), to = startOfDay(addDays(new Date(), WINDOW_FUTURE)).toISOString();
  const res = new Map(cals.map(c => [c.id, { items: [], complete: false, error: null }]));
  let todo = cals.map(c => ({ c, token: null }));
  for (let round = 0; todo.length && round < 20; round++) {
    const reqs = todo.map(({ c, token }) => ({
      method: 'GET',
      url: `${CAL}/calendars/${enc(c.gId)}/events?singleEvents=true&showDeleted=false&maxResults=2500&timeMin=${enc(from)}&timeMax=${enc(to)}${token ? `&pageToken=${enc(token)}` : ''}`,
    }));
    const out = await ctx.client.batch(reqs);
    const next = [];
    out.forEach((r, i) => {
      const { c } = todo[i], acc = res.get(c.id);
      if (r.status >= 400) { acc.error = gErr(r); return; }
      acc.items.push(...(r.body?.items || []));
      if (r.body?.nextPageToken) next.push({ c, token: r.body.nextPageToken }); else acc.complete = true;
    });
    todo = next;
  }
  return { res, fromD: dstr(new Date(from)), toD: dstr(new Date(to)) };
}

function applyWindow(ctx, s, c, items, complete, fromD, toD) {
  const remote = new Map();
  for (const g of items) if (g.status !== 'cancelled') remote.set(g.id, g);
  for (const e of s.events.filter(x => x.g?.cal === c.gId)) {
    const g = remote.get(e.g.id);
    if (!g) {
      if (!complete) continue;
      const bs = String(e.g.base?.start || e.start || '');
      const bd = bs.length > 10 ? dstr(new Date(bs)) : bs;
      if (!bd || bd < fromD || bd >= toD) continue;
      if (gDirty(e)) { log(s, 'conflict', `“${e.title}” was deleted in Google Calendar but changed here, so it will be added back.`); unlink(s, e); ctx.stats.conflicts++; }
      else { delete s.g.index[key(e.g.cal, e.g.id)]; s.events = s.events.filter(x => x !== e); ctx.stats.removed++; }
      continue;
    }
    remote.delete(e.g.id);
    if (g.etag && g.etag === e.g.etag) { extras(e, g, c); continue; }
    const rv = fromGoogleEvent(g, c.defaultReminder ?? null);
    const localNewer = (e.updatedAt || 0) > (Date.parse(g.updated) || 0);
    const { out, conflicts } = merge3(eventVals(e), e.g.base, rv, EVENT_FIELDS, localNewer);
    if (!eq(out, eventVals(e))) { Object.assign(e, out); ctx.stats.updated++; }
    link(s, e, g, c, rv);
    if (conflicts.length) { ctx.stats.conflicts++; log(s, 'conflict', `“${e.title}” changed in both places (${conflicts.join(', ')}). Kept the ${localNewer ? 'Flowdeck' : 'Google'} version.`); }
  }
  const pendingSeries = new Set((s.g.ops || []).filter(o => o.cal === c.gId).map(o => o.id));
  for (const g of remote.values()) {
    if (s.g.index[key(c.gId, g.id)] || pendingSeries.has(g.recurringEventId)) continue; // deleted here, waiting to go
    const vals = fromGoogleEvent(g, c.defaultReminder ?? null);
    const match = s.events.find(x => !x.g && !x.ms && x.calendarId === c.id && normText(x.title) === vals.title && eventVals(x).start === vals.start);
    if (match) { link(s, match, g, c, vals); continue; }
    const e = { id: uid(), calendarId: c.id, ...vals, updatedAt: Date.now() };
    link(s, e, g, c, vals);
    s.events.push(e);
    ctx.stats.added++;
  }
}

async function pullAll(ctx) {
  const cals = gCals(store.state);
  if (!cals.length) return;
  const { res, fromD, toD } = await fetchWindows(ctx, cals);
  upd(s => {
    for (const c of cals) {
      const cur = s.calendars.find(x => x.id === c.id);
      const r = res.get(c.id);
      if (!cur) continue;
      if (r.error) { ctx.errors.push(`Calendar “${c.name}”: ${r.error.message}`); log(s, 'error', `Calendar “${c.name}”: ${r.error.message}`); continue; }
      applyWindow(ctx, s, cur, r.items, r.complete, fromD, toD);
    }
  });
}

/* ------------------------------------------------------------------ push */
function acceptPushed(item, sentVals, rv, fields) {
  const now = eventVals(item);
  for (const f of fields) if (eq(now[f], sentVals[f]) && rv[f] !== undefined) item[f] = rv[f];
}

async function create(ctx, e, c) {
  const sent = eventVals(e);
  const body = toGoogleEvent(e);
  for (const k of ['start', 'end']) for (const f of Object.keys(body[k])) if (body[k][f] == null) delete body[k][f];
  if (e.rrule) { const rec = googleRecurrence(e.rrule, e); if (rec) body.recurrence = rec; }
  const g = await ctx.client.req('POST', `${CAL}/calendars/${enc(c.gId)}/events`, body);
  ctx.stats.pushed++;
  if (body.recurrence) { upd(s => { s.events = s.events.filter(x => x.id !== e.id); }); ctx.repull = true; return; } // occurrences come back on the next read
  upd(s => {
    const cur = s.events.find(x => x.id === e.id);
    if (!cur) { ctx.orphans.push({ cal: c.gId, id: g.id }); return; }
    const rv = fromGoogleEvent(g, c.defaultReminder ?? null);
    acceptPushed(cur, sent, rv, EVENT_FIELDS);
    link(s, cur, g, c, rv);
  });
}

async function patch(ctx, e, c) {
  const lv = eventVals(e), bv = e.g.base || {};
  const changed = EVENT_FIELDS.filter(f => !eq(lv[f], bv[f]));
  if (!changed.length) return;
  if (changed.some(f => f === 'start' || f === 'end' || f === 'allDay')) for (const f of ['start', 'end', 'allDay']) if (!changed.includes(f)) changed.push(f);
  const body = toGoogleEvent(e, changed);
  if (eq(lv.allDay, bv.allDay)) for (const k of ['start', 'end']) if (body[k]) for (const f of Object.keys(body[k])) if (body[k][f] == null) delete body[k][f]; // only clear date/dateTime when switching all-day
  let g;
  try { g = await ctx.client.req('PATCH', `${CAL}/calendars/${enc(c.gId)}/events/${enc(e.g.id)}`, body); }
  catch (err) {
    if (err.status === 404 || err.status === 410) {
      upd(s => { const cur = s.events.find(x => x.id === e.id); if (cur) { unlink(s, cur); log(s, 'info', `“${cur.title}” was gone from Google Calendar, so it was added again.`); } });
      const cur = store.state.events.find(x => x.id === e.id);
      if (cur) await create(ctx, cur, c);
      return;
    }
    if (err.status === 403) {
      upd(s => { const cur = s.events.find(x => x.id === e.id); if (cur?.g) { Object.assign(cur, cur.g.base); cur.readonly = true; log(s, 'error', `Google Calendar doesn't allow changing “${cur.title}”, so your change was undone.`); } });
      return;
    }
    throw err;
  }
  ctx.stats.pushed++;
  upd(s => {
    const cur = s.events.find(x => x.id === e.id);
    if (!cur?.g) return;
    const rv = fromGoogleEvent(g, c.defaultReminder ?? null);
    acceptPushed(cur, lv, rv, changed);
    const base = { ...cur.g.base };
    for (const f of changed) base[f] = rv[f]; // the rest is merged on the next read
    cur.g = { ...meta(g, c, base), etag: '' };
    extras(cur, g, c);
  });
}

async function pushAll(ctx) {
  for (const c of gCals(store.state).filter(x => x.canEdit !== false)) {
    for (const id of store.state.events.filter(e => e.calendarId === c.id && !e.readonly).map(e => e.id)) {
      const e = store.state.events.find(x => x.id === id);
      if (!e) continue;
      await step(ctx, `“${e.title}”`, async () => {
        if (!e.g) await create(ctx, e, c);
        else if (e.g.cal === c.gId && !e.rrule && gDirty(e)) await patch(ctx, e, c);
      });
    }
  }
}

/* ------------------------------------------------------------- deletions */
export function collectDeletions(s) {
  const out = [], have = new Set();
  const add = d => { const k = key(d.cal, d.id); if (!have.has(k)) { have.add(k); out.push(d); } };
  const cals = new Map(gCals(s).map(c => [c.id, c]));
  const live = new Set();
  for (const e of s.events) {
    if (!e.g) continue;
    const c = cals.get(e.calendarId);
    if (!c || c.gId !== e.g.cal || e.rrule) add({ kind: 'event', cal: e.g.cal, id: e.g.id, title: e.title, unlink: e.id, move: !!c });
    else live.add(key(e.g.cal, e.g.id));
  }
  for (const [k, v] of Object.entries(s.g.index)) if (!live.has(k)) add({ kind: 'event', cal: v.cal, id: v.id, title: v.title });
  for (const op of s.g.ops || []) add({ kind: 'series', cal: op.cal, id: op.id, title: op.title });
  return out;
}

async function performDeletions(ctx, dels) {
  if (!dels.length) return;
  const results = await ctx.client.batch(dels.map(d => ({ method: 'DELETE', url: `${CAL}/calendars/${enc(d.cal)}/events/${enc(d.id)}` })));
  upd(s => {
    dels.forEach((d, i) => {
      const r = results[i];
      const gone = r.status < 300 || r.status === 404 || r.status === 410;
      if (!gone && r.status !== 403) { ctx.errors.push(`Deleting “${d.title}”: ${gErr(r).message}`); return; }
      if (r.status === 403) log(s, 'error', `Google Calendar didn't allow deleting “${d.title}”.`);
      else if (r.status < 300) ctx.stats.deleted++;
      if (d.kind === 'series') { s.g.ops = s.g.ops.filter(o => !(o.cal === d.cal && o.id === d.id)); return; }
      delete s.g.index[key(d.cal, d.id)];
      const e = d.unlink && s.events.find(x => x.id === d.unlink);
      if (e?.g?.id === d.id) unlink(s, e);
    });
  });
}

async function deletions(ctx) {
  const dels = collectDeletions(store.state);
  const real = dels.filter(d => !d.move);
  if (real.length > DELETE_GUARD && !store.state.g.allowDeletes) {
    upd(s => { s.g.held = { count: real.length, titles: real.slice(0, 6).map(d => d.title), at: Date.now() }; });
    await performDeletions(ctx, dels.filter(d => d.move));
    return;
  }
  await performDeletions(ctx, dels);
  if (store.state.g.held || store.state.g.allowDeletes) upd(s => { s.g.held = null; s.g.allowDeletes = false; });
}

export function resolveHeld(allow, opts = {}) {
  upd(s => {
    if (allow) s.g.allowDeletes = true;
    else {
      for (const d of collectDeletions(s)) {
        if (d.move) continue;
        if (d.kind === 'series') s.g.ops = s.g.ops.filter(o => !(o.cal === d.cal && o.id === d.id));
        else delete s.g.index[key(d.cal, d.id)];
      }
      log(s, 'info', 'Kept the events in Google Calendar; they will come back into Flowdeck.');
    }
    s.g.held = null;
  });
  return gSyncNow({ manual: true, ...opts });
}

/* -------------------------------------------------------- task reminders */
// Tasks with a reminder also become events in a Google calendar of their own,
// "Flowdeck reminders", each with a pop-up at that moment. The Google Calendar
// app on a phone then notifies you even when Flowdeck is closed. Flowdeck owns
// that calendar: it adds, moves and removes the events to match your tasks.
export const REMINDER_CAL = 'Flowdeck reminders';
const REM_KEEP = 864e5; // reminders that went off in the last day stay in the calendar

/** The reminders that should be in Google right now: taskId → { at, title }. */
export function wantedReminders(s = store.state, now = Date.now()) {
  const out = {};
  for (const t of s.tasks) {
    if (t.status === 'done' || !t.reminder) continue;
    if (t.reminder < now - REM_KEEP || t.reminder > now + WINDOW_FUTURE * 864e5) continue;
    out[t.id] = { at: minute(t.reminder), title: t.title || 'Task' };
  }
  return out;
}

/** Does Google's reminders calendar differ from the tasks? */
export function remindersPending(s = store.state) {
  const r = s.g.rem;
  if (!r) return false;
  const map = r.map || {};
  if (!r.on) return Object.keys(map).length > 0;
  if (!r.cal) return true;
  const want = wantedReminders(s);
  for (const id of new Set([...Object.keys(want), ...Object.keys(map)])) {
    const w = want[id], m = map[id];
    if (!w || !m || w.at !== m.at || w.title !== m.title) return true;
  }
  return false;
}

function reminderBody(t, at, tz) {
  const due = t.due ? `, due ${t.due}${t.dueTime ? ` at ${t.dueTime}` : ''}` : '';
  return {
    summary: `⏰ ${t.title || 'Task'}`,
    description: `A Flowdeck task${due}. Flowdeck keeps this calendar up to date, so change the task in Flowdeck rather than here.`,
    start: { dateTime: new Date(at).toISOString(), timeZone: tz },
    end: { dateTime: new Date(at + 15 * 60e3).toISOString(), timeZone: tz },
    reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 0 }] },
    transparency: 'transparent', // doesn't make you look busy
  };
}

async function syncReminders(ctx, again = true) {
  const r = store.state.g.rem;
  if (!r) return;
  const map = r.map || {};
  if (!r.on) { // switched off: take ours out of Google
    const ids = Object.keys(map);
    if (!ids.length) return;
    if (r.cal) await ctx.client.batch(ids.map(id => ({ method: 'DELETE', url: `${CAL}/calendars/${enc(r.cal)}/events/${enc(map[id].id)}` })));
    upd(s => { s.g.rem.map = {}; log(s, 'info', `Took ${ids.length} task reminder${ids.length > 1 ? 's' : ''} out of Google Calendar.`); });
    return;
  }
  let cal = r.cal;
  const listed = store.state.g.remote?.calendars || [];
  if (cal && store.state.g.remote?.at && !listed.some(c => c.id === cal)) cal = null; // deleted in Google: make it again
  if (!cal) {
    const made = await ctx.client.req('POST', `${CAL}/calendars`, { summary: REMINDER_CAL, description: 'Reminders for your Flowdeck tasks, so your phone notifies you. Flowdeck keeps this calendar up to date.', timeZone: localTz() });
    cal = made.id;
    upd(s => {
      s.g.rem.cal = cal; s.g.rem.map = {};
      // list it now, so the next round doesn't think it was deleted before the list is read again
      s.g.remote.calendars = [...(s.g.remote.calendars || []), { id: cal, name: REMINDER_CAL, color: '', primary: false, canEdit: true, defaultReminder: null }];
      log(s, 'info', `Made the Google calendar “${REMINDER_CAL}” for task reminders.`);
    });
  }
  const want = wantedReminders(store.state), have = store.state.g.rem.map;
  const tasks = new Map(store.state.tasks.map(t => [t.id, t])), tz = localTz();
  const ops = [];
  for (const [tid, m] of Object.entries(have)) if (!want[tid]) ops.push({ tid, kind: 'del', req: { method: 'DELETE', url: `${CAL}/calendars/${enc(cal)}/events/${enc(m.id)}` } });
  for (const [tid, w] of Object.entries(want)) {
    const m = have[tid];
    if (m && m.at === w.at && m.title === w.title) continue;
    const body = reminderBody(tasks.get(tid), w.at, tz);
    ops.push(m ? { tid, kind: 'patch', w, req: { method: 'PATCH', url: `${CAL}/calendars/${enc(cal)}/events/${enc(m.id)}`, body } }
      : { tid, kind: 'add', w, req: { method: 'POST', url: `${CAL}/calendars/${enc(cal)}/events`, body } });
  }
  if (!ops.length) return;
  const res = await ctx.client.batch(ops.map(o => o.req));
  let calGone = false, redo = false;
  upd(s => {
    const rm = s.g.rem.map;
    ops.forEach((o, i) => {
      const x = res[i], gone = x.status === 404 || x.status === 410;
      if (o.kind === 'del') { if (x.status < 300 || gone) delete rm[o.tid]; else ctx.errors.push(`Removing a reminder: ${gErr(x).message}`); return; }
      if (x.status < 300) { rm[o.tid] = { id: x.body.id, at: o.w.at, title: o.w.title }; ctx.stats.pushed++; return; }
      if (o.kind === 'add' && gone) { calGone = true; return; } // the whole calendar was deleted
      if (o.kind === 'patch' && gone) { delete rm[o.tid]; redo = true; return; } // this event was deleted in Google: add it back
      ctx.errors.push(`Reminder for “${o.w.title}”: ${gErr(x).message}`);
    });
    if (calGone) { s.g.rem.cal = null; s.g.rem.map = {}; }
  });
  if ((calGone || redo) && again) await syncReminders(ctx, false);
}

/** Turn phone reminders (through Google Calendar) on or off for all devices. */
export function setTaskReminders(on) {
  upd(s => { s.g.rem = { ...s.g.rem, on: !!on }; });
  return gSyncNow({ manual: true });
}

/* ------------------------------------------------------------------- run */
async function step(ctx, label, fn) {
  try { await fn(); } catch (err) {
    if (err.code && !err.status) throw err; // cloud / sign-in problem: stop this round
    console.warn('[gsync]', label, err);
    ctx.errors.push(`${label}: ${err.message}`);
    upd(s => log(s, 'error', `${label}: ${err.message}`));
  }
}

function summary(st) {
  const parts = [];
  const inn = st.added + st.updated + st.removed, out = st.pushed + st.deleted;
  if (inn) parts.push(`${inn} change${inn > 1 ? 's' : ''} from Google Calendar`);
  if (out) parts.push(`${out} change${out > 1 ? 's' : ''} sent`);
  if (st.conflicts) parts.push(`${st.conflicts} conflict${st.conflicts > 1 ? 's' : ''} resolved`);
  return parts.join(' · ');
}

/**
 * One sync round. `client` defaults to the live Apps Script client; tests pass a
 * fake. With `cloud` (default when online sync is set up) the round holds the
 * script's lease and starts/ends with an online-data sync.
 */
export async function runGSync({ client = gcal, pull = true, cloud = !!cloudConfig() } = {}) {
  if (!store.state.g.enabled) return null;
  if (client === gcal && !cloudConfig()) return null; // this device isn't linked (or was just disconnected)
  if (store.state.meta.demo) { upd(s => { s.g.error = 'Clear the demo data first (Settings → Your data), so demo events don’t end up in Google Calendar.'; }); return null; }
  const ctx = { client, errors: [], orphans: [], repull: false, stats: { added: 0, updated: 0, removed: 0, pushed: 0, deleted: 0, conflicts: 0 } };
  let leased = false;
  try {
    if (cloud) {
      const l = await client.lease();
      if (!l?.ok) return { skipped: true }; // another device is syncing right now
      leased = true;
      await cloudSync(); // start from the latest online copy
    }
    if (pull) await refreshRemote(ctx);
    await deletions(ctx);
    if (pull) await pullAll(ctx);
    await pushAll(ctx);
    for (const o of ctx.orphans) await client.req('DELETE', `${CAL}/calendars/${enc(o.cal)}/events/${enc(o.id)}`).catch(() => {});
    if (ctx.repull) await pullAll(ctx);
    await step(ctx, 'Task reminders', () => syncReminders(ctx));
  } catch (err) {
    console.error('[gsync]', err);
    ctx.errors.push(err.message);
  } finally {
    if (cloud) {
      try { await cloudSync(); } catch { /* reported by cloud.js */ }
      if (leased) await client.release();
    }
  }
  setLast({ sync: Date.now(), ...(pull ? { pull: Date.now() } : {}) });
  const error = ctx.errors.length ? (ctx.errors.length > 1 ? `${ctx.errors[0]} (+${ctx.errors.length - 1} more)` : ctx.errors[0]) : null;
  const sum = summary(ctx.stats);
  if (error !== store.state.g.error || sum) { // otherwise a quiet round leaves the data untouched
    upd(s => {
      s.g.error = error;
      if (sum) log(s, ctx.stats.conflicts ? 'conflict' : 'info', sum);
    });
  }
  ctx.summary = sum;
  return ctx;
}

/* ------------------------------------------------------- scheduling & UI */
// When this device last synced / read Google. Kept on the device: stamping the
// synced data every round would make every other device refresh for nothing.
const LAST = 'flowdeck:gsync-last';
let last = (() => { try { return JSON.parse(localStorage.getItem(LAST) || '{}'); } catch { return {}; } })();
function setLast(p) { last = { ...last, ...p }; try { localStorage.setItem(LAST, JSON.stringify(last)); } catch { /* full */ } }
export const gLastSync = () => last.sync || null;

let running = null, again = null, timer = null, pushTimer = null, booted = false, backoffUntil = 0;
const stateListeners = new Set();
export const isGSyncing = () => !!running;
export function onGSyncState(fn) { stateListeners.add(fn); return () => stateListeners.delete(fn); }
const emit = () => stateListeners.forEach(fn => { try { fn(!!running); } catch { /* ignore */ } });

export function gSyncNow(opts = {}) {
  if (running) { again = { pull: (again?.pull ?? false) || opts.pull !== false }; return running; }
  running = runGSync(opts)
    .then(ctx => { if (ctx?.errors?.length) backoffUntil = Date.now() + 60e3; return ctx; })
    .catch(err => { console.error('[gsync]', err); return null; })
    .finally(() => { running = null; emit(); if (again) { const o = again; again = null; setTimeout(() => gSyncNow(o), 300); } });
  emit();
  return running;
}

function hasPendingPush() {
  const s = store.state;
  if (s.g.ops?.length || remindersPending(s)) return true;
  const cals = new Map(gCals(s).map(c => [c.id, c]));
  const live = new Set();
  for (const e of s.events) {
    if (e.g) { live.add(key(e.g.cal, e.g.id)); if (!e.readonly && (gDirty(e) || cals.get(e.calendarId)?.gId !== e.g.cal || e.rrule)) return true; }
    else if (cals.has(e.calendarId)) return true;
  }
  return !s.g.held && Object.keys(s.g.index).some(k => !live.has(k));
}

export function startGSync() {
  clearInterval(timer);
  if (!store.state.g.enabled || !cloudConfig()) return;
  timer = setInterval(() => gSyncNow(), 5 * 60e3);
  setTimeout(() => gSyncNow(), 3000);
  if (booted) return;
  booted = true;
  store.subscribe(m => {
    const g = store.state.g;
    if (m.source === 'gsync' || m.source === 'cloud' || !g.enabled || g.held || pushTimer || Date.now() < backoffUntil) return;
    if (!hasPendingPush()) return;
    pushTimer = setTimeout(() => { pushTimer = null; gSyncNow({ pull: Date.now() - (last.pull || 0) > 120e3 }); }, 4000);
  });
  window.addEventListener('focus', () => { if (store.state.g.enabled && Date.now() - (last.pull || 0) > 90e3) gSyncNow(); });
}
export function stopGSync() { clearInterval(timer); timer = null; }

/* --- choosing calendars --- */
export async function enableGoogle(client = gcal) {
  upd(s => { s.g.enabled = true; s.g.error = null; });
  const ctx = { client };
  await refreshRemote(ctx);
  if (!store.state.calendars.some(c => c.type === 'google')) {
    const prim = store.state.g.remote.calendars.find(c => c.primary) || store.state.g.remote.calendars[0];
    if (prim) { const id = enableCalendar(prim.id); upd(s => { s.settings.defaultCalendar = id; }); }
  }
  startGSync();
}

export function enableCalendar(remoteId) {
  let id = null;
  upd(s => {
    const r = s.g.remote.calendars.find(x => x.id === remoteId);
    if (!r) return;
    const ex = s.calendars.find(c => c.type === 'google' && c.gId === remoteId);
    if (ex) { id = ex.id; return; }
    id = 'g' + uid();
    s.calendars.push({ id, name: r.name, color: /^#[0-9a-f]{6}$/i.test(r.color) ? r.color : M.COLORS[(s.calendars.length + 2) % M.COLORS.length], type: 'google', gId: r.id, canEdit: r.canEdit, defaultReminder: r.defaultReminder, visible: true });
    log(s, 'info', `Syncing the Google calendar “${r.name}”.`);
  });
  return id;
}

export function disableCalendar(localId) {
  upd(s => {
    const c = s.calendars.find(x => x.id === localId);
    if (!c) return;
    s.events = s.events.filter(e => e.calendarId !== localId && e.g?.cal !== c.gId);
    for (const [k, v] of Object.entries(s.g.index)) if (v.cal === c.gId) delete s.g.index[k];
    s.g.ops = (s.g.ops || []).filter(o => o.cal !== c.gId);
    s.calendars = s.calendars.filter(x => x.id !== localId);
    if (s.settings.defaultCalendar === localId) s.settings.defaultCalendar = 'personal';
    log(s, 'info', `Stopped syncing “${c.name}”. It is still in Google Calendar.`);
  });
}

export function disableGoogle() {
  stopGSync();
  upd(s => {
    const gcIds = new Set(s.calendars.filter(c => c.type === 'google').map(c => c.id));
    s.events = s.events.filter(e => !gcIds.has(e.calendarId));
    for (const e of s.events) delete e.g;
    s.calendars = s.calendars.filter(c => c.type !== 'google');
    if (gcIds.has(s.settings.defaultCalendar)) s.settings.defaultCalendar = 'personal';
    s.g = blankG();
  });
}
