// Two-way sync with Outlook calendars and Microsoft To Do (Microsoft Graph).
//
// * Each synced item keeps the Microsoft version it last agreed with (`ms.base`).
//   Local edits are found by comparing against it, so no other part of the app
//   needs to know about sync.
// * Pull, then push. When both sides changed, fields merge one by one; if the
//   same field changed in both places, the newer edit wins and the sync log says so.
// * Calendars: a rolling window read with calendarView (repeating meetings arrive
//   as single occurrences). To Do: one delta query per list.
// * Safety: more than DELETE_GUARD deletions in one sync wait for your OK, and
//   "missing" is only treated as "deleted" when Microsoft returned a complete answer.
import { store, blankMs } from './store.js';
import * as M from './model.js';
import { uid, dstr, pdate, addDays, addDaysStr, startOfDay, today, pad } from './util.js';
import { zonedToDate, localZoneName } from './ics.js';
import { graph as liveGraph, AuthError, msStatus, msConnect, msDisconnect } from './msgraph.js';

export const WINDOW_PAST = 30, WINDOW_FUTURE = 180, RECENT_DONE_DAYS = 30, DELETE_GUARD = 10;
export const EVENT_FIELDS = ['title', 'start', 'end', 'allDay', 'location', 'notes', 'reminder'];
export const TASK_FIELDS = ['title', 'notes', 'status', 'important', 'due', 'start', 'reminder', 'repeat', 'repeatInterval', 'steps'];
const PREFER = { Prefer: 'outlook.timezone="UTC", outlook.body-content-type="text"' };
const DOW = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const WD = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const WEEKDAYS = DOW.slice(1, 6);
const DAY = 864e5;
const enc = encodeURIComponent;
const eq = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const upd = fn => store.update(fn, { source: 'ms-sync' });
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ================================================================ mapping */
export const normText = v => String(v ?? '').replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
const minute = ms => Math.round(ms / 60000) * 60000;
const isoMin = v => (v == null || Number.isNaN(Date.parse(v)) ? null : new Date(minute(Date.parse(v))).toISOString());
const wallLocal = d => `${dstr(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}:00`;
const wallUtc = d => d.toISOString().slice(0, 19);
const stepsKey = steps => (steps || []).map(s => [normText(s.title), !!s.done]);

export function cleanBody(b) {
  if (!b?.content) return '';
  let t = b.content;
  if (b.contentType === 'html' || /^\s*<(!doctype|html|head|body|div|p|meta)\b/i.test(t)) {
    t = t.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h\d|tr)>/gi, '\n');
    t = new DOMParser().parseFromString(t, 'text/html').body.textContent || '';
  }
  return normText(t);
}

/* --- events --- */
export function eventVals(e) {
  const allDay = !!e.allDay;
  return {
    title: normText(e.title), allDay,
    start: allDay ? (String(e.start || '').slice(0, 10) || null) : isoMin(e.start),
    end: allDay ? (String(e.end || e.start || '').slice(0, 10) || null) : isoMin(e.end || e.start),
    location: normText(e.location), notes: normText(e.notes), reminder: e.reminder ?? null,
  };
}

function allDayDate(z) {
  const dt = z?.dateTime || '';
  if (!dt.includes('T') || /T00:00(:00(\.0+)?)?$/.test(dt)) return dt.slice(0, 10) || null;
  return dstr(zonedToDate(dt, z.timeZone));
}

export function fromGraphEvent(g) {
  const allDay = !!g.isAllDay;
  let start, end;
  if (allDay) {
    start = allDayDate(g.start);
    const endEx = allDayDate(g.end) || start;
    end = endEx > start ? addDaysStr(endEx, -1) : start; // Graph's all-day end is exclusive
  } else {
    start = isoMin(zonedToDate(g.start?.dateTime, g.start?.timeZone)?.toISOString());
    end = isoMin(zonedToDate(g.end?.dateTime, g.end?.timeZone)?.toISOString()) || start;
  }
  return {
    title: normText(g.subject) || '(No title)', allDay, start, end,
    location: normText(g.location?.displayName), notes: cleanBody(g.body),
    reminder: g.isReminderOn ? (g.reminderMinutesBeforeStart ?? 15) : null,
  };
}

export function toGraphEvent(e, fields = EVENT_FIELDS, tz = localZoneName()) {
  const v = eventVals(e), o = {}, has = f => fields.includes(f);
  const utc = tz === 'UTC';
  if (has('title')) o.subject = v.title || '(No title)';
  if (has('start') || has('end') || has('allDay')) {
    o.isAllDay = v.allDay;
    if (v.allDay) {
      o.start = { dateTime: `${v.start}T00:00:00`, timeZone: tz };
      o.end = { dateTime: `${addDaysStr(v.end || v.start, 1)}T00:00:00`, timeZone: tz };
    } else {
      const s = new Date(v.start), en = new Date(v.end || v.start);
      o.start = { dateTime: utc ? wallUtc(s) : wallLocal(s), timeZone: tz };
      o.end = { dateTime: utc ? wallUtc(en) : wallLocal(en), timeZone: tz };
    }
  }
  if (has('location')) o.location = { displayName: v.location };
  if (has('notes')) o.body = { contentType: 'text', content: v.notes };
  if (has('reminder')) { o.isReminderOn = v.reminder != null; if (v.reminder != null) o.reminderMinutesBeforeStart = v.reminder; }
  return o;
}

const untilDate = u => { if (!u) return null; const s = String(u); return /^\d{8}/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : s.slice(0, 10); };

export function eventRecurrence(rr, e, tz, weekStart = 1) {
  if (!rr?.freq) return null;
  const s = e.allDay ? pdate(String(e.start).slice(0, 10)) : new Date(e.start);
  const interval = Math.max(1, +rr.interval || 1);
  let pattern;
  switch (rr.freq) {
    case 'DAILY': pattern = { type: 'daily', interval }; break;
    case 'WEEKLY': pattern = {
      type: 'weekly', interval, firstDayOfWeek: weekStart === 1 ? 'monday' : 'sunday',
      daysOfWeek: (rr.byday?.length ? rr.byday : [WD[s.getDay()]]).map(x => DOW[WD.indexOf(String(x).slice(-2).toUpperCase())]).filter(Boolean),
    }; break;
    case 'MONTHLY': pattern = { type: 'absoluteMonthly', interval, dayOfMonth: s.getDate() }; break;
    case 'YEARLY': pattern = { type: 'absoluteYearly', interval, dayOfMonth: s.getDate(), month: s.getMonth() + 1 }; break;
    default: return null;
  }
  const startDate = dstr(s), until = untilDate(rr.until);
  const range = until ? { type: 'endDate', startDate, endDate: until }
    : rr.count ? { type: 'numbered', startDate, numberOfOccurrences: +rr.count } : { type: 'noEnd', startDate };
  if (tz && tz !== 'UTC') range.recurrenceTimeZone = tz;
  return { pattern, range };
}

