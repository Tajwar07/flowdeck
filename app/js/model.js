// Domain logic: tasks, lists, events, habits, notes, stats and scheduling.
import { store } from './store.js';
import { uid, today, dstr, pdate, addDays, addDaysStr, diffDays, combine, startOfDay, daysInMonth, round15, nextMonday } from './util.js';
import { expand } from './ics.js';
import { urgencyAt } from './urgency.js';

export const S = () => store.state;
/** How pressing a task is now (see urgency.js). */
export const urgency = (t, now = Date.now()) => urgencyAt(t, now);

export const PRIO = [
  { v: 0, name: 'None', short: '—', color: 'var(--p0)' },
  { v: 1, name: 'Low', short: 'Low', color: 'var(--p1)' },
  { v: 2, name: 'Medium', short: 'Med', color: 'var(--p2)' },
  { v: 3, name: 'High', short: 'High', color: 'var(--p3)' },
  { v: 4, name: 'Urgent', short: 'Urgent', color: 'var(--p4)' },
];

export const SMART = {
  myday: { name: 'My Day', icon: 'sun', color: '#ffb547' },
  important: { name: 'Important', icon: 'star', color: '#ff6b9a' },
  planned: { name: 'Planned', icon: 'calendar', color: '#4cc3ff' },
  all: { name: 'All tasks', icon: 'layers', color: '#9b87ff' },
  completed: { name: 'Completed', icon: 'check-circle', color: '#2ed3a0' },
};

export const REPEATS = [
  { v: '', name: 'Does not repeat' }, { v: 'daily', name: 'Daily' }, { v: 'weekdays', name: 'Weekdays' },
  { v: 'weekly', name: 'Weekly' }, { v: 'monthly', name: 'Monthly' }, { v: 'yearly', name: 'Yearly' },
];

export const COLORS = ['#7c5cff', '#4c8dff', '#4cc3ff', '#14b8a6', '#2ed3a0', '#a3e635', '#ffb547', '#ff9f43', '#ff6b6b', '#ff6b9a', '#e879f9', '#94a3b8'];

/* ================================================================ tasks */
export const task = id => S().tasks.find(t => t.id === id);
export const list = id => S().lists.find(l => l.id === id);
export const isDone = t => t.status === 'done';
export const listColor = t => list(t.listId)?.color || 'var(--accent)';
export const sortedLists = () => S().lists.slice().sort((a, b) => (a.order || 0) - (b.order || 0));

export function dueDate(t) { return t.due ? combine(t.due, t.dueTime || '23:59') : null; }
export function isOverdue(t, now = new Date()) {
  if (isDone(t) || !t.due) return false;
  return t.dueTime ? dueDate(t) < now : t.due < today();
}
export const daysUntilDue = t => (t.due ? diffDays(new Date(), pdate(t.due)) : null);
export const isUrgent = t => !isDone(t) && (t.priority >= 4 || (t.due != null && daysUntilDue(t) <= 1));
export const isImportant = t => !!t.important || t.priority >= 3;
export function quadrant(t) { const u = isUrgent(t), i = isImportant(t); return u && i ? 1 : i ? 2 : u ? 3 : 4; }
export function progress(t) {
  if (isDone(t)) return 100;
  const sub = subtaskCount(t);
  if (sub) return Math.round((sub.done / sub.total) * 100);
  if (t.steps?.length) return Math.round((t.steps.filter(s => s.done).length / t.steps.length) * 100);
  return t.progress || 0;
}

