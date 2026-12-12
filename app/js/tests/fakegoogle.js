// An in-memory, synchronous stand-in for the Google Calendar REST API (v3),
// strict about request shapes like the real service.
import { dstr, pdate, addDays, addDaysStr } from '../util.js';

const CAL = 'https://www.googleapis.com/calendar/v3';
const EVENT_KEYS = ['summary', 'description', 'location', 'start', 'end', 'reminders', 'recurrence', 'transparency', 'colorId'];
let seq = 0;
const gid = () => 'ev' + (++seq).toString(32) + Math.random().toString(32).slice(2, 8);
const clone = o => JSON.parse(JSON.stringify(o));
const err = (status, message, reason = 'invalid') => ({ status, body: { error: { code: status, message, errors: [{ reason, message }] } } });
const ymd = s => s.replace(/-/g, '');

export class FakeGoogle {
  constructor(opts = {}) {
    this.opts = { pageSize: 2500, ...opts };
    this.calendars = [
      { id: 'me@example.com', summary: 'me@example.com', backgroundColor: '#9fc6e7', accessRole: 'owner', primary: true, defaultReminders: [{ method: 'popup', minutes: 10 }] },
      { id: 'en.australian#holiday@group.v.calendar.google.com', summary: 'Holidays in Australia', backgroundColor: '#16a765', accessRole: 'reader', defaultReminders: [] },
    ];
    this.events = [];     // instances and series masters, each with _cal
    this.deleted = new Set();
    this.calls = [];
    this.v = 0;
  }

  /* --------------------------------------------- remote-side edits (tests) */
  add(calId, { summary = 'Event', start, end, allDay = false, ...rest } = {}) {
    const e = {
      id: gid(), _cal: calId, status: 'confirmed', summary, description: rest.description || '', location: rest.location || '',
      start: allDay ? { date: start } : { dateTime: new Date(start).toISOString(), timeZone: 'Australia/Sydney' },
      end: allDay ? { date: end } : { dateTime: new Date(end).toISOString(), timeZone: 'Australia/Sydney' },
      reminders: rest.reminders || { useDefault: true }, organizer: { email: rest.organizer || 'me@example.com', displayName: rest.organizerName, self: !rest.organizer },
      eventType: rest.eventType || 'default', htmlLink: 'https://www.google.com/calendar/event?eid=x', hangoutLink: rest.meet || undefined,
    };
    if (rest.status) e.status = rest.status;
    this._touch(e);
    this.events.push(e);
    return e;
  }
  edit(id, patch) { const e = this.events.find(x => x.id === id); Object.assign(e, patch); this._touch(e); return e; }
  remove(id) { this.events = this.events.filter(x => x.id !== id && x.recurringEventId !== id); this.deleted.add(id); }
  removeCalendar(id) { this.calendars = this.calendars.filter(c => c.id !== id); this.events = this.events.filter(e => e._cal !== id); }
  eventsIn(calId) { return this.events.filter(e => e._cal === calId).map(e => this._out(e)); }
  _touch(e) { e.etag = `"${++this.v}"`; e.updated = new Date().toISOString(); }