/* --- tasks --- */
export function taskVals(t) {
  return {
    title: normText(t.title), notes: normText(t.notes),
    status: t.status === 'done' ? 'done' : t.status === 'doing' ? 'doing' : 'todo',
    important: !!t.important, due: t.due || null, start: t.start || null,
    reminder: t.reminder ? minute(t.reminder) : null,
    repeat: t.repeat || '', repeatInterval: t.repeat && t.repeat !== 'weekdays' ? Math.max(1, +t.repeatInterval || 1) : 1,
    steps: stepsKey(t.steps),
  };
}

function todoDate(z) {
  if (!z?.dateTime) return null;
  if (/T00:00(:00(\.0+)?)?$/.test(z.dateTime)) return z.dateTime.slice(0, 10); // a plain date in disguise
  return dstr(zonedToDate(z.dateTime, z.timeZone));
}

export function repeatFrom(rec) {
  const p = rec?.pattern;
  if (!p?.type) return { repeat: '', interval: 1 };
  const n = Math.max(1, +p.interval || 1);
  if (p.type === 'daily') return { repeat: 'daily', interval: n };
  if (p.type === 'weekly') {
    const d = (p.daysOfWeek || []).map(x => String(x).toLowerCase());
    if (n === 1 && d.length === 5 && WEEKDAYS.every(w => d.includes(w))) return { repeat: 'weekdays', interval: 1 };
    return { repeat: 'weekly', interval: n };
  }
  if (/monthly/i.test(p.type)) return { repeat: 'monthly', interval: n };
  if (/yearly/i.test(p.type)) return { repeat: 'yearly', interval: n };
  return { repeat: '', interval: 1 };
}

export function todoRecurrence(repeat, n, due) {
  const d = pdate(due);
  const pattern = {
    daily: { type: 'daily', interval: n },
    weekdays: { type: 'weekly', interval: 1, daysOfWeek: WEEKDAYS, firstDayOfWeek: 'sunday' },
    weekly: { type: 'weekly', interval: n, daysOfWeek: [DOW[d.getDay()]], firstDayOfWeek: 'sunday' },
    monthly: { type: 'absoluteMonthly', interval: n, dayOfMonth: d.getDate() },
    yearly: { type: 'absoluteYearly', interval: n, dayOfMonth: d.getDate(), month: d.getMonth() + 1 },
  }[repeat];
  return pattern ? { pattern, range: { type: 'noEnd', startDate: due } } : null;
}

export function fromGraphTask(g) {
  const rep = repeatFrom(g.recurrence);
  const steps = Array.isArray(g.checklistItems)
    ? g.checklistItems.map(c => ({ msId: c.id, title: normText(c.displayName), done: !!c.isChecked })) : null;
  const vals = {
    title: normText(g.title) || 'Untitled task', notes: cleanBody(g.body),
    status: g.status === 'completed' ? 'done' : g.status === 'inProgress' ? 'doing' : 'todo',
    important: g.importance === 'high', due: todoDate(g.dueDateTime), start: todoDate(g.startDateTime),
    reminder: g.isReminderOn && g.reminderDateTime?.dateTime ? minute(zonedToDate(g.reminderDateTime.dateTime, g.reminderDateTime.timeZone).getTime()) : null,
    repeat: rep.repeat, repeatInterval: rep.interval,
    steps: steps ? steps.map(s => [s.title, s.done]) : null, // null = unknown (not fetched)
  };
  const c = g.completedDateTime;
  return {
    vals, steps,
    completedAt: c?.dateTime ? zonedToDate(c.dateTime, c.timeZone).getTime() : null,
    mod: Date.parse(g.lastModifiedDateTime) || 0, created: Date.parse(g.createdDateTime) || Date.now(),
  };
}

/** Graph body for a task. `create` leaves empty fields out. Returns { body, sent }. */
export function toGraphTask(t, fields = TASK_FIELDS, { tz = localZoneName(), create = false } = {}) {
  const v = taskVals(t), body = {}, sent = [], has = f => fields.includes(f);
  const put = (f, key, val) => { if (create && (val == null || val === '')) return; body[key] = val; if (!sent.includes(f)) sent.push(f); };
  if (has('title')) put('title', 'title', v.title || 'Untitled task');
  if (has('notes')) put('notes', 'body', create && !v.notes ? null : { content: v.notes, contentType: 'text' });
  if (has('status')) put('status', 'status', { done: 'completed', doing: 'inProgress', todo: 'notStarted' }[v.status]);
  if (has('important')) put('important', 'importance', v.important ? 'high' : 'normal');
  const repeatSent = has('repeat') || has('repeatInterval');
  const due = v.due || (v.repeat && repeatSent ? today() : null); // To Do needs a due date to repeat
  if (has('due') || (repeatSent && v.repeat)) put('due', 'dueDateTime', due ? { dateTime: `${due}T00:00:00`, timeZone: tz } : null);
  if (has('start')) put('start', 'startDateTime', v.start ? { dateTime: `${v.start}T00:00:00`, timeZone: tz } : null);
  if (has('reminder')) {
    put('reminder', 'isReminderOn', create ? (v.reminder ? true : null) : !!v.reminder);
    if (v.reminder) body.reminderDateTime = { dateTime: wallLocal(new Date(v.reminder)), timeZone: tz };
  }
  if (repeatSent) {
    put('repeat', 'recurrence', v.repeat ? todoRecurrence(v.repeat, v.repeatInterval, due) : null);
    if (sent.includes('repeat') && !sent.includes('repeatInterval')) sent.push('repeatInterval');
  }
  return { body, sent };
}

/** Three-way merge, field by field. */
export function merge3(local, base, remote, fields, preferLocal) {
  const out = {}, conflicts = [];
  for (const f of fields) {
    const l = local[f], b = base ? base[f] : remote[f], r = remote[f];
    const lc = !eq(l, b), rc = !eq(r, b);
    if (lc && rc && !eq(l, r)) { out[f] = preferLocal ? l : r; conflicts.push(f); } else out[f] = rc ? r : l;
  }
  return { out, conflicts };
}

export function eventDirty(e) {
  if (!e.ms?.base) return false;
  const v = eventVals(e);
  return EVENT_FIELDS.some(f => !eq(v[f], e.ms.base[f]));
}
export function taskDirty(t) {
  if (!t.ms?.base) return false;
  const v = taskVals(t);
  return TASK_FIELDS.some(f => f === 'steps' ? t.ms.base.steps != null && !eq(v.steps, t.ms.base.steps) : !eq(v[f], t.ms.base[f]));
}
const eligibleTask = t => !M.isDone(t) || (t.completedAt && Date.now() - t.completedAt < RECENT_DONE_DAYS * DAY);
const recentRemoteDone = r => r.vals.status !== 'done' || Date.now() - (r.completedAt || r.mod) < RECENT_DONE_DAYS * DAY;