/* ---------------------------------------------------- head tasks & subtasks */
export const children = id => S().tasks.filter(t => t.parentId === id);
export function descendants(id, tasks = S().tasks) {
  const out = [], seen = new Set([id]);
  const walk = pid => { for (const t of tasks) if (t.parentId === pid && !seen.has(t.id)) { seen.add(t.id); out.push(t); walk(t.id); } };
  walk(id);
  return out;
}
/** Head tasks above t, outermost first. */
export function ancestors(t) {
  const out = [], seen = new Set();
  let p = t?.parentId ? task(t.parentId) : null;
  while (p && !seen.has(p.id)) { out.unshift(p); seen.add(p.id); p = p.parentId ? task(p.parentId) : null; }
  return out;
}
/** Can `childId` be placed under `parentId` (no loops)? */
export function canParent(childId, parentId) {
  if (!parentId) return true;
  if (childId === parentId) return false;
  return !descendants(childId).some(d => d.id === parentId);
}
/** All subtasks at every level: { done, total } or null if none. */
export function subtaskCount(t) {
  const all = descendants(t.id);
  return all.length ? { done: all.filter(isDone).length, total: all.length } : null;
}
/** Complete a head task together with all its open subtasks. */
export function completeTree(id) {
  store.update(s => {
    const now = Date.now();
    for (const t of [s.tasks.find(x => x.id === id), ...descendants(id, s.tasks)]) {
      if (!t || t.status === 'done') continue;
      stopTimerOn(t);
      t.status = 'done'; t.completedAt = now; t.updatedAt = now;
    }
  }, { id, source: 'toggle' });
}
export const tracked = t => (t.tracked || 0) + (t.timerStartedAt ? (Date.now() - t.timerStartedAt) / 1000 : 0);
export const runningTask = () => S().tasks.find(t => t.timerStartedAt);
export function isBlocked(t) { return !isDone(t) && t.dependsOn?.some(id => { const d = task(id); return d && !isDone(d); }); }

/** Urgency x importance score used by the "Smart" sort and suggestions. */
export function smartScore(t) {
  let s = t.priority * 10 + (t.important ? 14 : 0);
  const d = daysUntilDue(t);
  if (d != null) s += d < 0 ? 45 : d === 0 ? 34 : d === 1 ? 22 : d <= 3 ? 14 : d <= 7 ? 7 : 0;
  if (t.myDay === today()) s += 6;
  if (t.status === 'doing') s += 5;
  if (isBlocked(t)) s -= 20;
  return s;
}

export function inMyDay(t) {
  const td = today();
  if (t.myDay === td) return true;
  if (!S().settings.autoMyDay || !t.due) return false;
  if (isDone(t)) return !!t.completedAt && dstr(new Date(t.completedAt)) === td && t.due <= td;
  return t.due <= td;
}

export function tasksFor(key) {
  const T = S().tasks;
  switch (key) {
    case 'myday': return T.filter(inMyDay);
    case 'important': return T.filter(t => t.important);
    case 'planned': return T.filter(t => t.due);
    case 'all': return T.slice();
    case 'completed': return T.filter(isDone);
    default: return T.filter(t => t.listId === key);
  }
}
export const countFor = key => (key === 'completed' ? 0 : tasksFor(key).filter(t => !isDone(t)).length);

const SORTS = {
  manual: (a, b) => (a.order || 0) - (b.order || 0),
  smart: (a, b) => smartScore(b) - smartScore(a),
  due: (a, b) => (a.due || '9999').localeCompare(b.due || '9999') || (a.dueTime || '99').localeCompare(b.dueTime || '99') || b.priority - a.priority,
  priority: (a, b) => b.priority - a.priority || (b.important ? 1 : 0) - (a.important ? 1 : 0) || (a.due || '9999').localeCompare(b.due || '9999'),
  created: (a, b) => b.createdAt - a.createdAt,
  alpha: (a, b) => a.title.localeCompare(b.title),
};
export const SORT_NAMES = { manual: 'My order', smart: 'Smart (urgency × importance)', due: 'Due date', priority: 'Priority', created: 'Newest first', alpha: 'Alphabetical' };
export const sortTasks = (arr, mode = 'manual') => arr.sort(SORTS[mode] || SORTS.manual);

export function listPrefs(key) {
  return { mode: 'list', sort: key === 'planned' ? 'due' : 'manual', showDone: false, prio: 0, tag: '', ...(S().settings.listPrefs[key] || {}) };
}
export function setListPrefs(key, patch) {
  store.update(s => { s.settings.listPrefs[key] = { ...(s.settings.listPrefs[key] || {}), ...patch }; });
}

