// Natural-language quick add:  "Report to Sam fri 3pm !high #work @Work ~1h30m every week *"
import { dstr, addDays, startOfDay, relDay, fmtTimeStr, pad, fmtDur } from './util.js';

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
// ("sun" is left out on purpose: "buy sun cream" should not become Sunday)
const WD_RE = '(sunday|monday|tuesday|wednesday|thursday|friday|saturday|mon|tues|tue|wed|thurs|thur|thu|fri|sat)';
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MON_RE = '(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)';
const PRIO_WORD = { urgent: 4, high: 3, med: 2, medium: 2, low: 1, '1': 4, '2': 3, '3': 2, '4': 1 };
const PRIO_NAME = ['None', 'Low', 'Medium', 'High', 'Urgent'];
const wdIndex = w => WEEKDAYS.findIndex(d => d.startsWith(w.toLowerCase().slice(0, 3)));
const monIndex = m => MONTHS.indexOf(m.toLowerCase().slice(0, 3));
const B = '(?=\\s)';           // token must end at whitespace (we pad the input)
const S0 = '(?:^|\\s)';        // ...and start after whitespace

export function parseQuick(text, { lists = [], now = new Date() } = {}) {
  const dmy = !/^en-US/i.test(navigator.language || '');
  const r = { title: '', priority: null, important: false, tags: [], listId: null, due: null, dueTime: null, estimate: null, repeat: '', repeatInterval: 1, chips: [] };
  let s = ` ${text} `;
  const take = (re, fn) => { s = s.replace(re, (...m) => (fn(...m) === false ? m[0] : ' ')); };
  const base = startOfDay(now);
  const setDue = d => { if (!r.due) r.due = dstr(d); };

  take(new RegExp(`${S0}#([\\p{L}\\p{N}_-]+)`, 'gu'), (_, t) => { r.tags.push(t.toLowerCase()); });
  take(new RegExp(`${S0}@([\\p{L}\\p{N}_-]+)`, 'u'), (_, name) => {
    const n = name.toLowerCase();
    const l = lists.find(x => x.name.toLowerCase().replace(/\s+/g, '').startsWith(n));
    if (!l) return false;
    r.listId = l.id;
  });
  take(new RegExp(`${S0}(?:!(urgent|high|medium|med|low|[1-4])|p([1-4]))${B}`, 'i'), (_, w, p) => { r.priority = PRIO_WORD[(w || p).toLowerCase()]; });
  take(new RegExp(`${S0}(?:\\*|!!)${B}`), () => { r.important = true; });
  take(new RegExp(`${S0}~\\s?(\\d+(?:\\.\\d+)?)\\s?(h|hr|hrs|hours?|m|min|mins|minutes?)?(?:\\s?(\\d+)\\s?(?:m|min|mins))?${B}`, 'i'), (_, n, u, extra) => {
    let mins = parseFloat(n);
    if (/^h/i.test(u || '')) mins *= 60;
    else if (!u && mins <= 8) mins *= 60;
    if (extra) mins += +extra;
    r.estimate = Math.round(mins);
  });

  // repeat ("every ..." anywhere; bare "daily/weekly…" only at the end, see below)
  const REP = { day: 'daily', daily: 'daily', weekday: 'weekdays', weekdays: 'weekdays', week: 'weekly', weekly: 'weekly', month: 'monthly', monthly: 'monthly', year: 'yearly', yearly: 'yearly', annually: 'yearly' };
  take(new RegExp(`${S0}(?:every\\s+(\\d+)\\s+(days?|weeks?|months?|years?)|every\\s+(day|weekday|week|month|year)|every\\s+${WD_RE})${B}`, 'i'), (_, n, unit, every, wd) => {
    if (n) { r.repeat = { d: 'daily', w: 'weekly', m: 'monthly', y: 'yearly' }[unit[0].toLowerCase()]; r.repeatInterval = +n; return; }
    if (wd) { r.repeat = 'weekly'; const idx = wdIndex(wd); setDue(addDays(base, ((idx - base.getDay() + 7) % 7) || 7)); return; }
    r.repeat = REP[(every || '').toLowerCase()] || '';
  });

  // time
  const setTime = (hh, mm) => { if (hh > 23 || mm > 59) return false; r.dueTime = `${pad(hh)}:${pad(mm)}`; };
  take(new RegExp(`${S0}(tonight)${B}`, 'i'), () => { setDue(base); setTime(20, 0); });
  take(new RegExp(`${S0}(?:at\\s+)?(noon|midday)${B}`, 'i'), () => setTime(12, 0));
  take(new RegExp(`${S0}(eod|end of day)${B}`, 'i'), () => { setDue(base); setTime(17, 0); });
  if (!r.dueTime) take(new RegExp(`${S0}(?:at\\s+|@\\s?)?(\\d{1,2})(?:[:.](\\d{2}))?\\s?(am|pm)${B}`, 'i'), (_, hh, mm, ap) => {
    let H = +hh % 12; if (ap.toLowerCase() === 'pm') H += 12; return setTime(H, +(mm || 0));
  });
  if (!r.dueTime) take(new RegExp(`${S0}(?:at\\s+)?([01]?\\d|2[0-3]):([0-5]\\d)${B}`, 'i'), (_, hh, mm) => setTime(+hh, +mm));
  if (!r.dueTime) take(new RegExp(`${S0}at\\s+(\\d{1,2})${B}`, 'i'), (_, hh) => { let H = +hh; if (H < 8) H += 12; return setTime(H, 0); });

  // dates
  const pre = '(?:(?:due|on|by)\\s+)?';
  const tryDate = (re, fn) => { if (!r.due) take(re, fn); };
  tryDate(new RegExp(`${S0}${pre}(day after tomorrow)${B}`, 'i'), () => setDue(addDays(base, 2)));
  tryDate(new RegExp(`${S0}${pre}(today)${B}`, 'i'), () => setDue(base));
  tryDate(new RegExp(`${S0}${pre}(tomorrow|tmrw|tmr)${B}`, 'i'), () => setDue(addDays(base, 1)));
  tryDate(new RegExp(`${S0}${pre}(next week)${B}`, 'i'), () => setDue(addDays(base, ((8 - base.getDay()) % 7) || 7)));
  tryDate(new RegExp(`${S0}${pre}(next month)${B}`, 'i'), () => setDue(new Date(base.getFullYear(), base.getMonth() + 1, 1)));
  tryDate(new RegExp(`${S0}${pre}(?:this\\s+)?(weekend)${B}`, 'i'), () => setDue(addDays(base, (6 - base.getDay() + 7) % 7)));
  tryDate(new RegExp(`${S0}in\\s+(a|an|\\d+)\\s+(days?|weeks?|months?)${B}`, 'i'), (_, n, u) => {
    const k = /^an?$/i.test(n) ? 1 : +n;
    if (/^d/i.test(u)) setDue(addDays(base, k));
    else if (/^w/i.test(u)) setDue(addDays(base, 7 * k));
    else setDue(new Date(base.getFullYear(), base.getMonth() + k, base.getDate()));
  });
  tryDate(new RegExp(`${S0}${pre}(this\\s+|next\\s+)?${WD_RE}${B}`, 'i'), (_, mod, wd) => {
    const idx = wdIndex(wd);
    let n = (idx - base.getDay() + 7) % 7;
    if (n === 0 && !/this/i.test(mod || '')) n = 7;
    if (/next/i.test(mod || '') && n < 7 && base.getDay() !== 0 && idx > base.getDay()) n += 7;
    setDue(addDays(base, n));
  });
  const fixYear = (y, m, d) => { let dt = new Date(y ?? base.getFullYear(), m, d); if (y == null && dt < base) dt = new Date(base.getFullYear() + 1, m, d); return dt; };
  tryDate(new RegExp(`${S0}${pre}(\\d{4})-(\\d{1,2})-(\\d{1,2})${B}`), (_, y, m, d) => setDue(new Date(+y, +m - 1, +d)));
  tryDate(new RegExp(`${S0}${pre}(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MON_RE}(?:,?\\s+(\\d{4}))?${B}`, 'i'), (_, d, m, y) => setDue(fixYear(y ? +y : null, monIndex(m), +d)));
  tryDate(new RegExp(`${S0}${pre}${MON_RE}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?${B}`, 'i'), (_, m, d, y) => setDue(fixYear(y ? +y : null, monIndex(m), +d)));
  tryDate(new RegExp(`${S0}${pre}(\\d{1,2})[/.](\\d{1,2})(?:[/.](\\d{2,4}))?${B}`), (_, a, b, y) => {
    const [d, m] = dmy ? [+a, +b] : [+b, +a];
    if (m < 1 || m > 12 || d < 1 || d > 31) return false;
    setDue(fixYear(y ? (y.length === 2 ? 2000 + +y : +y) : null, m - 1, d));
  });

  // "Water plants daily" repeats, but "Send weekly report" does not: a bare
  // adverb only counts as the last word left (or after "repeat"/"repeats").
  if (!r.repeat) take(/\s(?:repeats?\s+)?(daily|weekly|monthly|yearly|annually|weekdays)\s*$/i, (_, w) => { r.repeat = REP[w.toLowerCase()]; });
  if (!r.repeat) take(new RegExp(`${S0}repeats?\\s+(daily|weekly|monthly|yearly|annually|weekdays)${B}`, 'i'), (_, w) => { r.repeat = REP[w.toLowerCase()]; });

  if (r.dueTime && !r.due) {
    const [H, M] = r.dueTime.split(':').map(Number);
    const t = new Date(now); t.setHours(H, M, 0, 0);
    r.due = dstr(t < now ? addDays(base, 1) : base);
  }
  if (r.repeat && !r.due) r.due = dstr(base);

  r.title = s.replace(/\s+/g, ' ').trim();
  if (!r.title) r.title = text.trim();

  if (r.due) r.chips.push({ k: 'date', icon: 'calendar', label: relDay(r.due) + (r.dueTime ? ' · ' + fmtTimeStr(r.dueTime) : '') });
  if (r.repeat) r.chips.push({ k: 'repeat', icon: 'repeat', label: (r.repeatInterval > 1 ? `Every ${r.repeatInterval} ` : '') + r.repeat });
  if (r.priority != null) r.chips.push({ k: 'prio', icon: 'flag', label: PRIO_NAME[r.priority], prio: r.priority });
  if (r.important) r.chips.push({ k: 'star', icon: 'star', label: 'Important' });
  if (r.listId) r.chips.push({ k: 'list', icon: 'folder', label: lists.find(l => l.id === r.listId)?.name });
  if (r.estimate) r.chips.push({ k: 'est', icon: 'clock', label: fmtDur(r.estimate * 60) });
  for (const t of r.tags) r.chips.push({ k: 'tag', icon: 'tag', label: '#' + t });
  return r;
}