/* ============================================================= bookkeeping */
function log(s, kind, msg) { s.ms.log.unshift({ t: Date.now(), kind, msg }); if (s.ms.log.length > 60) s.ms.log.length = 60; }
const indexEvent = (s, e) => { s.ms.index.events[e.ms.id] = { local: e.id, cal: e.ms.cal, title: e.title }; };
const indexTask = (s, t) => { s.ms.index.tasks[t.ms.id] = { local: t.id, list: t.ms.list, title: t.title }; };
function unlinkEvent(s, e) { if (e.ms) delete s.ms.index.events[e.ms.id]; delete e.ms; }
function unlinkTask(s, t) { if (t.ms) delete s.ms.index.tasks[t.ms.id]; delete t.ms; for (const st of t.steps || []) delete st.msId; }
function unlinkList(s, l, why) {
  delete s.ms.lists[l.ms.id];
  for (const t of s.tasks) if (t.ms?.list === l.ms.id) unlinkTask(s, t);
  for (const [k, v] of Object.entries(s.ms.index.tasks)) if (v.list === l.ms.id) delete s.ms.index.tasks[k];
  delete l.ms;
  if (why) log(s, 'info', why);
}
/** Accept Microsoft's normalisation of fields we just sent, unless they were edited meanwhile. */
function acceptPushed(item, valsFn, sentVals, remoteVals, fields) {
  const now = valsFn(item);
  for (const f of fields) if (f !== 'steps' && eq(now[f], sentVals[f]) && remoteVals[f] !== undefined) item[f] = remoteVals[f];
}

/* =============================================================== remote */
async function refreshRemote(ctx) {
  const [cals, lists] = await Promise.all([ctx.graph.all('/me/calendars?$top=100'), ctx.graph.all('/me/todo/lists')]);
  const rc = cals.items.map(c => ({
    id: c.id, name: c.name || 'Calendar', color: /^#[0-9a-f]{6}$/i.test(c.hexColor || '') ? c.hexColor : '',
    isDefault: !!c.isDefaultCalendar, canEdit: c.canEdit !== false, owner: c.owner?.address || '',
  }));
  const rl = lists.items.filter(l => l.wellknownListName !== 'flaggedEmails')
    .map(l => ({ id: l.id, name: l.displayName || 'List', wellknown: l.wellknownListName || 'none', shared: !!l.isShared }));
  upd(s => {
    s.ms.remote = { calendars: rc, lists: rl, at: Date.now() };
    for (const c of s.calendars.filter(x => x.type === 'outlook')) {
      const r = rc.find(x => x.id === c.msId);
      if (!r) { if (cals.complete && !c.msGone) { c.msGone = true; log(s, 'error', `The Outlook calendar “${c.name}” is no longer available.`); } continue; }
      c.msGone = false; c.canEdit = r.canEdit; c.msName = r.name;
    }
    if (lists.complete) for (const l of s.lists.filter(x => x.ms?.id)) {
      if (!rl.some(x => x.id === l.ms.id)) unlinkList(s, l, `The To Do list behind “${l.name}” no longer exists, so it stopped syncing. Its tasks stay here.`);
    }
  });
}

/* ============================================================ calendars */
function eventMeta(g, c, vals) {
  return {
    id: g.id, cal: c.msId, ck: g.changeKey || '', type: g.type || 'singleInstance', master: g.seriesMasterId || null,
    join: g.onlineMeeting?.joinUrl || g.onlineMeetingUrl || '', web: g.webLink || '',
    organizer: g.isOrganizer === false ? (g.organizer?.emailAddress?.name || g.organizer?.emailAddress?.address || '') : '',
    base: vals,
  };
}
function applyExtras(e, g, c) {
  e.readonly = c.canEdit === false || g.isOrganizer === false || undefined;
  e.transparent = g.showAs === 'free' || undefined;
}
function linkEvent(s, e, g, c, vals) { e.ms = eventMeta(g, c, vals); applyExtras(e, g, c); indexEvent(s, e); }

async function pullCalendar(ctx, cal) {
  const from = startOfDay(addDays(new Date(), -WINDOW_PAST)), to = startOfDay(addDays(new Date(), WINDOW_FUTURE));
  const q = `startDateTime=${enc(from.toISOString())}&endDateTime=${enc(to.toISOString())}&$top=200`;
  const { items, complete } = await ctx.graph.all(`/me/calendars/${enc(cal.msId)}/calendarView?${q}`, PREFER);
  const remote = new Map();
  for (const g of items) if (!g.isCancelled && g.type !== 'seriesMaster') remote.set(g.id, g);
  const fromD = dstr(from), toD = dstr(to);
  upd(s => {
    const c = s.calendars.find(x => x.id === cal.id);
    if (!c) return;
    for (const e of s.events.filter(x => x.ms?.cal === c.msId)) {
      const g = remote.get(e.ms.id);
      if (!g) {
        if (!complete) continue;
        const bs = String(e.ms.base?.start || e.start || '');
        const bd = bs.length > 10 ? dstr(new Date(bs)) : bs;
        if (!bd || bd < fromD || bd >= toD) continue; // outside the window: unknown, leave it
        if (eventDirty(e)) { log(s, 'conflict', `“${e.title}” was deleted in Outlook but changed here, so it will be added back.`); unlinkEvent(s, e); ctx.stats.conflicts++; }
        else { delete s.ms.index.events[e.ms.id]; s.events = s.events.filter(x => x !== e); ctx.stats.removed++; }
        continue;
      }
      remote.delete(e.ms.id);
      if (g.changeKey && g.changeKey === e.ms.ck) { applyExtras(e, g, c); continue; }
      const rv = fromGraphEvent(g);
      const localNewer = (e.updatedAt || 0) > (Date.parse(g.lastModifiedDateTime) || 0);
      const { out, conflicts } = merge3(eventVals(e), e.ms.base, rv, EVENT_FIELDS, localNewer);
      if (!eq(out, eventVals(e))) { Object.assign(e, out); ctx.stats.updated++; }
      e.ms = eventMeta(g, c, rv);
      applyExtras(e, g, c);
      indexEvent(s, e);
      if (conflicts.length) { ctx.stats.conflicts++; log(s, 'conflict', `“${e.title}” changed in both places (${conflicts.join(', ')}). Kept the ${localNewer ? 'Flowdeck' : 'Outlook'} version.`); }
    }
    const pendingSeries = new Set((s.ms.ops || []).map(o => o.msId));
    for (const g of remote.values()) {
      // deleted here and waiting to be deleted in Outlook (e.g. held for your OK): don't bring it back
      if (s.ms.index.events[g.id] || pendingSeries.has(g.seriesMasterId)) continue;
      const vals = fromGraphEvent(g);
      const match = s.events.find(x => !x.ms && x.calendarId === c.id && normText(x.title) === vals.title && eventVals(x).start === vals.start);
      if (match) { linkEvent(s, match, g, c, vals); continue; }
      const e = { id: uid(), calendarId: c.id, ...vals, updatedAt: Date.now() };
      linkEvent(s, e, g, c, vals);
      s.events.push(e);
      ctx.stats.added++;
    }
  });
}