/** A complete task object with every field set (does not add it). */
export function blankTask(p = {}, s = S()) {
  const orders = s.tasks.map(t => t.order || 0);
  const order = s.settings.newOnTop ? Math.min(0, ...orders) - 1 : Math.max(0, ...orders) + 1;
  const t = {
    id: uid(), listId: 'inbox', title: 'Untitled task',
    notes: '', priority: 0, important: false, status: 'todo', myDay: null,
    due: null, dueTime: null, start: null, reminder: null, remindedAt: null,
    repeat: '', repeatInterval: 1, estimate: null, tracked: 0, timerStartedAt: null,
    steps: [], tags: [], dependsOn: [], progress: 0, when: '', parentId: null,
    createdAt: Date.now(), updatedAt: Date.now(), completedAt: null, order,
    ...p,
  };
  t.title = (t.title || 'Untitled task').trim();
  const parent = t.parentId ? s.tasks.find(x => x.id === t.parentId) : null;
  if (t.parentId && !parent) t.parentId = null;
  if (parent && !p.listId) t.listId = parent.listId; // subtasks live with their head task
  if (!s.lists.some(l => l.id === t.listId)) t.listId = 'inbox';
  return t;
}

export function newTask(p = {}) {
  const t = blankTask(p);
  t.id = uid();
  store.update(st => { st.tasks.push(t); }, { source: 'add', id: t.id });
  return t.id;
}

export function updateTask(id, patch, meta = {}) {
  if ('parentId' in patch && !canParent(id, patch.parentId)) patch = { ...patch, parentId: task(id)?.parentId ?? null };
  store.update(s => {
    const t = s.tasks.find(x => x.id === id);
    if (!t) return;
    const movedList = 'listId' in patch && patch.listId !== t.listId;
    Object.assign(t, patch);
    if (t.start && t.due && t.start > t.due) t.due = t.start;
    t.updatedAt = Date.now();
    if (movedList) for (const d of descendants(id, s.tasks)) { d.listId = t.listId; d.updatedAt = t.updatedAt; } // subtasks move along
  }, { id, ...meta });
}

export function nextRepeatDate(ds, freq, n = 1) {
  const d = pdate(ds);
  switch (freq) {
    case 'daily': d.setDate(d.getDate() + n); break;
    case 'weekdays': do { d.setDate(d.getDate() + 1); } while (d.getDay() === 0 || d.getDay() === 6); break;
    case 'weekly': d.setDate(d.getDate() + 7 * n); break;
    case 'monthly': { const day = d.getDate(); d.setDate(1); d.setMonth(d.getMonth() + n); d.setDate(Math.min(day, daysInMonth(d))); break; }
    case 'yearly': d.setFullYear(d.getFullYear() + n); break;
    default: d.setDate(d.getDate() + 1);
  }
  return dstr(d);
}

function stopTimerOn(t) {
  if (t.timerStartedAt) { t.tracked = (t.tracked || 0) + (Date.now() - t.timerStartedAt) / 1000; t.timerStartedAt = null; }
}

/** Add the next occurrence of a repeating task to state `s` (inside store.update). */
export function spawnRepeatIn(s, t) {
  let due = nextRepeatDate(t.due || today(), t.repeat, t.repeatInterval || 1);
  while (due < today()) due = nextRepeatDate(due, t.repeat, t.repeatInterval || 1);
  const shift = t.due ? diffDays(pdate(t.due), pdate(due)) : 0;
  const next = {
    ...structuredClone(t), id: uid(), status: 'todo', completedAt: null, tracked: 0, timerStartedAt: null,
    due, start: t.start ? addDaysStr(t.start, shift) : null, myDay: null, remindedAt: null,
    reminder: t.reminder ? t.reminder + shift * 864e5 : null, createdAt: Date.now(), updatedAt: Date.now(),
    steps: t.steps.map(x => ({ id: uid(), title: x.title, done: false })), progress: 0,
  };
  delete next.ms; // a brand-new item as far as sync is concerned
  t.repeat = '';
  s.tasks.push(next);
  return next;
}

/** Toggle completion. Completing a repeating task schedules the next one. */
export function toggleDone(id) {
  const res = {};
  store.update(s => {
    const t = s.tasks.find(x => x.id === id);
    if (!t) return;
    t.updatedAt = Date.now();
    if (isDone(t)) { t.status = 'todo'; t.completedAt = null; return; }
    stopTimerOn(t);
    t.status = 'done';
    t.completedAt = Date.now();
    if (s.focus.taskId === id && !s.focus.running) s.focus.taskId = null;
    if (t.repeat && t.ms?.id) {
      // Synced with Microsoft To Do: To Do creates the next one itself. Sync waits
      // for it and only creates it here if it never arrives (no duplicates).
      t.ms.awaitNext = { due: t.due, tries: 0 };
      res.syncNext = true;
    } else if (t.repeat) {
      res.next = spawnRepeatIn(s, t);
    }
    res.completed = true;
  }, { id, source: 'toggle' });
  return res;
}

