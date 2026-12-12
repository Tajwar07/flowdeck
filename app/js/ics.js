// iCalendar (.ics) support: parse feeds from Outlook / Google / iCloud,
// expand recurring events, and export Flowdeck events back to .ics.
import { dstr, pdate, addDays, startOfDay, startOfWeek, diffDays, daysInMonth, pad } from './util.js';

const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

/* ------------------------------------------------------------- parsing */
function unfold(text) { return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n[ \t]/g, ''); }

function parseLine(line) {
  let i = 0, q = false;
  for (; i < line.length; i++) { const c = line[i]; if (c === '"') q = !q; else if (c === ':' && !q) break; }
  const head = line.slice(0, i), value = line.slice(i + 1);
  const parts = head.split(';');
  const name = parts.shift().toUpperCase();
  const params = {};
  for (const p of parts) { const eq = p.indexOf('='); if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, ''); }
  return { name, params, value };
}

const unescapeText = v => (v || '').replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');

function parseTree(text) {
  const root = { type: 'ROOT', props: [], children: [] };
  const stack = [];
  let cur = root;
  for (const raw of unfold(text).split('\n')) {
    if (!raw.trim()) continue;
    const p = parseLine(raw);
    if (p.name === 'BEGIN') { const c = { type: p.value.trim().toUpperCase(), props: [], children: [] }; cur.children.push(c); stack.push(cur); cur = c; }
    else if (p.name === 'END') cur = stack.pop() || root;
    else cur.props.push(p);
  }
  return root;
}
const prop = (c, n) => c.props.find(p => p.name === n);
const propsOf = (c, n) => c.props.filter(p => p.name === n);

/* ---------------------------------------------------------- time zones */
const WINDOWS_TZ = {
  'AUS Eastern Standard Time': 'Australia/Sydney', 'E. Australia Standard Time': 'Australia/Brisbane', 'Cen. Australia Standard Time': 'Australia/Adelaide',
  'AUS Central Standard Time': 'Australia/Darwin', 'W. Australia Standard Time': 'Australia/Perth', 'Tasmania Standard Time': 'Australia/Hobart',
  'New Zealand Standard Time': 'Pacific/Auckland', 'UTC': 'UTC', 'Coordinated Universal Time': 'UTC', 'GMT Standard Time': 'Europe/London',
  'Greenwich Standard Time': 'Atlantic/Reykjavik', 'W. Europe Standard Time': 'Europe/Berlin', 'Romance Standard Time': 'Europe/Paris',
  'Central Europe Standard Time': 'Europe/Budapest', 'Central European Standard Time': 'Europe/Warsaw', 'E. Europe Standard Time': 'Europe/Chisinau',
  'FLE Standard Time': 'Europe/Kiev', 'GTB Standard Time': 'Europe/Bucharest', 'Russian Standard Time': 'Europe/Moscow', 'Turkey Standard Time': 'Europe/Istanbul',
  'Israel Standard Time': 'Asia/Jerusalem', 'Egypt Standard Time': 'Africa/Cairo', 'South Africa Standard Time': 'Africa/Johannesburg',
  'Arabian Standard Time': 'Asia/Dubai', 'Arab Standard Time': 'Asia/Riyadh', 'Pakistan Standard Time': 'Asia/Karachi', 'India Standard Time': 'Asia/Kolkata',
  'Sri Lanka Standard Time': 'Asia/Colombo', 'Nepal Standard Time': 'Asia/Kathmandu', 'Bangladesh Standard Time': 'Asia/Dhaka', 'Myanmar Standard Time': 'Asia/Yangon',
  'SE Asia Standard Time': 'Asia/Bangkok', 'China Standard Time': 'Asia/Shanghai', 'Singapore Standard Time': 'Asia/Singapore', 'Taipei Standard Time': 'Asia/Taipei',
  'Tokyo Standard Time': 'Asia/Tokyo', 'Korea Standard Time': 'Asia/Seoul', 'West Pacific Standard Time': 'Pacific/Port_Moresby', 'Fiji Standard Time': 'Pacific/Fiji',
  'Eastern Standard Time': 'America/New_York', 'Central Standard Time': 'America/Chicago', 'Mountain Standard Time': 'America/Denver',
  'US Mountain Standard Time': 'America/Phoenix', 'Pacific Standard Time': 'America/Los_Angeles', 'Alaskan Standard Time': 'America/Anchorage',
  'Hawaiian Standard Time': 'Pacific/Honolulu', 'Atlantic Standard Time': 'America/Halifax', 'Canada Central Standard Time': 'America/Regina',
  'E. South America Standard Time': 'America/Sao_Paulo',
};