async function withZoneFallback(send) {
  try { return await send(localZoneName()); } catch (err) {
    if (err.status === 400 && /time ?zone/i.test(err.message)) return send('UTC'); // zone name not known to Outlook
    throw err;
  }
}

async function createEvent(ctx, e, c) {
  const sentVals = eventVals(e);
  const g = await withZoneFallback(tz => {
    const body = toGraphEvent(e, EVENT_FIELDS, tz);
    if (e.rrule) { const rec = eventRecurrence(e.rrule, e, tz, store.state.settings.weekStart); if (rec) body.recurrence = rec; }
    return ctx.graph.post(`/me/calendars/${enc(c.msId)}/events`, body, PREFER);
  });
  ctx.stats.pushed++;
  if (e.rrule) { // the series' occurrences come back with the next pull
    upd(s => { s.events = s.events.filter(x => x.id !== e.id); });
    ctx.repull.add(c.id);
    return;
  }
  upd(s => {
    const cur = s.events.find(x => x.id === e.id);
    if (!cur) { ctx.orphans.push({ kind: 'event', msId: g.id }); return; } // deleted while saving
    const rv = fromGraphEvent(g);
    acceptPushed(cur, eventVals, sentVals, rv, EVENT_FIELDS);
    linkEvent(s, cur, g, c, rv);
  });
}

async function patchEvent(ctx, e, c) {
  const lv = eventVals(e), bv = e.ms.base || {};
  const changed = EVENT_FIELDS.filter(f => !eq(lv[f], bv[f]));
  if (!changed.length) return;
  if (changed.some(f => f === 'start' || f === 'end' || f === 'allDay')) for (const f of ['start', 'end', 'allDay']) if (!changed.includes(f)) changed.push(f);
  let g;
  try {
    g = await withZoneFallback(tz => ctx.graph.patch(`/me/events/${enc(e.ms.id)}`, toGraphEvent(e, changed, tz), PREFER));
  } catch (err) {
    if (err.status === 404) {
      upd(s => { const cur = s.events.find(x => x.id === e.id); if (cur) { unlinkEvent(s, cur); log(s, 'info', `“${cur.title}” was gone from Outlook, so it was added again.`); } });
      const cur = store.state.events.find(x => x.id === e.id);
      if (cur) await createEvent(ctx, cur, c);
      return;
    }
    if (err.status === 403) {
      upd(s => { const cur = s.events.find(x => x.id === e.id); if (cur?.ms) { Object.assign(cur, cur.ms.base); cur.readonly = true; log(s, 'error', `Outlook doesn't allow changing “${cur.title}”, so your change was undone.`); } });
      return;
    }
    throw err;
  }
  ctx.stats.pushed++;
  upd(s => {
    const cur = s.events.find(x => x.id === e.id);
    if (!cur?.ms) return;
    const rv = fromGraphEvent(g);
    acceptPushed(cur, eventVals, lv, rv, changed);
    // Only the fields we sent are known to agree; the next pull merges the rest.
    const base = { ...cur.ms.base };
    for (const f of changed) base[f] = rv[f];
    cur.ms = { ...eventMeta(g, c, base), ck: '' };
    applyExtras(cur, g, c);
  });
}

async function pushEvents(ctx) {
  for (const c of store.state.calendars.filter(x => x.type === 'outlook' && x.msId && x.canEdit !== false && !x.msGone)) {
    const ids = store.state.events.filter(e => e.calendarId === c.id && !e.readonly).map(e => e.id);
    for (const id of ids) {
      const e = store.state.events.find(x => x.id === id);
      if (!e) continue;
      await step(ctx, `“${e.title}”`, async () => {
        if (!e.ms) await createEvent(ctx, e, c);
        else if (e.ms.cal === c.msId && !e.rrule && eventDirty(e)) await patchEvent(ctx, e, c);
      });
    }
  }
}

/* ================================================================ To Do */
function linkTask(s, t, g, L, r) {
  // pair up steps that already match by title so they are not uploaded twice
  if (r.steps) {
    const free = r.steps.filter(x => !(t.steps || []).some(st => st.msId === x.msId));
    for (const st of t.steps || []) {
      if (st.msId) continue;
      const i = free.findIndex(x => x.title === normText(st.title));
      if (i >= 0) { st.msId = free[i].msId; free.splice(i, 1); }
    }
  }
  t.ms = {
    id: g.id, list: L.ms.id, mod: r.mod,
    base: { ...r.vals, steps: r.vals.steps ?? stepsKey(t.steps) },
    cl: Object.fromEntries((r.steps || []).map(x => [x.msId, [x.title, x.done]])),
  };
  indexTask(s, t);
}

function removedTask(ctx, s, msId) {
  delete s.ms.index.tasks[msId];
  const t = s.tasks.find(x => x.ms?.id === msId);
  if (!t) return;
  if (taskDirty(t)) { log(s, 'conflict', `“${t.title}” was deleted in To Do but changed here, so it will be added back.`); unlinkTask(s, t); ctx.stats.conflicts++; return; }
  M.removeTaskIn(s, t.id);
  ctx.stats.removed++;
}

