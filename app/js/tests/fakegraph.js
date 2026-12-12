// An in-memory stand-in for Microsoft Graph (calendars + To Do), strict about
// shapes like the real service, so the sync engine can be tested offline.
import { zonedToDate } from '../ics.js';
import { dstr, pdate, addDays } from '../util.js';

const GRAPH = 'https://graph.microsoft.com/v1.0';
const utcStr = d => d.toISOString().slice(0, 19) + '.0000000';
let seq = 0;
const nid = p => `${p}-${++seq}-${Math.random().toString(36).slice(2, 7)}`;
const DOW = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const clone = o => JSON.parse(JSON.stringify(o));

export class FakeGraphError extends Error {
  constructor(status, code, message) { super(message || code); this.status = status; this.code = code; }
}
const bad = (msg, code = 'BadRequest') => { throw new FakeGraphError(400, code, msg); };
const notFound = () => { throw new FakeGraphError(404, 'ErrorItemNotFound', 'The specified object was not found in the store.'); };

const EVENT_KEYS = ['subject', 'body', 'start', 'end', 'isAllDay', 'location', 'isReminderOn', 'reminderMinutesBeforeStart', 'recurrence'];
const TASK_KEYS = ['title', 'body', 'importance', 'status', 'dueDateTime', 'startDateTime', 'reminderDateTime', 'isReminderOn', 'recurrence', 'categories'];

function checkKeys(body, allowed) { for (const k of Object.keys(body || {})) if (!allowed.includes(k)) bad(`Invalid property '${k}'.`); }
function checkZone(z, what) {
  if (z === null) return;
  if (!z || typeof z.dateTime !== 'string' || typeof z.timeZone !== 'string') bad(`${what} must be a dateTimeTimeZone.`);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(z.dateTime)) bad(`${what}.dateTime is not valid.`);
}
function checkRecurrence(r, startDate) {
  if (r === null) return;
  const p = r?.pattern, g = r?.range;
  if (!p || !g) bad('recurrence needs pattern and range');
  const need = { daily: ['interval'], weekly: ['interval', 'daysOfWeek', 'firstDayOfWeek'], absoluteMonthly: ['interval', 'dayOfMonth'], absoluteYearly: ['interval', 'dayOfMonth', 'month'] }[p.type];
  if (!need) bad(`Unsupported pattern type ${p.type}`);
  for (const k of need) if (p[k] == null || (Array.isArray(p[k]) && !p[k].length)) bad(`pattern.${k} is required for ${p.type}`);
  if (p.daysOfWeek && p.daysOfWeek.some(d => !DOW.includes(d))) bad('daysOfWeek has an invalid value');
  if (!['endDate', 'noEnd', 'numbered'].includes(g.type) || !g.startDate) bad('range is not valid');
  if (g.type === 'endDate' && !g.endDate) bad('range.endDate required');
  if (startDate && g.startDate !== startDate) bad(`range.startDate (${g.startDate}) must equal the start date (${startDate})`);
}

export class FakeGraph {
  constructor(opts = {}) {
    this.opts = { expand: true, spawnOnComplete: true, pageSize: 1000, calComplete: true, allDayAsInstant: false, ...opts };
    this.calendars = [
      { id: 'cal-main', name: 'Calendar', hexColor: '#4c8dff', isDefaultCalendar: true, canEdit: true },
      { id: 'cal-hol', name: 'Holidays', hexColor: '', isDefaultCalendar: false, canEdit: false },
    ];
    this.lists = [
      { id: 'list-tasks', displayName: 'Tasks', wellknownListName: 'defaultList' },
      { id: 'list-flag', displayName: 'Flagged email', wellknownListName: 'flaggedEmails' },
    ];
    this.events = [];
    this.tasks = [];
    this.removed = [];
    this.v = 0;
    this.calls = [];
    this.pages = new Map();
    this.expiredTokens = new Set();
  }