function toIana(tzid) {
  if (!tzid) return null;
  if (WINDOWS_TZ[tzid]) return WINDOWS_TZ[tzid];
  const m = /([A-Za-z_]+\/[A-Za-z_+-]+(?:\/[A-Za-z_]+)?)$/.exec(tzid);
  return m ? m[1] : (tzid === 'UTC' || tzid === 'GMT' ? 'UTC' : null);
}

const dtfCache = {};
function ianaOffset(tz, utcMs) {
  const dtf = dtfCache[tz] ||= new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
  const parts = dtf.formatToParts(new Date(utcMs));
  const g = t => +parts.find(p => p.type === t).value;
  return Math.round((Date.UTC(g('year'), g('month') - 1, g('day'), g('hour') % 24, g('minute'), g('second')) - utcMs) / 60000);
}

const parseOffset = v => { const m = /([+-])(\d{2})(\d{2})/.exec(v || ''); return m ? (m[1] === '-' ? -1 : 1) * (+m[2] * 60 + +m[3]) : 0; };

function parseZone(c) {
  const rules = [];
  for (const sub of c.children) {
    if (sub.type !== 'STANDARD' && sub.type !== 'DAYLIGHT') continue;
    const m = /^(\d{4})(\d{2})(\d{2})T?(\d{2})?(\d{2})?/.exec(prop(sub, 'DTSTART')?.value || '19700101T000000');
    const rr = prop(sub, 'RRULE')?.value;
    rules.push({
      type: sub.type, to: parseOffset(prop(sub, 'TZOFFSETTO')?.value), from: parseOffset(prop(sub, 'TZOFFSETFROM')?.value),
      year: +m[1], month: +m[2] - 1, day: +m[3], hour: +(m[4] || 0), minute: +(m[5] || 0),
      rrule: rr ? Object.fromEntries(rr.split(';').map(kv => kv.split('=').map(x => x.toUpperCase()))) : null,
    });
  }
  return rules;
}

function nthWeekdayUTC(y, m, wd, n) {
  if (n > 0) { const first = new Date(Date.UTC(y, m, 1)).getUTCDay(); return 1 + ((wd - first + 7) % 7) + (n - 1) * 7; }
  const last = new Date(Date.UTC(y, m + 1, 0));
  return last.getUTCDate() - ((last.getUTCDay() - wd + 7) % 7) + (n + 1) * 7;
}

function ruleTransition(r, y) {
  const month = r.rrule.BYMONTH ? +r.rrule.BYMONTH - 1 : r.month;
  const bd = r.rrule.BYDAY && /^([+-]?\d)?(SU|MO|TU|WE|TH|FR|SA)$/.exec(r.rrule.BYDAY);
  let day = r.day;
  if (bd) day = nthWeekdayUTC(y, month, DAYS.indexOf(bd[2]), bd[1] ? +bd[1] : 1);
  else if (r.rrule.BYMONTHDAY) day = +r.rrule.BYMONTHDAY;
  return Date.UTC(y, month, day, r.hour, r.minute);
}