function applyRemoteTask(ctx, s, L, g) {
  const r = fromGraphTask(g);
  let t = s.tasks.find(x => x.ms?.id === g.id);
  if (!t) {
    if (s.ms.index.tasks[g.id]) return; // deleted here, deletion in To Do still pending
    if (!recentRemoteDone(r)) return;
    const title = r.vals.title.toLowerCase();
    t = s.tasks.find(x => !x.ms && x.listId === L.id && normText(x.title).toLowerCase() === title && (x.due || null) === r.vals.due && M.isDone(x) === (r.vals.status === 'done'));
    if (t) { linkTask(s, t, g, L, r); return; }
    t = M.blankTask({
      listId: L.id, title: r.vals.title, notes: r.vals.notes, status: r.vals.status, important: r.vals.important,
      due: r.vals.due, start: r.vals.start, reminder: r.vals.reminder, repeat: r.vals.repeat, repeatInterval: r.vals.repeatInterval,
      steps: (r.steps || []).map(x => ({ id: uid(), title: x.title, done: x.done, msId: x.msId })),
      completedAt: r.vals.status === 'done' ? (r.completedAt || Date.now()) : null, createdAt: r.created,
    }, s);
    s.tasks.push(t);
    linkTask(s, t, g, L, r);
    ctx.stats.added++;
    return;
  }
  const lv = taskVals(t);
  const rv = { ...r.vals, steps: r.vals.steps ?? t.ms.base?.steps ?? lv.steps };
  const localNewer = (t.updatedAt || 0) > r.mod;
  const { out, conflicts } = merge3(lv, t.ms.base, rv, TASK_FIELDS, localNewer);
  let changed = false;
  for (const f of TASK_FIELDS) {
    if (f === 'steps' || eq(out[f], lv[f])) continue;
    t[f] = out[f]; changed = true;
  }
  if (r.steps && !eq(out.steps, lv.steps) && eq(out.steps, rv.steps)) {
    t.steps = r.steps.map(x => ({ id: (t.steps.find(st => st.msId === x.msId) || {}).id || uid(), title: x.title, done: x.done, msId: x.msId }));
    changed = true;
  }
  if (out.status === 'done' && lv.status !== 'done') { t.completedAt = r.completedAt || Date.now(); if (t.timerStartedAt) { t.tracked = (t.tracked || 0) + (Date.now() - t.timerStartedAt) / 1000; t.timerStartedAt = null; } }
  if (out.status !== 'done' && lv.status === 'done') t.completedAt = null;
  if (changed) ctx.stats.updated++;
  t.ms.base = rv;
  t.ms.mod = r.mod;
  if (r.steps) t.ms.cl = Object.fromEntries(r.steps.map(x => [x.msId, [x.title, x.done]]));
  indexTask(s, t);
  if (conflicts.length) { ctx.stats.conflicts++; log(s, 'conflict', `“${t.title}” changed in both places (${conflicts.join(', ')}). Kept the ${localNewer ? 'Flowdeck' : 'To Do'} version.`); }
}

async function pullList(ctx, l) {
  const msId = l.ms.id;
  const st = store.state.ms.lists[msId] || { delta: null, expand: true };
  const start = ex => `/me/todo/lists/${enc(msId)}/tasks/delta` + (ex ? '?$expand=checklistItems' : '');
  let expand = st.expand !== false, full = !st.delta, res;
  try {
    res = await ctx.graph.all(st.delta || start(expand));
  } catch (err) {
    if (err instanceof AuthError) throw err;
    if (err.status === 404) { upd(s => { const L = s.lists.find(x => x.id === l.id); if (L?.ms) unlinkList(s, L, `The To Do list behind “${L.name}” no longer exists, so it stopped syncing. Its tasks stay here.`); }); return; }
    if (st.delta && (err.status === 410 || /syncstate|resync/i.test(err.code))) { full = true; res = await ctx.graph.all(start(expand)); }
    else if (!st.delta && expand && err.status === 400) { expand = false; res = await ctx.graph.all(start(false)); }
    else throw err;
  }
  const live = res.items.filter(g => !g['@removed']);
  if (expand && live.length && live.every(g => !('checklistItems' in g))) expand = false; // $expand was ignored
  if (!expand) {
    for (const g of live) {
      if (g.status === 'completed' && !recentRemoteDone(fromGraphTask(g))) continue;
      try { g.checklistItems = (await ctx.graph.all(`/me/todo/lists/${enc(msId)}/tasks/${enc(g.id)}/checklistItems`)).items; }
      catch (err) { if (err instanceof AuthError) throw err; delete g.checklistItems; }
    }
  }
  upd(s => {
    const L = s.lists.find(x => x.id === l.id);
    if (!L?.ms || L.ms.id !== msId) return;
    const seen = new Set();
    for (const g of res.items) {
      if (g['@removed']) { removedTask(ctx, s, g.id); continue; }
      seen.add(g.id);
      applyRemoteTask(ctx, s, L, g);
    }
    if (full && res.complete) for (const t of s.tasks.filter(x => x.ms?.list === msId && !seen.has(x.ms.id))) removedTask(ctx, s, t.ms.id);
    s.ms.lists[msId] = { delta: res.complete ? res.deltaLink : null, expand };
  });
}

/** Linked repeating tasks: wait for To Do's next occurrence; create it here only if it never comes. */
function resolveRecurring() {
  upd(s => {
    for (const t of s.tasks) {
      const a = t.ms?.awaitNext;
      if (!a) continue;
      const title = normText(t.title).toLowerCase();
      const found = s.tasks.some(x => x !== t && x.listId === t.listId && !M.isDone(x) && normText(x.title).toLowerCase() === title && (x.due || '') > (a.due || ''));
      if (found) { delete t.ms.awaitNext; continue; }
      if (++a.tries >= 3) {
        delete t.ms.awaitNext;
        if (t.repeat) { M.spawnRepeatIn(s, t); log(s, 'info', `Scheduled the next “${t.title}” (To Do didn't create it).`); }
      }
    }
  });
}

async function pushSteps(ctx, t, l) {
  const base = `/me/todo/lists/${enc(l.ms.id)}/tasks/${enc(t.ms.id)}/checklistItems`;
  const steps = t.steps.map(x => ({ ...x }));
  const cl = { ...(t.ms.cl || {}) }, created = {};
  const post = async st => { const c = await ctx.graph.post(base, { displayName: normText(st.title) || 'Step', isChecked: !!st.done }); created[st.id] = c.id; cl[c.id] = [normText(st.title), !!st.done]; };
  for (const st of steps) {
    const key = [normText(st.title), !!st.done];
    if (!st.msId || !cl[st.msId]) await post(st);
    else if (!eq(cl[st.msId], key)) {
      try { await ctx.graph.patch(`${base}/${enc(st.msId)}`, { displayName: key[0] || 'Step', isChecked: key[1] }); cl[st.msId] = key; }
      catch (err) { if (err.status !== 404) throw err; delete cl[st.msId]; await post(st); }
    }
  }
  const keep = new Set(steps.map(x => created[x.id] || x.msId).filter(Boolean));
  for (const id of Object.keys(cl)) {
    if (keep.has(id)) continue;
    try { await ctx.graph.del(`${base}/${enc(id)}`); } catch (err) { if (err.status !== 404) throw err; }
    delete cl[id];
  }
  return { created, cl, key: stepsKey(steps) };
}