  /* ---------------------------------------------------- remote-side edits */
  addEvent(calId, { subject = 'Event', start, end, allDay = false, ...rest } = {}) {
    const e = {
      id: nid('ev'), _cal: calId, subject, body: { contentType: 'text', content: rest.notes || '' },
      start: allDay ? { dateTime: `${start}T00:00:00.0000000`, timeZone: 'UTC' } : { dateTime: utcStr(new Date(start)), timeZone: 'UTC' },
      end: allDay ? { dateTime: `${end}T00:00:00.0000000`, timeZone: 'UTC' } : { dateTime: utcStr(new Date(end)), timeZone: 'UTC' },
      isAllDay: allDay, location: { displayName: rest.location || '' }, isReminderOn: rest.reminder != null, reminderMinutesBeforeStart: rest.reminder ?? 15,
      type: 'singleInstance', seriesMasterId: null, isOrganizer: rest.isOrganizer ?? true, isCancelled: !!rest.isCancelled, showAs: rest.showAs || 'busy',
      organizer: { emailAddress: { name: rest.organizer || 'Me', address: 'me@example.com' } },
      onlineMeeting: rest.joinUrl ? { joinUrl: rest.joinUrl } : null, webLink: 'https://outlook.office.com/calendar/item/x',
    };
    this._touch(e);
    this.events.push(e);
    return e;
  }
  editEvent(id, patch) { const e = this.events.find(x => x.id === id); Object.assign(e, patch); this._touch(e); return e; }
  removeEvent(id) { this.events = this.events.filter(x => x.id !== id && x.seriesMasterId !== id); }
  addTask(listId, p = {}) {
    const t = {
      id: nid('task'), _list: listId, title: p.title || 'Task', body: { content: p.notes || '', contentType: 'text' },
      importance: p.importance || 'normal', status: p.status || 'notStarted', isReminderOn: false,
      categories: [], createdDateTime: new Date().toISOString(), checklistItems: (p.steps || []).map(s => ({ id: nid('ci'), displayName: s[0], isChecked: !!s[1], createdDateTime: new Date().toISOString() })),
    };
    if (p.due) t.dueDateTime = { dateTime: utcStr(pdate(p.due)), timeZone: 'UTC' };
    if (p.recurrence) t.recurrence = p.recurrence;
    if (p.status === 'completed') t.completedDateTime = { dateTime: utcStr(new Date(p.completedAt || Date.now())), timeZone: 'UTC' };
    if (p.lastModified) t._fixedMod = p.lastModified;
    this._touch(t);
    this.tasks.push(t);
    return t;
  }
  editTask(id, patch) { const t = this.tasks.find(x => x.id === id); Object.assign(t, patch); this._touch(t); return t; }
  removeTask(id) { const t = this.tasks.find(x => x.id === id); this.tasks = this.tasks.filter(x => x !== t); this.removed.push({ id, _list: t._list, _v: ++this.v }); }
  _touch(o) { o._v = ++this.v; o.lastModifiedDateTime = o._fixedMod || new Date().toISOString(); if ('subject' in o) o.changeKey = 'ck' + o._v; }

  /* --------------------------------------------------------------- client */
  async get(p, h) { return this.req('GET', p, null, h); }
  async post(p, b, h) { return this.req('POST', p, b, h); }
  async patch(p, b, h) { return this.req('PATCH', p, b, h); }
  async del(p) { return this.req('DELETE', p, null); }
  async all(p, h, max = 400) {
    const items = []; let url = p, deltaLink = null;
    for (let page = 0; url && page < max; page++) {
      const j = await this.get(url, h);
      items.push(...(j?.value || []));
      url = j?.['@odata.nextLink'] || null;
      deltaLink = j?.['@odata.deltaLink'] || deltaLink;
    }
    return { items, deltaLink, complete: !url };
  }