function zoneOffsetAt(rules, wallMs) {
  if (!rules?.length) return null;
  const y = new Date(wallMs).getUTCFullYear();
  let best = null;
  for (const r of rules) {
    const cands = r.rrule ? [y - 1, y].filter(yy => yy >= r.year).map(yy => ruleTransition(r, yy)) : [Date.UTC(r.year, r.month, r.day, r.hour, r.minute)];
    for (const t of cands) if (t <= wallMs && (!best || t > best.t)) best = { t, off: r.to };
  }
  if (best) return best.off;
  const std = rules.find(r => r.type === 'STANDARD') || rules[0];
  return std.to;
}

const IANA_TO_WIN = Object.fromEntries(Object.entries(WINDOWS_TZ).reverse().map(([w, i]) => [i, w]));

/** This computer's time zone as Outlook knows it (Windows name, else IANA, else UTC). */
export function localZoneName() {
  let iana = 'UTC';
  try { iana = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { /* old browser */ }
  return IANA_TO_WIN[iana] || iana;
}

/** Outlook / Graph {dateTime, timeZone} → Date. Unknown zones fall back to local time. */
export function zonedToDate(dateTime, timeZone = 'UTC') {
  if (!dateTime) return null;
  if (/(Z|[+-]\d{2}:\d{2})$/.test(dateTime)) return new Date(dateTime);
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(dateTime);
  if (!m) return new Date(dateTime);
  const wall = [+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)];
  if (!timeZone || /^(UTC|GMT|Etc\/UTC|Etc\/GMT|Coordinated Universal Time|tzone:\/\/Microsoft\/Utc)$/i.test(timeZone)) return new Date(Date.UTC(...wall));
  const utc = wallToUtc(wall, timeZone, {});
  return utc != null ? new Date(utc) : new Date(...wall);
}

function wallToUtc(wall, tzid, zones) {
  const wallMs = Date.UTC(...wall);
  const z = zones[tzid];
  if (z?.length) return wallMs - zoneOffsetAt(z, wallMs) * 60000;
  const iana = toIana(tzid);
  if (iana) {
    try {
      const guess = wallMs - ianaOffset(iana, wallMs) * 60000;
      return wallMs - ianaOffset(iana, guess) * 60000;
    } catch { /* unknown zone */ }
  }
  return null;
}

function parseDT(p, zones = {}, calTz) {
  const v = (p.value || '').trim();
  if (p.params?.VALUE === 'DATE' || /^\d{8}$/.test(v)) return { allDay: true, date: new Date(+v.slice(0, 4), +v.slice(4, 6) - 1, +v.slice(6, 8)) };
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/.exec(v);
  if (!m) return { allDay: false, date: new Date(v) };
  const wall = [+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)];
  if (m[7]) return { allDay: false, date: new Date(Date.UTC(...wall)) };
  const tzid = p.params?.TZID || calTz;
  if (tzid) { const utc = wallToUtc(wall, tzid, zones); if (utc != null) return { allDay: false, date: new Date(utc) }; }
  return { allDay: false, date: new Date(...wall) }; // floating time = local
}

function parseDuration(v) {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(v || '');
  if (!m) return 0;
  const s = (+(m[2] || 0)) * 604800 + (+(m[3] || 0)) * 86400 + (+(m[4] || 0)) * 3600 + (+(m[5] || 0)) * 60 + (+(m[6] || 0));
  return m[1] === '-' ? -s : s;
}

function parseRRule(v, zones, calTz) {
  const o = Object.fromEntries(v.split(';').map(kv => { const i = kv.indexOf('='); return [kv.slice(0, i).toUpperCase(), kv.slice(i + 1)]; }));
  const r = { freq: (o.FREQ || 'DAILY').toUpperCase(), interval: +(o.INTERVAL || 1) };
  if (o.COUNT) r.count = +o.COUNT;
  if (o.UNTIL) r.until = dstr(parseDT({ value: o.UNTIL, params: {} }, zones, calTz).date);
  if (o.BYDAY) r.byday = o.BYDAY.toUpperCase().split(',');
  if (o.BYMONTHDAY) r.bymonthday = o.BYMONTHDAY.split(',').map(Number);
  if (o.BYMONTH) r.bymonth = o.BYMONTH.split(',').map(Number);
  return r;
}