async function createTask(ctx, t, l) {
  const sentVals = taskVals(t);
  const { body } = toGraphTask(t, TASK_FIELDS.filter(f => f !== 'steps'), { create: true });
  const g = await ctx.graph.post(`/me/todo/lists/${enc(l.ms.id)}/tasks`, body);
  ctx.stats.pushed++;
  const created = {}, cl = {};
  for (const st of t.steps || []) {
    const c = await ctx.graph.post(`/me/todo/lists/${enc(l.ms.id)}/tasks/${enc(g.id)}/checklistItems`, { displayName: normText(st.title) || 'Step', isChecked: !!st.done });
    created[st.id] = c.id; cl[c.id] = [normText(st.title), !!st.done];
  }
  upd(s => {
    const cur = s.tasks.find(x => x.id === t.id);
    if (!cur) { ctx.orphans.push({ kind: 'task', msId: g.id, list: l.ms.id }); return; }
    const r = fromGraphTask(g);
    acceptPushed(cur, taskVals, sentVals, r.vals, TASK_FIELDS);
    for (const st of cur.steps) if (created[st.id]) st.msId = created[st.id];
    cur.ms = { id: g.id, list: l.ms.id, mod: r.mod, base: { ...r.vals, steps: sentVals.steps }, cl };
    indexTask(s, cur);
  });
}

async function patchTask(ctx, t, l) {
  const lv = taskVals(t), bv = t.ms.base;
  const changed = TASK_FIELDS.filter(f => f !== 'steps' && !eq(lv[f], bv[f]));
  let g = null, sent = [];
  if (changed.length) {
    const built = toGraphTask(t, changed);
    sent = built.sent;
    try { g = await ctx.graph.patch(`/me/todo/lists/${enc(l.ms.id)}/tasks/${enc(t.ms.id)}`, built.body); }
    catch (err) {
      if (err.status === 404) {
        upd(s => { const cur = s.tasks.find(x => x.id === t.id); if (cur) { unlinkTask(s, cur); log(s, 'info', `“${cur.title}” was gone from To Do, so it was added again.`); } });
        const cur = store.state.tasks.find(x => x.id === t.id);
        if (cur) await createTask(ctx, cur, l);
        return;
      }
      throw err;
    }
    ctx.stats.pushed++;
  }
  let stepRes = null;
  if (bv.steps != null && !eq(lv.steps, bv.steps)) { stepRes = await pushSteps(ctx, t, l); ctx.stats.pushed++; }
  upd(s => {
    const cur = s.tasks.find(x => x.id === t.id);
    if (!cur?.ms) return;
    if (g) {
      const r = fromGraphTask(g);
      acceptPushed(cur, taskVals, lv, r.vals, sent);
      for (const f of sent) cur.ms.base[f] = r.vals[f]; // the rest is merged on the next pull
      cur.ms.mod = r.mod;
    }
    if (stepRes) {
      for (const st of cur.steps) if (stepRes.created[st.id]) st.msId = stepRes.created[st.id];
      cur.ms.cl = stepRes.cl;
      cur.ms.base.steps = stepRes.key;
    }
    indexTask(s, cur);
  });
}

async function pushTasks(ctx) {
  for (const l of store.state.lists.filter(x => x.ms?.id)) {
    const ids = store.state.tasks.filter(t => t.listId === l.id).map(t => t.id);
    for (const id of ids) {
      const t = store.state.tasks.find(x => x.id === id);
      if (!t) continue;
      await step(ctx, `“${t.title}”`, async () => {
        if (!t.ms) { if (eligibleTask(t)) await createTask(ctx, t, l); }
        else if (t.ms.list === l.ms.id && taskDirty(t)) await patchTask(ctx, t, l);
      });
    }
  }
}

/* ============================================================ deletions */
export function collectDeletions(s) {
  const out = [], have = new Set();
  const add = d => { if (!have.has(d.msId)) { have.add(d.msId); out.push(d); } };
  const cals = new Map(s.calendars.filter(c => c.type === 'outlook' && c.msId).map(c => [c.id, c]));
  const liveE = new Set();
  for (const e of s.events) {
    if (!e.ms) continue;
    const c = cals.get(e.calendarId);
    if (!c || c.msId !== e.ms.cal || e.rrule) add({ kind: 'event', msId: e.ms.id, title: e.title, unlink: e.id, move: !!c });
    else liveE.add(e.ms.id);
  }
  for (const [msId, v] of Object.entries(s.ms.index.events)) if (!liveE.has(msId)) add({ kind: 'event', msId, title: v.title });
  const lists = new Map(s.lists.filter(l => l.ms?.id).map(l => [l.id, l]));
  const liveT = new Set();
  for (const t of s.tasks) {
    if (!t.ms) continue;
    const l = lists.get(t.listId);
    if (!l || l.ms.id !== t.ms.list) add({ kind: 'task', msId: t.ms.id, list: t.ms.list, title: t.title, unlink: t.id, move: !!l });
    else liveT.add(t.ms.id);
  }
  for (const [msId, v] of Object.entries(s.ms.index.tasks)) if (!liveT.has(msId)) add({ kind: 'task', msId, list: v.list, title: v.title });
  for (const op of s.ms.ops || []) add(op);
  return out;
}

async function performDeletions(ctx, dels) {
  for (const d of dels) {
    let gone = true;
    try {
      if (d.kind === 'task') await ctx.graph.del(`/me/todo/lists/${enc(d.list)}/tasks/${enc(d.msId)}`);
      else await ctx.graph.del(`/me/events/${enc(d.msId)}`);
      ctx.stats.deleted++;
    } catch (err) {
      if (err instanceof AuthError) throw err;
      if (err.status === 404) { /* already gone */ } else if (err.status === 403) {
        upd(s => log(s, 'error', `Microsoft 365 didn't allow deleting “${d.title}”.`));
      } else { gone = false; ctx.errors.push(`Deleting “${d.title}”: ${err.message}`); }
    }
    if (!gone) continue;
    upd(s => {
      if (d.kind === 'task') { delete s.ms.index.tasks[d.msId]; const t = d.unlink && s.tasks.find(x => x.id === d.unlink); if (t?.ms?.id === d.msId) unlinkTask(s, t); }
      else if (d.kind === 'event') { delete s.ms.index.events[d.msId]; const e = d.unlink && s.events.find(x => x.id === d.unlink); if (e?.ms?.id === d.msId) unlinkEvent(s, e); }
      else s.ms.ops = s.ms.ops.filter(o => o.msId !== d.msId);
    });
  }
}

async function deletions(ctx) {
  const dels = collectDeletions(store.state);
  const real = dels.filter(d => !d.move).length;
  if (real > DELETE_GUARD && !store.state.ms.allowDeletes) {
    upd(s => { s.ms.held = { count: real, titles: dels.filter(d => !d.move).slice(0, 6).map(d => d.title), at: Date.now() }; });
    await performDeletions(ctx, dels.filter(d => d.move)); // moves are safe: the item is re-created right away
    return;
  }
  await performDeletions(ctx, dels);
  if (store.state.ms.held || store.state.ms.allowDeletes) upd(s => { s.ms.held = null; s.ms.allowDeletes = false; });
}