  async req(method, pathOrUrl, body) {
    let path = pathOrUrl.startsWith(GRAPH) ? pathOrUrl.slice(GRAPH.length) : pathOrUrl;
    this.calls.push(`${method} ${path.split('?')[0]}`);
    if (this.failNext) { const f = this.failNext; this.failNext = null; throw f; }
    const [p, qs] = path.split('?');
    const q = new URLSearchParams(qs || '');
    const seg = p.split('/').filter(Boolean).map(decodeURIComponent);
    body = body == null ? null : clone(body);

    if (seg[0] === '__page') return this._page(seg[1]);
    if (method === 'GET' && p === '/me/calendars') return { value: clone(this.calendars) };
    if (method === 'GET' && p === '/me/todo/lists') return { value: clone(this.lists) };
    if (method === 'POST' && p === '/me/todo/lists') {
      if (!body?.displayName) bad('displayName required');
      const l = { id: nid('list'), displayName: body.displayName, wellknownListName: 'none' };
      this.lists.push(l); return clone(l);
    }
    // calendars
    if (seg[1] === 'calendars' && seg[3] === 'calendarView' && method === 'GET') return this._calendarView(seg[2], q);
    if (seg[1] === 'calendars' && seg[3] === 'events' && method === 'POST') return this._createEvent(seg[2], body);
    if (seg[1] === 'events' && seg[2]) {
      const e = this.events.find(x => x.id === seg[2]);
      if (!e) notFound();
      if (method === 'DELETE') { this.removeEvent(e.id); return null; }
      if (method === 'PATCH') { checkKeys(body, EVENT_KEYS); this._applyEvent(e, body); this._touch(e); return this._outEvent(e); }
    }
    // To Do
    if (seg[1] === 'todo' && seg[2] === 'lists' && seg[4] === 'tasks') {
      const listId = seg[3];
      if (!this.lists.some(l => l.id === listId)) notFound();
      if (seg[5] === 'delta') return this._delta(listId, q);
      if (!seg[5] && method === 'POST') return this._createTask(listId, body);
      const t = this.tasks.find(x => x.id === seg[5] && x._list === listId);
      if (!t) notFound();
      if (seg[6] === 'checklistItems') {
        if (!seg[7] && method === 'GET') return { value: clone(t.checklistItems) };
        if (!seg[7] && method === 'POST') {
          checkKeys(body, ['displayName', 'isChecked']);
          if (!body.displayName) bad('displayName required');
          const c = { id: nid('ci'), displayName: body.displayName, isChecked: !!body.isChecked, createdDateTime: new Date().toISOString() };
          t.checklistItems.push(c); this._touch(t); return clone(c);
        }
        const c = t.checklistItems.find(x => x.id === seg[7]);
        if (!c) notFound();
        if (method === 'PATCH') { checkKeys(body, ['displayName', 'isChecked']); Object.assign(c, body); this._touch(t); return clone(c); }
        if (method === 'DELETE') { t.checklistItems = t.checklistItems.filter(x => x !== c); this._touch(t); return null; }
      }
      if (method === 'PATCH') { checkKeys(body, TASK_KEYS); this._applyTask(t, body); this._touch(t); return this._outTask(t, false); }
      if (method === 'DELETE') { this.removeTask(t.id); return null; }
    }
    throw new FakeGraphError(400, 'UnknownRoute', `Fake Graph has no route for ${method} ${p}`);
  }

  _paged(items, extra = {}) {
    const size = this.opts.pageSize;
    if (items.length <= size) return { value: items, ...extra };
    const key = nid('pg');
    const chunks = [];
    for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
    this.pages.set(key, { chunks, i: 1, extra });
    return { value: chunks[0], '@odata.nextLink': `${GRAPH}/__page/${key}` };
  }
  _page(key) {
    const pg = this.pages.get(key);
    const value = pg.chunks[pg.i++];
    if (pg.i < pg.chunks.length) return { value, '@odata.nextLink': `${GRAPH}/__page/${key}` };
    if (!this.opts.calComplete && !pg.extra['@odata.deltaLink']) return { value, '@odata.nextLink': `${GRAPH}/__page/${key}` }; // never ends
    return { value, ...pg.extra };
  }