function hashId(str) {
  let h1 = 5381, h2 = 52711;
  for (let i = 0; i < str.length; i++) { const c = str.charCodeAt(i); h1 = (h1 * 33) ^ c; h2 = (h2 * 33) ^ c; }
  return 'x' + (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36);
}

function toEvent(c, zones, calTz) {
  const ds = prop(c, 'DTSTART');
  if (!ds) return null;
  if ((prop(c, 'STATUS')?.value || '').toUpperCase() === 'CANCELLED') return null;
  const start = parseDT(ds, zones, calTz);
  if (isNaN(start.date)) return null;
  const de = prop(c, 'DTEND'), du = prop(c, 'DURATION');
  let end;
  if (de) end = parseDT(de, zones, calTz);
  else if (du) end = { date: new Date(start.date.getTime() + parseDuration(du.value) * 1000) };
  else end = { date: start.allDay ? addDays(start.date, 1) : start.date };

  const uidv = prop(c, 'UID')?.value || hashId(ds.value + (prop(c, 'SUMMARY')?.value || ''));
  const rid = prop(c, 'RECURRENCE-ID');
  const ev = {
    id: hashId(uidv + (rid?.value || '')),
    uid: uidv,
    title: unescapeText(prop(c, 'SUMMARY')?.value) || '(No title)',
    location: unescapeText(prop(c, 'LOCATION')?.value),
    notes: unescapeText(prop(c, 'DESCRIPTION')?.value).slice(0, 4000),
    allDay: start.allDay,
  };
  if (start.allDay) {
    let last = addDays(end.date, -1);
    if (last < start.date) last = start.date;
    ev.start = dstr(start.date); ev.end = dstr(last);
  } else {
    ev.start = start.date.toISOString();
    ev.end = (end.date > start.date ? end.date : new Date(start.date.getTime() + 30 * 60000)).toISOString();
  }
  const rr = prop(c, 'RRULE');
  if (rr) ev.rrule = parseRRule(rr.value, zones, calTz);
  const ex = propsOf(c, 'EXDATE');
  if (ex.length) ev.exdates = ex.flatMap(p => p.value.split(',').map(v => dstr(parseDT({ ...p, value: v }, zones, calTz).date)));
  if (rid) ev.recurrenceId = dstr(parseDT(rid, zones, calTz).date);
  if ((prop(c, 'TRANSP')?.value || '').toUpperCase() === 'TRANSPARENT') ev.transparent = true;
  const alarm = c.children.find(x => x.type === 'VALARM');
  const trig = alarm && prop(alarm, 'TRIGGER')?.value;
  if (trig && /^-?P/.test(trig)) ev.reminder = Math.max(0, Math.round(-parseDuration(trig) / 60));
  return ev;
}

/** Parse an .ics text into Flowdeck event objects. */
export function icsToEvents(text) {
  const root = parseTree(text);
  const cals = root.children.filter(c => c.type === 'VCALENDAR');
  const events = [], overrides = [];
  for (const cal of cals.length ? cals : [root]) {
    const calTz = prop(cal, 'X-WR-TIMEZONE')?.value;
    const zones = {};
    for (const c of cal.children) if (c.type === 'VTIMEZONE') zones[prop(c, 'TZID')?.value] = parseZone(c);
    for (const c of cal.children) {
      if (c.type !== 'VEVENT') continue;
      const ev = toEvent(c, zones, calTz);
      if (ev) (ev.recurrenceId ? overrides : events).push(ev);
    }
  }
  const byUid = new Map(events.map(e => [e.uid, e]));
  for (const o of overrides) {
    const master = byUid.get(o.uid);
    if (master) (master.exdates ||= []).push(o.recurrenceId);
    delete o.recurrenceId;
    events.push(o);
  }
  return events;
}