export function setStatus(id, status) {
  const t = task(id);
  if (!t) return;
  if (status === 'done') { if (!isDone(t)) toggleDone(id); return; }
  updateTask(id, { status, completedAt: null });
}

/** Remove a task and every reference to it from state `s` (inside store.update). */
export function removeTaskIn(s, id) {
  s.tasks = s.tasks.filter(t => t.id !== id);
  for (const t of s.tasks) {
    if (t.dependsOn?.includes(id)) t.dependsOn = t.dependsOn.filter(x => x !== id);
    if (t.parentId === id) t.parentId = null; // subtasks deleted elsewhere (e.g. by sync) become top-level
  }
  for (const e of s.events) if (e.taskId === id) e.taskId = null;
  for (const e of s.diary || []) if (e.taskId === id) e.taskId = null;
  if (s.focus.taskId === id) s.focus.taskId = null;
}

/** Delete a task together with all its subtasks. */
export function deleteTask(id) {
  store.update(s => {
    for (const d of descendants(id, s.tasks).reverse()) removeTaskIn(s, d.id);
    removeTaskIn(s, id);
  }, { id, source: 'delete' });
}

export function duplicateTask(id) {
  const t = task(id);
  if (!t) return null;
  const copy = structuredClone(t);
  delete copy.id;
  delete copy.ms; // the copy is a new item for Microsoft To Do
  return newTask({ ...copy, title: t.title + ' (copy)', status: 'todo', completedAt: null, tracked: 0, timerStartedAt: null, steps: copy.steps.map(x => ({ id: uid(), title: x.title, done: false })) });
}

export function reorder(ids) {
  store.update(s => { ids.forEach((id, i) => { const t = s.tasks.find(x => x.id === id); if (t) t.order = i; }); }, { source: 'reorder' });
}

export function toggleTimer(id) {
  store.update(s => {
    const t = s.tasks.find(x => x.id === id);
    if (!t) return;
    if (t.timerStartedAt) { stopTimerOn(t); return; }
    for (const o of s.tasks) stopTimerOn(o);
    t.timerStartedAt = Date.now();
    if (t.status === 'todo') t.status = 'doing';
  }, { id, source: 'timer' });
}

export function addStep(id, title) {
  store.update(s => { const t = s.tasks.find(x => x.id === id); if (t) { t.steps.push({ id: uid(), title, done: false }); t.updatedAt = Date.now(); } }, { id });
}

/* ================================================================ lists */
export function newList({ name, icon = '📋', color = COLORS[Math.floor(Math.random() * COLORS.length)] }) {
  const id = uid();
  store.update(s => { s.lists.push({ id, name: name.trim() || 'Untitled list', icon, color, order: Math.max(0, ...s.lists.map(l => l.order || 0)) + 1 }); });
  return id;
}
export function updateList(id, patch) { store.update(s => { Object.assign(s.lists.find(l => l.id === id) || {}, patch); }); }
export function deleteList(id) {
  if (id === 'inbox') return;
  store.update(s => {
    // A list synced with To Do is only removed here: unlink it so sync doesn't delete it in To Do.
    const l = s.lists.find(x => x.id === id);
    if (l?.ms?.id && s.ms) {
      delete s.ms.lists[l.ms.id];
      for (const t of s.tasks) if (t.listId === id && t.ms) { delete s.ms.index.tasks[t.ms.id]; delete t.ms; }
    }
    const gone = new Set(s.tasks.filter(t => t.listId === id).map(t => t.id));
    s.tasks = s.tasks.filter(t => !gone.has(t.id));
    for (const t of s.tasks) t.dependsOn = t.dependsOn.filter(x => !gone.has(x));
    s.lists = s.lists.filter(l => l.id !== id);
    delete s.settings.listPrefs[id];
  });
}