  /* -------------------------------------------------------------- events */
  _calendarView(calId, q) {
    if (!this.calendars.some(c => c.id === calId)) notFound();
    const from = new Date(q.get('startDateTime')), to = new Date(q.get('endDateTime'));
    if (Number.isNaN(+from) || Number.isNaN(+to)) bad('startDateTime and endDateTime are required');
    const inst = this.events.filter(e => e._cal === calId && e.type !== 'seriesMaster').filter(e => {
      const s = e.isAllDay ? pdate(e.start.dateTime.slice(0, 10)) : zonedToDate(e.start.dateTime, e.start.timeZone);
      const en = e.isAllDay ? pdate(e.end.dateTime.slice(0, 10)) : zonedToDate(e.end.dateTime, e.end.timeZone);
      return en > from && s < to;
    });
    return this._paged(inst.map(e => this._outEvent(e)));
  }
  _outEvent(e) {
    const o = clone(e);
    delete o._cal; delete o._v;
    if (o.isAllDay && this.opts.allDayAsInstant) { // some servers send all-day times converted to UTC
      for (const k of ['start', 'end']) o[k] = { dateTime: utcStr(pdate(o[k].dateTime.slice(0, 10))), timeZone: 'UTC' };
    }
    return o;
  }
  _normTime(z, allDay, what) {
    checkZone(z, what);
    if (this.opts.rejectZone && z.timeZone !== 'UTC') bad('TimeZoneNotSupportedException: A valid TimeZone value must be specified.', 'TimeZoneNotSupportedException');
    if (allDay) {
      if (!/T00:00:00/.test(z.dateTime)) bad(`${what}: all-day events must start and end at midnight.`);
      return { dateTime: `${z.dateTime.slice(0, 10)}T00:00:00.0000000`, timeZone: 'UTC' };
    }
    return { dateTime: utcStr(zonedToDate(z.dateTime, z.timeZone)), timeZone: 'UTC' };
  }
  _applyEvent(e, b) {
    if ('subject' in b) e.subject = b.subject;
    if ('body' in b) e.body = { contentType: 'text', content: b.body?.content || '' };
    if ('location' in b) e.location = { displayName: b.location?.displayName || '' };
    if ('isReminderOn' in b) e.isReminderOn = b.isReminderOn;
    if ('reminderMinutesBeforeStart' in b) e.reminderMinutesBeforeStart = b.reminderMinutesBeforeStart;
    if ('isAllDay' in b) e.isAllDay = b.isAllDay;
    if ('start' in b || 'end' in b) {
      if (!b.start || !b.end) bad('start and end must be sent together in this fake');
      if (b.start.timeZone !== b.end.timeZone && e.isAllDay) bad('all-day start and end must use the same time zone');
      e.start = this._normTime(b.start, e.isAllDay, 'start');
      e.end = this._normTime(b.end, e.isAllDay, 'end');
    }
  }
  _createEvent(calId, b) {
    const cal = this.calendars.find(c => c.id === calId);
    if (!cal) notFound();
    if (!cal.canEdit) throw new FakeGraphError(403, 'ErrorAccessDenied', 'Access is denied.');
    checkKeys(b, EVENT_KEYS);
    if (!b.start || !b.end) bad('start and end are required');
    const e = { id: nid('ev'), _cal: calId, type: 'singleInstance', seriesMasterId: null, isOrganizer: true, isCancelled: false, showAs: 'busy', webLink: 'https://outlook.office.com/calendar/item/y', subject: '', body: { contentType: 'text', content: '' }, location: { displayName: '' }, isAllDay: false, isReminderOn: true, reminderMinutesBeforeStart: 15 };
    e.isAllDay = !!b.isAllDay;
    this._applyEvent(e, b);
    if (b.recurrence) {
      const startDate = e.isAllDay ? e.start.dateTime.slice(0, 10) : dstr(zonedToDate(b.start.dateTime, b.start.timeZone));
      checkRecurrence(b.recurrence, startDate);
      e.type = 'seriesMaster'; e.recurrence = b.recurrence;
      this._touch(e); this.events.push(e);
      this._expandSeries(e);
      return this._outEvent(e);
    }
    this._touch(e); this.events.push(e);
    return this._outEvent(e);
  }
  _expandSeries(m) {
    const p = m.recurrence.pattern, n = p.interval || 1;
    const s0 = m.isAllDay ? pdate(m.start.dateTime.slice(0, 10)) : zonedToDate(m.start.dateTime, 'UTC');
    const dur = (m.isAllDay ? pdate(m.end.dateTime.slice(0, 10)) : zonedToDate(m.end.dateTime, 'UTC')) - s0;
    for (let i = 0, k = 0; i < 120 && k < 30; i++) {
      const d = addDays(s0, i);
      const ok = p.type === 'daily' ? i % n === 0 : p.type === 'weekly' ? p.daysOfWeek.includes(DOW[d.getDay()]) : i === 0;
      if (!ok) continue;
      k++;
      const occ = { ...clone(m), id: `${m.id}_occ${i}`, type: 'occurrence', seriesMasterId: m.id, recurrence: null, _cal: m._cal };
      occ.start = m.isAllDay ? { dateTime: `${dstr(d)}T00:00:00.0000000`, timeZone: 'UTC' } : { dateTime: utcStr(d), timeZone: 'UTC' };
      occ.end = m.isAllDay ? { dateTime: `${dstr(new Date(+d + dur))}T00:00:00.0000000`, timeZone: 'UTC' } : { dateTime: utcStr(new Date(+d + dur)), timeZone: 'UTC' };
      this._touch(occ);
      this.events.push(occ);
    }
  }