/* ---------------------------------------------------------- recurrence */
function parseByday(list) {
  return (list || []).map(x => { const m = /^([+-]?\d+)?([A-Z]{2})$/.exec(x); return m ? { n: m[1] ? +m[1] : 0, wd: DAYS.indexOf(m[2]) } : null; }).filter(Boolean);
}

function nthMatch(d, b) {
  if (!b.n) return true;
  if (b.n > 0) return Math.ceil(d.getDate() / 7) === b.n;
  return Math.ceil((daysInMonth(d) - d.getDate() + 1) / 7) === -b.n;
}

/**
 * Expand an event (local or from a feed) into instances overlapping [from, to).
 * Instances: { key, ev, start: Date, end: Date, allDay }
 */
export function expand(ev, from, to) {
  const allDay = !!ev.allDay;
  const s = allDay ? pdate(ev.start) : new Date(ev.start);
  if (isNaN(s)) return [];
  const spanDays = allDay ? Math.max(1, diffDays(s, pdate(ev.end || ev.start)) + 1) : 0;
  const durMs = allDay ? 0 : Math.max(new Date(ev.end || ev.start) - s, 5 * 60000);
  const mk = st => {
    const en = allDay ? addDays(st, spanDays) : new Date(st.getTime() + durMs);
    return { key: ev.id + '@' + st.getTime(), ev, start: st, end: en, allDay };
  };

  if (!ev.rrule) {
    const i = mk(s);
    return i.start < to && i.end > from ? [i] : [];
  }

  const r = ev.rrule;
  const interval = Math.max(1, r.interval || 1);
  const ex = new Set(ev.exdates || []);
  const sDay = startOfDay(s);
  const hh = s.getHours(), mm = s.getMinutes();
  const byday = r.byday ? parseByday(r.byday) : null;
  const weekBase = startOfWeek(sDay, 1);
  const untilEx = r.until ? addDays(pdate(r.until), 1) : null;
  const limit = untilEx && untilEx < to ? untilEx : to;
  const lookback = allDay ? spanDays + 1 : Math.ceil(durMs / 864e5) + 1;

  const matches = d => {
    switch (r.freq) {
      case 'DAILY':
        if (diffDays(sDay, d) % interval) return false;
        return !byday || byday.some(b => b.wd === d.getDay());
      case 'WEEKLY': {
        const wk = Math.round(diffDays(weekBase, startOfWeek(d, 1)) / 7);
        if (wk % interval) return false;
        return byday ? byday.some(b => b.wd === d.getDay()) : d.getDay() === s.getDay();
      }
      case 'MONTHLY': {
        const md = (d.getFullYear() - s.getFullYear()) * 12 + d.getMonth() - s.getMonth();
        if (md % interval) return false;
        if (byday) return byday.some(b => b.wd === d.getDay() && nthMatch(d, b));
        if (r.bymonthday) return r.bymonthday.some(n => (n > 0 ? d.getDate() === n : d.getDate() === daysInMonth(d) + n + 1));
        return d.getDate() === s.getDate();
      }
      case 'YEARLY': {
        const yd = d.getFullYear() - s.getFullYear();
        if (yd % interval) return false;
        const months = r.bymonth || [s.getMonth() + 1];
        if (!months.includes(d.getMonth() + 1)) return false;
        if (byday) return byday.some(b => b.wd === d.getDay() && nthMatch(d, b));
        if (r.bymonthday) return r.bymonthday.includes(d.getDate());
        return d.getDate() === s.getDate();
      }
      default: return false;
    }
  };

  // Without COUNT we can jump straight to the visible window.
  let d = new Date(sDay);
  if (!r.count) { const jump = addDays(startOfDay(from), -lookback); if (jump > d) d = jump; }
  const out = [];
  let count = 0;
  for (let i = 0; d < limit && i < 40000; i++, d = addDays(d, 1)) {
    if (!matches(d)) continue;
    count++;
    if (r.count && count > r.count) break;
    if (ex.has(dstr(d))) continue;
    const st = new Date(d.getFullYear(), d.getMonth(), d.getDate(), hh, mm);
    const inst = mk(st);
    if (inst.end > from && inst.start < to) out.push(inst);
  }
  return out;
}