/* ============================================================== events */
export const calendar = id => S().calendars.find(c => c.id === id);
/** Calendars you can add events to: local ones and editable Outlook / Google ones. */
export const localCalendars = () => S().calendars.filter(c => c.type === 'local'
  || (c.type === 'outlook' && c.canEdit !== false && !c.msGone)
  || (c.type === 'google' && c.canEdit !== false && !c.gGone));
export const syncedLabel = c => (c?.type === 'outlook' ? 'Outlook' : c?.type === 'google' ? 'Google' : '');
export function defaultCalendarId() {
  const id = S().settings.defaultCalendar;
  return localCalendars().some(c => c.id === id) ? id : 'personal';
}
export const eventColor = inst => inst.ev.color || calendar(inst.ev.calendarId)?.color || 'var(--accent)';

let instCache = { rev: -1, map: new Map() };
export function eventInstances(from, to) {
  if (instCache.rev !== store.rev) instCache = { rev: store.rev, map: new Map() };
  const k = from.getTime() + '|' + to.getTime();
  if (instCache.map.has(k)) return instCache.map.get(k);
  const s = S();
  const visible = new Set(s.calendars.filter(c => c.visible !== false).map(c => c.id));
  const out = [];
  for (const ev of s.events) if (visible.has(ev.calendarId)) out.push(...expand(ev, from, to));
  for (const c of s.calendars) {
    if (c.type !== 'ics' || !visible.has(c.id)) continue;
    for (const ev of s.feeds[c.id]?.events || []) {
      ev.calendarId = c.id; ev.readonly = true;
      out.push(...expand(ev, from, to));
    }
  }
  out.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
  instCache.map.set(k, out);
  return out;
}
export function dayInstances(ds) { const d = pdate(ds); return eventInstances(d, addDays(d, 1)); }

export function saveEvent(ev) {
  const isNew = !ev.id;
  const e = { calendarId: defaultCalendarId(), title: 'New event', allDay: false, ...ev, updatedAt: Date.now() };
  if (isNew) e.id = uid();
  store.update(s => {
    const i = s.events.findIndex(x => x.id === e.id);
    if (i >= 0) s.events[i] = { ...s.events[i], ...e }; else s.events.push(e);
  }, { source: 'event' });
  return e.id;
}
export function deleteEvent(id) { store.update(s => { s.events = s.events.filter(e => e.id !== id); }); }
/** Delete a whole repeating Outlook series (not each occurrence one by one). */
export function deleteOutlookSeries(masterId) {
  store.update(s => {
    const gone = s.events.filter(e => e.ms?.master === masterId);
    for (const e of gone) delete s.ms.index.events[e.ms.id];
    s.events = s.events.filter(e => e.ms?.master !== masterId);
    (s.ms.ops ||= []).push({ kind: 'series', msId: masterId, title: gone[0]?.title || 'Repeating event' });
  });
}
/** Delete a whole repeating Google Calendar series. */
export function deleteGoogleSeries(cal, masterId) {
  store.update(s => {
    const gone = s.events.filter(e => e.g?.cal === cal && e.g?.master === masterId);
    for (const e of gone) delete s.g.index[`${e.g.cal}|${e.g.id}`];
    s.events = s.events.filter(e => !gone.includes(e));
    (s.g.ops ||= []).push({ cal, id: masterId, title: gone[0]?.title || 'Repeating event' });
  });
}
export function skipOccurrence(id, ds) { store.update(s => { const e = s.events.find(x => x.id === id); if (e) (e.exdates ||= []).push(ds); }); }

/* ========================================================= scheduling */
export function freeSlots(ds, { minLen = 15 } = {}) {
  const st = S().settings;
  const base = pdate(ds);
  let start = combine(ds, `${String(st.dayStart).padStart(2, '0')}:00`).getTime();
  const end = combine(ds, `${String(st.dayEnd).padStart(2, '0')}:00`).getTime();
  if (ds === today()) { const now = Date.now(); const q = Math.ceil(now / 9e5) * 9e5; start = Math.max(start, q); }
  const busy = eventInstances(base, addDays(base, 1)).filter(i => !i.allDay && !i.ev.transparent)
    .map(i => [i.start.getTime(), i.end.getTime()]).sort((a, b) => a[0] - b[0]);
  const slots = [];
  let cur = start;
  for (const [a, b] of busy) {
    if (b <= cur) continue;
    if (a > cur) slots.push([cur, Math.min(a, end)]);
    cur = Math.max(cur, b);
    if (cur >= end) break;
  }
  if (cur < end) slots.push([cur, end]);
  return slots.filter(([a, b]) => b - a >= minLen * 60000);
}
export const freeMinutes = ds => Math.round(freeSlots(ds).reduce((m, [a, b]) => m + (b - a), 0) / 60000);