  /* ------------------------------------------------------------- REST */
  handle(method, url, body) {
    method = String(method || 'GET').toUpperCase();
    this.calls.push(`${method} ${url.split('?')[0].replace(CAL, '')}`);
    if (!url.startsWith(CAL + '/')) return err(400, 'Not a Calendar URL');
    const [path, qs] = url.slice(CAL.length).split('?');
    const q = new URLSearchParams(qs || '');
    const seg = path.split('/').filter(Boolean).map(decodeURIComponent);
    body = body == null ? null : clone(body);

    if (method === 'GET' && path === '/users/me/calendarList') return { status: 200, body: { kind: 'calendar#calendarList', items: clone(this.calendars) } };
    if (method === 'POST' && path === '/calendars') { // a new secondary calendar
      if (!body?.summary) return err(400, 'Missing summary.', 'required');
      const c = { id: `fd${++seq}@group.calendar.google.com`, summary: body.summary, description: body.description || '', timeZone: body.timeZone || 'UTC', backgroundColor: '#ffad46', accessRole: 'owner', defaultReminders: [] };
      this.calendars.push(c);
      return { status: 200, body: { kind: 'calendar#calendar', id: c.id, summary: c.summary, timeZone: c.timeZone } };
    }
    if (seg[0] !== 'calendars' || seg[2] !== 'events') return err(404, 'Not found', 'notFound');
    const cal = this.calendars.find(c => c.id === seg[1]);
    if (!cal) return err(404, 'Calendar not found', 'notFound');
    const writable = cal.accessRole === 'owner' || cal.accessRole === 'writer';
    const id = seg[3];

    if (!id && method === 'GET') return this._list(cal, q);
    if (!id && method === 'POST') {
      if (!writable) return err(403, 'You need to have writer access to this calendar.', 'requiredAccessLevel');
      return this._create(cal, body);
    }
    if (id && this.deleted.has(id) && !this.events.some(e => e.id === id)) return err(410, 'Resource has been deleted', 'deleted');
    const e = this.events.find(x => x.id === id && x._cal === cal.id);
    if (!e) return err(404, 'Not Found', 'notFound');
    if (method === 'DELETE') {
      if (!writable) return err(403, 'Forbidden', 'forbidden');
      this.remove(e.id);
      return { status: 204, body: null };
    }
    if (method === 'PATCH') {
      if (!writable) return err(403, 'Forbidden', 'forbidden');
      const bad = this._check(body, e);
      if (bad) return bad;
      for (const k of Object.keys(body)) {
        if (k === 'start' || k === 'end') {
          const merged = { ...e[k], ...body[k] };
          for (const f of Object.keys(merged)) if (merged[f] == null) delete merged[f];
          if (!!merged.date === !!merged.dateTime) return err(400, `${k}: use either date or dateTime`, 'invalid');
          e[k] = merged.dateTime ? { dateTime: new Date(merged.dateTime).toISOString(), timeZone: merged.timeZone } : { date: merged.date };
        } else e[k] = body[k];
      }
      this._touch(e);
      return { status: 200, body: this._out(e) };
    }
    if (method === 'GET') return { status: 200, body: this._out(e) };
    return err(400, 'Unsupported');
  }