/* -------------------------------------------------------------- export */
const escText = v => String(v || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const utcStamp = d => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
const localStamp = d => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${pad(d.getHours())}${pad(d.getMinutes())}00`;
const dateVal = s => s.replace(/-/g, '');
function fold(line) {
  if (line.length <= 74) return line;
  const out = [];
  for (let i = 0; i < line.length; i += 72) out.push((i ? ' ' : '') + line.slice(i, i + 72));
  return out.join('\r\n');
}
function rruleString(r) {
  const parts = [`FREQ=${r.freq}`];
  if (r.interval > 1) parts.push(`INTERVAL=${r.interval}`);
  if (r.count) parts.push(`COUNT=${r.count}`);
  if (r.until) parts.push(`UNTIL=${dateVal(r.until)}`);
  if (r.byday?.length) parts.push(`BYDAY=${r.byday.join(',')}`);
  if (r.bymonthday?.length) parts.push(`BYMONTHDAY=${r.bymonthday.join(',')}`);
  if (r.bymonth?.length) parts.push(`BYMONTH=${r.bymonth.join(',')}`);
  return parts.join(';');
}

export function eventsToICS(events, tasks = []) {
  const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Flowdeck//Local//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:Flowdeck'];
  const stamp = utcStamp(new Date());
  for (const ev of events) {
    L.push('BEGIN:VEVENT', `UID:${ev.uid || ev.id}@flowdeck.local`, `DTSTAMP:${stamp}`);
    if (ev.allDay) {
      L.push(`DTSTART;VALUE=DATE:${dateVal(ev.start)}`, `DTEND;VALUE=DATE:${dateVal(dstr(addDays(pdate(ev.end || ev.start), 1)))}`);
    } else if (ev.rrule) { // floating local time keeps recurring events stable across DST
      L.push(`DTSTART:${localStamp(new Date(ev.start))}`, `DTEND:${localStamp(new Date(ev.end))}`);
    } else {
      L.push(`DTSTART:${utcStamp(new Date(ev.start))}`, `DTEND:${utcStamp(new Date(ev.end))}`);
    }
    L.push(`SUMMARY:${escText(ev.title)}`);
    if (ev.location) L.push(`LOCATION:${escText(ev.location)}`);
    if (ev.notes) L.push(`DESCRIPTION:${escText(ev.notes)}`);
    if (ev.rrule) L.push(`RRULE:${rruleString(ev.rrule)}`);
    if (ev.exdates?.length) {
      if (ev.allDay) L.push(`EXDATE;VALUE=DATE:${ev.exdates.map(dateVal).join(',')}`);
      else { const s = new Date(ev.start); L.push(`EXDATE:${ev.exdates.map(x => { const d = pdate(x); d.setHours(s.getHours(), s.getMinutes()); return localStamp(d); }).join(',')}`); }
    }
    if (ev.transparent) L.push('TRANSP:TRANSPARENT');
    if (ev.reminder != null && ev.reminder !== '') L.push('BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Reminder', `TRIGGER:-PT${+ev.reminder}M`, 'END:VALARM');
    L.push('END:VEVENT');
  }
  for (const t of tasks) {
    if (!t.due) continue;
    L.push('BEGIN:VEVENT', `UID:task-${t.id}@flowdeck.local`, `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${dateVal(t.due)}`, `DTEND;VALUE=DATE:${dateVal(dstr(addDays(pdate(t.due), 1)))}`,
      `SUMMARY:${escText('Due: ' + t.title)}`, 'TRANSP:TRANSPARENT');
    if (t.notes) L.push(`DESCRIPTION:${escText(t.notes)}`);
    L.push('END:VEVENT');
  }
  L.push('END:VCALENDAR');
  return L.map(fold).join('\r\n') + '\r\n';
}