/** Planning-fallacy correction learnt from your own tracked vs estimated time. */
export function estimateFactor() {
  const samples = S().tasks.filter(t => isDone(t) && t.estimate > 0 && t.tracked > 120).map(t => t.tracked / 60 / t.estimate);
  if (samples.length < 3) return { factor: 1, samples: samples.length };
  samples.sort((a, b) => a - b);
  const med = samples[Math.floor(samples.length / 2)];
  return { factor: Math.min(3, Math.max(0.5, Math.round(med * 10) / 10)), samples: samples.length };
}

export function remainingMinutes(t) {
  const est = t.estimate || 30;
  return Math.max(15, est - Math.round(tracked(t) / 60));
}

/** Greedy time-blocking: highest-value tasks go into the earliest free slots. */
export function autoSchedule(tasks, ds, { factor = estimateFactor().factor, buffer = 5 } = {}) {
  const slots = freeSlots(ds).map(([a, b]) => ({ a, b }));
  const plan = [], unplaced = [];
  for (const t of tasks.slice().sort((x, y) => smartScore(y) - smartScore(x))) {
    const dur = round15(remainingMinutes(t) * factor) * 60000;
    const slot = slots.find(sl => sl.b - sl.a >= dur);
    if (!slot) { unplaced.push(t); continue; }
    plan.push({ task: t, start: new Date(slot.a), end: new Date(slot.a + dur) });
    slot.a += dur + buffer * 60000;
  }
  return { plan, unplaced };
}

export function blockTask(id, { date = today(), start = null } = {}) {
  const t = task(id);
  if (!t) return null;
  const dur = round15(remainingMinutes(t) * estimateFactor().factor) * 60000;
  let st = start;
  if (!st) {
    let ds = date;
    for (let i = 0; i < 7 && !st; i++, ds = addDaysStr(ds, 1)) {
      const slot = freeSlots(ds).find(([a, b]) => b - a >= dur);
      if (slot) st = new Date(slot[0]);
    }
  }
  if (!st) return null;
  const evId = saveEvent({ calendarId: 'blocks', title: t.title, start: st.toISOString(), end: new Date(st.getTime() + dur).toISOString(), taskId: id, color: listColor(t).startsWith('#') ? listColor(t) : undefined });
  return { id: evId, start: st, end: new Date(st.getTime() + dur) };
}

/* ============================================================== habits */
export function toggleHabit(id, ds = today()) {
  store.update(s => {
    const hb = s.habits.find(x => x.id === id);
    if (!hb) return;
    if (hb.log[ds]) delete hb.log[ds]; else hb.log[ds] = 1;
  }, { source: 'habit' });
}
export const habitDoneToday = hb => !!hb.log[today()];
export function habitStreak(hb) {
  const target = hb.target || 7;
  if (target >= 7) {
    let n = 0, d = new Date();
    if (!hb.log[dstr(d)]) d = addDays(d, -1);
    while (hb.log[dstr(d)]) { n++; d = addDays(d, -1); }
    return { n, unit: 'day' };
  }
  // weekly target: count consecutive weeks meeting the target
  let n = 0, wk = addDays(new Date(), -((new Date().getDay() + 6) % 7));
  const weekCount = w => { let c = 0; for (let i = 0; i < 7; i++) if (hb.log[dstr(addDays(w, i))]) c++; return c; };
  if (weekCount(wk) >= target) n++;
  wk = addDays(wk, -7);
  while (weekCount(wk) >= target) { n++; wk = addDays(wk, -7); }
  return { n, unit: 'week' };
}
export function habitRate(hb, days = 30) {
  let c = 0;
  for (let i = 0; i < days; i++) if (hb.log[dstr(addDays(new Date(), -i))]) c++;
  const target = hb.target || 7;
  return Math.min(100, Math.round((c / (days * target / 7)) * 100));
}