  _check(b, existing) {
    for (const k of Object.keys(b || {})) if (!EVENT_KEYS.includes(k)) return err(400, `Unknown field ${k}`);
    for (const k of ['start', 'end']) {
      const t = b[k];
      if (t === undefined) continue;
      if (!t || typeof t !== 'object') return err(400, `${k} must be an object`);
      if (t.dateTime != null && Number.isNaN(Date.parse(t.dateTime))) return err(400, `${k}.dateTime is not valid`);
      if (t.date != null && !/^\d{4}-\d{2}-\d{2}$/.test(t.date)) return err(400, `${k}.date is not valid`);
    }
    if (b.reminders && (typeof b.reminders.useDefault !== 'boolean' || (b.reminders.overrides || []).some(o => !['popup', 'email'].includes(o.method) || !(o.minutes >= 0)))) return err(400, 'Invalid reminders');
    if (b.recurrence !== undefined) {
      if (existing) return err(400, 'Changing recurrence of an instance is not supported in this fake');
      if (!Array.isArray(b.recurrence) || !b.recurrence.every(r => /^RRULE:FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)/.test(r))) return err(400, 'Invalid recurrence rule');
      if (b.start?.dateTime && !b.start.timeZone) return err(400, 'Missing time zone definition for start time.', 'timeRangeEmpty');
    }
    return null;
  }

  _create(cal, b) {
    const bad = this._check(b, null);
    if (bad) return bad;
    if (!b?.start || !b?.end) return err(400, 'Missing end time.', 'required');
    for (const k of ['start', 'end']) if (!!b[k].date === !!b[k].dateTime) return err(400, `${k}: use either date or dateTime`);
    const e = {
      id: gid(), _cal: cal.id, status: 'confirmed', summary: b.summary || '', description: b.description || '', location: b.location || '',
      start: b.start.dateTime ? { dateTime: new Date(b.start.dateTime).toISOString(), timeZone: b.start.timeZone } : { date: b.start.date },
      end: b.end.dateTime ? { dateTime: new Date(b.end.dateTime).toISOString(), timeZone: b.end.timeZone } : { date: b.end.date },
      reminders: b.reminders || { useDefault: true }, organizer: { email: cal.id, self: true }, eventType: 'default', htmlLink: 'https://www.google.com/calendar/event?eid=y',
    };
    if (b.transparency) e.transparency = b.transparency;
    this._touch(e);
    if (b.recurrence) { e.recurrence = b.recurrence; e._master = true; this.events.push(e); this._expand(e); return { status: 200, body: this._out(e) }; }
    this.events.push(e);
    return { status: 200, body: this._out(e) };
  }

  _expand(m) {
    const rule = Object.fromEntries(m.recurrence[0].slice(6).split(';').map(p => p.split('=')));
    const n = +(rule.INTERVAL || 1);
    const days = rule.BYDAY ? rule.BYDAY.split(',') : null;
    const WD = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
    const allDay = !!m.start.date;
    const s0 = allDay ? pdate(m.start.date) : new Date(m.start.dateTime);
    const dur = (allDay ? pdate(m.end.date) : new Date(m.end.dateTime)) - s0;
    for (let i = 0, k = 0; i < 120 && k < 30; i++) {
      const d = addDays(s0, i);
      const ok = rule.FREQ === 'DAILY' ? i % n === 0 : rule.FREQ === 'WEEKLY' ? (days ? days.includes(WD[d.getDay()]) : d.getDay() === s0.getDay()) : i === 0;
      if (!ok) continue;
      k++;
      const inst = { ...clone(m), _cal: m._cal, id: `${m.id}_${allDay ? ymd(dstr(d)) : d.toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z'}`, recurringEventId: m.id, originalStartTime: allDay ? { date: dstr(d) } : { dateTime: d.toISOString() } };
      delete inst.recurrence; delete inst._master;
      inst.start = allDay ? { date: dstr(d) } : { dateTime: d.toISOString(), timeZone: m.start.timeZone };
      inst.end = allDay ? { date: dstr(new Date(+d + dur)) } : { dateTime: new Date(+d + dur).toISOString(), timeZone: m.end.timeZone };
      this._touch(inst);
      this.events.push(inst);
    }
  }

  _list(cal, q) {
    if (q.get('singleEvents') !== 'true') return err(400, 'This fake only supports singleEvents=true');
    const min = new Date(q.get('timeMin')), max = new Date(q.get('timeMax'));
    if (Number.isNaN(+min) || Number.isNaN(+max)) return err(400, 'timeMin and timeMax are required');
    const items = this.events.filter(e => e._cal === cal.id && !e._master).filter(e => {
      const s = e.start.date ? pdate(e.start.date) : new Date(e.start.dateTime);
      const en = e.end.date ? pdate(e.end.date) : new Date(e.end.dateTime);
      return en > min && s < max;
    }).map(e => this._out(e));
    const size = this.opts.pageSize, start = +(q.get('pageToken') || 0);
    const page = items.slice(start, start + size);
    const body = { kind: 'calendar#events', items: page };
    if (start + size < items.length) body.nextPageToken = String(start + size);
    return { status: 200, body };
  }

  _out(e) { const o = clone(e); delete o._cal; delete o._master; return o; }
}

/** Make a gsync client that talks to this fake directly (no Apps Script). */
export const batchFor = fake => async reqs => reqs.map(r => fake.handle(r.method, r.url, r.body));
export { addDaysStr };