/** Answer for held deletions: true = delete in Microsoft 365 too, false = keep them there. */
export function resolveHeld(allow, opts = {}) {
  if (allow) { upd(s => { s.ms.allowDeletes = true; s.ms.held = null; }); return syncNow({ manual: true, ...opts }); }
  upd(s => {
    for (const d of collectDeletions(s)) {
      if (d.move) continue;
      if (d.kind === 'task') { delete s.ms.index.tasks[d.msId]; if (d.list && s.ms.lists[d.list]) s.ms.lists[d.list].delta = null; } // re-download them
      else if (d.kind === 'event') delete s.ms.index.events[d.msId];
      else s.ms.ops = s.ms.ops.filter(o => o.msId !== d.msId);
    }
    s.ms.held = null;
    log(s, 'info', 'Kept the items in Microsoft 365; they will come back into Flowdeck.');
  });
  return syncNow({ manual: true, ...opts });
}

/* ================================================================== run */
async function step(ctx, label, fn) {
  try { await fn(); } catch (err) {
    if (err instanceof AuthError) throw err;
    console.warn('[ms-sync]', label, err);
    ctx.errors.push(`${label}: ${err.message}`);
    upd(s => log(s, 'error', `${label}: ${err.message}`));
  }
}

function summary(st) {
  const parts = [];
  const inn = st.added + st.updated + st.removed, out = st.pushed + st.deleted;
  if (inn) parts.push(`${inn} change${inn > 1 ? 's' : ''} from Microsoft 365`);
  if (out) parts.push(`${out} change${out > 1 ? 's' : ''} sent`);
  if (st.conflicts) parts.push(`${st.conflicts} conflict${st.conflicts > 1 ? 's' : ''} resolved`);
  return parts.join(' · ');
}

export async function runSync({ graph = liveGraph, pull = true } = {}) {
  const s0 = store.state;
  if (!s0.ms.enabled || s0.ms.needsReauth) return null;
  if (s0.meta.demo) {
    upd(s => { s.ms.error = 'Clear the demo data first (Settings → Your data), so demo items don’t end up in Outlook.'; });
    return null;
  }
  const ctx = { graph, errors: [], repull: new Set(), orphans: [], stats: { added: 0, updated: 0, removed: 0, pushed: 0, deleted: 0, conflicts: 0 } };
  try {
    if (pull) await refreshRemote(ctx);
    await deletions(ctx); // before pulling, so deleted items don't come straight back
    if (pull) {
      for (const c of store.state.calendars.filter(x => x.type === 'outlook' && x.msId && !x.msGone)) await step(ctx, `Calendar “${c.name}”`, () => pullCalendar(ctx, c));
      for (const l of store.state.lists.filter(x => x.ms?.id)) await step(ctx, `List “${l.name}”`, () => pullList(ctx, l));
      resolveRecurring();
    }
    await pushEvents(ctx);
    await pushTasks(ctx);
    for (const o of ctx.orphans) {
      try { await graph.del(o.kind === 'task' ? `/me/todo/lists/${enc(o.list)}/tasks/${enc(o.msId)}` : `/me/events/${enc(o.msId)}`); } catch { /* best effort */ }
    }
    for (const id of ctx.repull) { const c = store.state.calendars.find(x => x.id === id); if (c) await step(ctx, `Calendar “${c.name}”`, () => pullCalendar(ctx, c)); }
  } catch (err) {
    if (err instanceof AuthError) {
      upd(s => {
        s.ms.error = err.message;
        if (err.code === 'reauth' || err.code === 'not_connected') s.ms.needsReauth = true;
        log(s, 'error', err.message);
      });
      return ctx;
    }
    console.error('[ms-sync]', err);
    ctx.errors.push(err.message);
  }
  upd(s => {
    s.ms.lastSync = Date.now();
    if (pull) s.ms.lastPull = Date.now();
    s.ms.error = ctx.errors.length ? (ctx.errors.length > 1 ? `${ctx.errors[0]} (+${ctx.errors.length - 1} more)` : ctx.errors[0]) : null;
    const sum = summary(ctx.stats);
    if (sum) log(s, ctx.stats.conflicts ? 'conflict' : 'info', sum);
  });
  ctx.summary = summary(ctx.stats);
  return ctx;
}

/* ======================================================== scheduling & UI */
let running = null, again = null, timer = null, pushTimer = null, booted = false, backoffUntil = 0;
const stateListeners = new Set();
export const isSyncing = () => !!running;
export function onSyncState(fn) { stateListeners.add(fn); return () => stateListeners.delete(fn); }
const emit = () => stateListeners.forEach(fn => { try { fn(!!running); } catch { /* ignore */ } });

async function withLock(fn) {
  // one window at a time: two open windows must not upload the same new item twice
  if (navigator.locks?.request) return navigator.locks.request('flowdeck-ms-sync', { ifAvailable: true }, lock => (lock ? fn() : null));
  return fn();
}

export function syncNow(opts = {}) {
  if (running) { again = { pull: (again?.pull ?? false) || opts.pull !== false }; return running; }
  running = withLock(() => runSync(opts))
    .then(ctx => { if (ctx?.errors?.length) backoffUntil = Date.now() + 60e3; return ctx; })
    .catch(err => { console.error('[ms-sync]', err); return null; })
    .finally(() => {
      running = null;
      emit();
      if (again) { const o = again; again = null; setTimeout(() => syncNow(o), 300); }
    });
  emit();
  return running;
}

function hasPendingPush() {
  const s = store.state;
  if (s.ms.ops?.length) return true;
  const cals = new Map(s.calendars.filter(c => c.type === 'outlook' && c.msId).map(c => [c.id, c]));
  const liveE = new Set();
  for (const e of s.events) {
    if (e.ms) { liveE.add(e.ms.id); if (!e.readonly && (eventDirty(e) || cals.get(e.calendarId)?.msId !== e.ms.cal || e.rrule)) return true; }
    else if (cals.has(e.calendarId)) return true;
  }
  if (!s.ms.held && Object.keys(s.ms.index.events).some(k => !liveE.has(k))) return true;
  const lists = new Map(s.lists.filter(l => l.ms?.id).map(l => [l.id, l]));
  const liveT = new Set();
  for (const t of s.tasks) {
    if (t.ms) { liveT.add(t.ms.id); if (taskDirty(t) || lists.get(t.listId)?.ms.id !== t.ms.list) return true; }
    else if (lists.has(t.listId) && eligibleTask(t)) return true;
  }
  return !s.ms.held && Object.keys(s.ms.index.tasks).some(k => !liveT.has(k));
}