/* =============================================================== stats */
export function completedOn(ds) { return S().tasks.filter(t => t.completedAt && dstr(new Date(t.completedAt)) === ds).length; }
export function focusMinutesOn(ds) {
  return Math.round(S().sessions.filter(x => x.type !== 'break' && dstr(new Date(x.start)) === ds).reduce((a, x) => a + x.minutes, 0));
}
export function completionStreak() {
  let n = 0, d = new Date();
  if (!completedOn(dstr(d))) d = addDays(d, -1);
  while (completedOn(dstr(d)) > 0) { n++; d = addDays(d, -1); }
  return n;
}
export function lastDays(n) { return Array.from({ length: n }, (_, i) => dstr(addDays(new Date(), i - n + 1))); }

export function bestFocusHour() {
  const byHour = new Array(24).fill(0);
  for (const x of S().sessions) if (x.type !== 'break') byHour[new Date(x.start).getHours()] += x.minutes;
  const max = Math.max(...byHour);
  return max > 0 ? byHour.indexOf(max) : null;
}

export function todayPlan() {
  const td = today();
  const my = tasksFor('myday');
  const open = my.filter(t => !isDone(t));
  const doneToday = S().tasks.filter(t => t.completedAt && dstr(new Date(t.completedAt)) === td);
  const planned = open.reduce((m, t) => m + remainingMinutes(t), 0);
  return { open, doneToday, planned, free: freeMinutes(td) };
}

export function suggestions() {
  const td = today();
  return S().tasks.filter(t => !isDone(t) && t.myDay !== td && !inMyDay(t))
    .filter(t => (t.due && daysUntilDue(t) <= 3) || t.important || t.priority >= 3 || t.status === 'doing' || (t.start && t.start <= td))
    .sort((a, b) => smartScore(b) - smartScore(a)).slice(0, 12);
}

export const nextWeekStr = () => dstr(nextMonday());

/* ======================================================= habits & notes */
export function saveHabit(hb) {
  store.update(s => {
    if (hb.id) Object.assign(s.habits.find(x => x.id === hb.id) || {}, hb);
    else s.habits.push({ id: uid(), log: {}, target: 7, createdAt: Date.now(), ...hb });
  });
}
/* ================================================================ diary */
/** Diary entries for a day, all-day ones first, then by time. */
export function diaryOn(ds) {
  return (S().diary || []).filter(e => e.date === ds).sort((a, b) => (a.time ? 1 : 0) - (b.time ? 1 : 0) || (a.time || '').localeCompare(b.time || '') || a.createdAt - b.createdAt);
}
export function saveDiary(e) {
  const id = e.id || uid();
  store.update(s => {
    const ex = s.diary.find(x => x.id === id);
    const now = Date.now();
    if (ex) Object.assign(ex, e, { updatedAt: now });
    else s.diary.push({ id, date: today(), time: null, end: null, title: '', notes: '', tags: [], mood: null, taskId: null, createdAt: now, updatedAt: now, ...e, id });
  }, { source: 'diary' });
  return id;
}
export function deleteDiary(id) { store.update(s => { s.diary = s.diary.filter(e => e.id !== id); }, { source: 'diary' }); }
/** A diary entry as a calendar-style span: timed if it has a time, all day otherwise. */
export function diarySpan(e) {
  if (!e.time) return { allDay: true, start: pdate(e.date), end: addDays(pdate(e.date), 1) };
  const start = combine(e.date, e.time);
  let end = e.end ? combine(e.date, e.end) : new Date(start.getTime() + 30 * 60e3);
  if (end <= start) end = new Date(start.getTime() + 30 * 60e3);
  return { allDay: false, start, end };
}

export function saveNote(n) {
  const id = n.id || uid();
  store.update(s => {
    const ex = s.notes.find(x => x.id === id);
    if (ex) Object.assign(ex, n, { updatedAt: Date.now() });
    else s.notes.push({ id, title: '', body: '', color: '', pinned: false, createdAt: Date.now(), updatedAt: Date.now(), ...n, id });
  }, { source: 'note' });
  return id;
}