  /* ---------------------------------------------------------------- tasks */
  _outTask(t, expand) {
    const o = clone(t);
    delete o._list; delete o._v; delete o._fixedMod;
    if (!expand) delete o.checklistItems;
    return o;
  }
  _toUtcDay(z, what) { checkZone(z, what); return z ? { dateTime: utcStr(zonedToDate(z.dateTime, z.timeZone)), timeZone: 'UTC' } : null; }
  _applyTask(t, b) {
    if ('title' in b) t.title = b.title;
    if ('body' in b) t.body = { content: b.body?.content || '', contentType: 'text' };
    if ('importance' in b) { if (!['low', 'normal', 'high'].includes(b.importance)) bad('importance invalid'); t.importance = b.importance; }
    if ('dueDateTime' in b) { if (b.dueDateTime) t.dueDateTime = this._toUtcDay(b.dueDateTime, 'dueDateTime'); else delete t.dueDateTime; }
    if ('startDateTime' in b) { if (b.startDateTime) t.startDateTime = this._toUtcDay(b.startDateTime, 'startDateTime'); else delete t.startDateTime; }
    if ('isReminderOn' in b) t.isReminderOn = !!b.isReminderOn;
    if ('reminderDateTime' in b) { checkZone(b.reminderDateTime, 'reminderDateTime'); t.reminderDateTime = { dateTime: utcStr(zonedToDate(b.reminderDateTime.dateTime, b.reminderDateTime.timeZone)), timeZone: 'UTC' }; }
    if ('recurrence' in b) {
      if (b.recurrence) {
        if (!t.dueDateTime) bad('A recurring task needs a due date.', 'invalidRequest');
        checkRecurrence(b.recurrence, null);
        t.recurrence = b.recurrence;
      } else delete t.recurrence;
    }
    if ('status' in b) {
      if (!['notStarted', 'inProgress', 'completed', 'waitingOnOthers', 'deferred'].includes(b.status)) bad('status invalid');
      const was = t.status;
      t.status = b.status;
      if (b.status === 'completed' && was !== 'completed') {
        t.completedDateTime = { dateTime: utcStr(new Date()), timeZone: 'UTC' };
        if (t.recurrence && this.opts.spawnOnComplete) this._spawnNext(t);
      }
      if (b.status !== 'completed') delete t.completedDateTime;
    }
  }
  _spawnNext(t) {
    const due = dstr(zonedToDate(t.dueDateTime.dateTime, 'UTC'));
    const p = t.recurrence.pattern, n = p.interval || 1, d = pdate(due);
    if (p.type === 'daily') d.setDate(d.getDate() + n);
    else if (p.type === 'weekly') d.setDate(d.getDate() + 7 * n);
    else if (p.type === 'absoluteMonthly') d.setMonth(d.getMonth() + n);
    else d.setFullYear(d.getFullYear() + n);
    const next = { ...clone(t), id: nid('task'), status: 'notStarted', createdDateTime: new Date().toISOString(), checklistItems: t.checklistItems.map(c => ({ ...c, id: nid('ci'), isChecked: false })), _list: t._list };
    delete next.completedDateTime;
    next.dueDateTime = { dateTime: utcStr(d), timeZone: 'UTC' };
    delete t.recurrence;
    this._touch(next);
    this.tasks.push(next);
  }
  _createTask(listId, b) {
    if (listId === 'list-flag') bad('Tasks cannot be created in the flagged email list.');
    checkKeys(b, TASK_KEYS);
    if (!b.title) bad('title is required');
    for (const k of Object.keys(b)) if (b[k] === null) bad(`'${k}' cannot be null when creating.`);
    const t = { id: nid('task'), _list: listId, title: '', body: { content: '', contentType: 'text' }, importance: 'normal', status: 'notStarted', isReminderOn: false, categories: [], createdDateTime: new Date().toISOString(), checklistItems: [] };
    const { recurrence, status, ...rest } = b;
    this._applyTask(t, rest);
    if (recurrence) this._applyTask(t, { recurrence });
    if (status) this._applyTask(t, { status });
    this._touch(t);
    this.tasks.push(t);
    return this._outTask(t, false);
  }
  _delta(listId, q) {
    const token = q.get('$deltatoken');
    const expand = this.opts.expand && /checklistItems/.test(q.get('$expand') || '');
    if (token && this.expiredTokens.has(token)) throw new FakeGraphError(410, 'syncStateNotFound', 'The sync state is no longer valid.');
    const since = token ? +token : 0;
    const changed = this.tasks.filter(t => t._list === listId && t._v > since).map(t => this._outTask(t, expand));
    const removed = token ? this.removed.filter(r => r._list === listId && r._v > since).map(r => ({ '@removed': { reason: 'deleted' }, id: r.id })) : [];
    const exp = q.get('$expand') ? `&$expand=${encodeURIComponent(q.get('$expand'))}` : '';
    return this._paged([...changed, ...removed], { '@odata.deltaLink': `${GRAPH}/me/todo/lists/${encodeURIComponent(listId)}/tasks/delta?$deltatoken=${this.v}${exp}` });
  }
}