/** Start background sync: every 5 minutes, on focus, and a few seconds after you change something. */
export function startMsSync() {
  clearInterval(timer);
  if (!store.state.ms.enabled) return;
  timer = setInterval(() => syncNow(), 5 * 60e3);
  setTimeout(() => syncNow(), 2500);
  if (booted) return;
  booted = true;
  store.subscribe(meta => {
    const ms = store.state.ms;
    if (meta.source === 'ms-sync' || !ms.enabled || ms.needsReauth || ms.held || pushTimer || Date.now() < backoffUntil) return;
    if (!hasPendingPush()) return;
    pushTimer = setTimeout(() => {
      pushTimer = null;
      syncNow({ pull: Date.now() - (store.state.ms.lastPull || 0) > 120e3 });
    }, 4000);
  });
  window.addEventListener('focus', () => {
    const ms = store.state.ms;
    if (ms.enabled && !ms.needsReauth && Date.now() - (ms.lastPull || 0) > 90e3) syncNow();
  });
}
export function stopMsSync() { clearInterval(timer); timer = null; }

/* --- connecting --- */
export async function beginConnect(clientId, tenant) {
  const { url } = await msConnect(clientId.trim(), (tenant || 'common').trim());
  upd(s => { s.ms.clientId = clientId.trim(); s.ms.tenant = (tenant || 'common').trim(); });
  return url;
}

/** Poll until the sign-in window has finished. Resolves the status, or null if cancelled. */
export async function waitForConnection(isCancelled = () => false) {
  for (let i = 0; i < 450; i++) {
    if (isCancelled()) return null;
    const st = await msStatus().catch(() => null);
    if (st?.connected) return st;
    await sleep(2000);
  }
  return null;
}

function forgetLinks(s) {
  const outlook = new Set(s.calendars.filter(c => c.type === 'outlook').map(c => c.id));
  s.events = s.events.filter(e => !outlook.has(e.calendarId));
  for (const e of s.events) delete e.ms;
  s.calendars = s.calendars.filter(c => c.type !== 'outlook');
  for (const t of s.tasks) { delete t.ms; for (const st of t.steps || []) delete st.msId; }
  for (const l of s.lists) delete l.ms;
  if (outlook.has(s.settings.defaultCalendar)) s.settings.defaultCalendar = 'personal';
  const keep = { clientId: s.ms.clientId, tenant: s.ms.tenant };
  s.ms = { ...blankMs(), ...keep };
}

export async function finishConnect(st) {
  const prev = store.state.ms.account?.username;
  upd(s => {
    if (prev && st.account?.username && prev.toLowerCase() !== st.account.username.toLowerCase()) forgetLinks(s); // another account: start clean
    s.ms.enabled = true; s.ms.needsReauth = false; s.ms.error = null; s.ms.account = st.account || null;
    log(s, 'info', `Connected as ${st.account?.username || 'your Microsoft account'}.`);
  });
  await refreshRemote({ graph: liveGraph });
  const s = store.state;
  if (!s.calendars.some(c => c.type === 'outlook')) {
    const def = s.ms.remote.calendars.find(c => c.isDefault) || s.ms.remote.calendars[0];
    if (def) { const id = enableCalendar(def.id); upd(x => { x.settings.defaultCalendar = id; }); }
  }
  if (!s.lists.some(l => l.ms)) {
    const dl = s.ms.remote.lists.find(l => l.wellknown === 'defaultList');
    if (dl) enableList(dl.id);
  }
  startMsSync();
  return syncNow({ manual: true });
}

export async function disconnect() {
  stopMsSync();
  try { await msDisconnect(); } catch { /* server may be gone; forget locally anyway */ }
  upd(s => { forgetLinks(s); log(s, 'info', 'Disconnected from Microsoft 365.'); });
}

/* --- choosing what to sync --- */
export function enableCalendar(remoteId) {
  let id = null;
  upd(s => {
    const r = s.ms.remote.calendars.find(x => x.id === remoteId);
    if (!r) return;
    const ex = s.calendars.find(c => c.type === 'outlook' && c.msId === remoteId);
    if (ex) { id = ex.id; return; }
    id = 'o' + uid();
    s.calendars.push({ id, name: r.name, color: r.color || M.COLORS[(s.calendars.length + 1) % M.COLORS.length], type: 'outlook', msId: r.id, canEdit: r.canEdit, visible: true });
  });
  return id;
}

export function disableCalendar(localId) {
  upd(s => {
    const c = s.calendars.find(x => x.id === localId);
    if (!c) return;
    for (const e of s.events) if (e.ms?.cal === c.msId) delete s.ms.index.events[e.ms.id];
    s.events = s.events.filter(e => e.calendarId !== localId && e.ms?.cal !== c.msId);
    for (const [k, v] of Object.entries(s.ms.index.events)) if (v.cal === c.msId) delete s.ms.index.events[k];
    s.calendars = s.calendars.filter(x => x.id !== localId);
    if (s.settings.defaultCalendar === localId) s.settings.defaultCalendar = 'personal';
    log(s, 'info', `Stopped syncing the calendar “${c.name}”. It is still in Outlook.`);
  });
}

/** The Flowdeck list a To Do list would be paired with (existing or new). */
export function listTarget(r, s = store.state) {
  if (r.wellknown === 'defaultList') { const inbox = s.lists.find(l => l.id === 'inbox' && !l.ms); if (inbox) return inbox; }
  return s.lists.find(l => !l.ms && normText(l.name).toLowerCase() === normText(r.name).toLowerCase()) || null;
}

export function enableList(remoteId) {
  upd(s => {
    const r = s.ms.remote.lists.find(x => x.id === remoteId);
    if (!r || s.lists.some(l => l.ms?.id === remoteId)) return;
    let l = listTarget(r, s);
    if (!l) {
      l = { id: uid(), name: r.name, icon: r.wellknown === 'defaultList' ? '📥' : '📋', color: M.COLORS[s.lists.length % M.COLORS.length], order: Math.max(0, ...s.lists.map(x => x.order || 0)) + 1 };
      s.lists.push(l);
    }
    l.ms = { id: r.id, wellknown: r.wellknown };
    s.ms.lists[r.id] = { delta: null, expand: true };
    log(s, 'info', `Syncing “${l.name}” with the To Do list “${r.name}”.`);
  });
}

export function disableList(localId) {
  upd(s => { const l = s.lists.find(x => x.id === localId); if (l?.ms) unlinkList(s, l, `Stopped syncing “${l.name}”. Its tasks stay in both places.`); });
}

/** Create a To Do list for a Flowdeck list and start syncing it. */
export async function createRemoteList(localId, graph = liveGraph) {
  const l = store.state.lists.find(x => x.id === localId);
  if (!l || l.ms) return;
  const r = await graph.post('/me/todo/lists', { displayName: l.name });
  upd(s => {
    const L = s.lists.find(x => x.id === localId);
    if (!L) return;
    s.ms.remote.lists.push({ id: r.id, name: r.displayName || L.name, wellknown: 'none', shared: false });
    L.ms = { id: r.id, wellknown: 'none' };
    s.ms.lists[r.id] = { delta: null, expand: true };
    log(s, 'info', `Created the To Do list “${L.name}”.`);
  });
  return syncNow({ manual: true, graph });
}
