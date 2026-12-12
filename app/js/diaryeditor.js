// Diary entries: a record of what you actually did, planned or not.
// Without a time an entry is "all day"; with one it shows at that time on the calendar.
import { store } from './store.js';
import * as M from './model.js';
import { esc, today, pad, relDayLower, fmtTimeStr } from './util.js';

/** "today", "tomorrow", "yesterday" or "on Fri 19 Dec". */
export const onDay = ds => { const r = relDayLower(ds); return /^(today|tomorrow|yesterday)$/.test(r) ? r : 'on ' + r; };
import { icon } from './icons.js';
import { modal, toast, confirmDialog } from './ui.js';

export const MOODS = [
  { v: 1, emoji: '😣', name: 'Rough' }, { v: 2, emoji: '😕', name: 'Meh' }, { v: 3, emoji: '🙂', name: 'Okay' },
  { v: 4, emoji: '😊', name: 'Good' }, { v: 5, emoji: '🤩', name: 'Great' },
];

const to24 = (h, m, ap) => {
  h = +h; m = +(m || 0);
  if (ap) { ap = ap.toLowerCase(); if (ap === 'pm' && h < 12) h += 12; if (ap === 'am' && h === 12) h = 0; }
  return h < 24 && m < 60 ? `${pad(h)}:${pad(m)}` : null;
};

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const SHORT_WD = { sun: 0, mon: 1, tue: 2, tues: 2, wed: 3, thu: 4, thur: 4, thurs: 4, fri: 5, sat: 6 };
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const NUM = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5 };
const MON = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?';

/**
 * Read a one-line diary entry: "Gym 6-7pm", "Coffee with Sam 3:30pm yesterday #social".
 * Dates look back, not forward: "monday" is the most recent Monday.
 * Returns { title, date, time, end, tags }. Without a time it's an all-day entry.
 */
export function parseDiaryText(text, now = new Date()) {
  let s = ` ${text} `;
  const take = (re, fn) => { s = s.replace(re, (...m) => (fn(...m) === false ? m[0] : ' ')); };
  const base = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const ago = n => { const d = new Date(base); d.setDate(d.getDate() - n); return d; };
  const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const past = (m, d, y) => { let dt = new Date(y ?? base.getFullYear(), m, d); if (y == null && dt > base) dt = new Date(base.getFullYear() - 1, m, d); return dt; };
  let date = null, time = null, end = null;
  const tags = [];
  const setD = d => { if (date || isNaN(d)) return false; date = ymd(d); };

  take(/\s#([\p{L}\p{N}_-]+)/gu, (_, t) => { tags.push(t.toLowerCase()); });
  // "6-7pm", "9:30-11", "from 2 to 4pm": a range needs am/pm, minutes or "from"
  take(/\s(from\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:-|–|to|until|till)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?=\s)/i, (_, from, h1, m1, a1, h2, m2, a2) => {
    if (!from && !a1 && !a2 && !m1 && !m2) return false;
    // "6-7pm" is 6pm to 7pm, but "10-12pm" and "11-1pm" start in the morning
    let ap1 = a1;
    if (!ap1 && a2) ap1 = +h1 % 12 <= +h2 % 12 ? a2 : (a2.toLowerCase() === 'pm' ? 'am' : 'pm');
    const t1 = to24(h1, m1, ap1), t2 = to24(h2, m2, a2);
    if (!t1 || !t2) return false;
    time = t1; end = t2;
  });
  if (!time) take(/\s(?:at\s+|@\s?)?(\d{1,2})(?::(\d{2}))?\s?(am|pm)(?=\s)/i, (_, h, m, ap) => { time = to24(h, m, ap); if (!time) return false; });
  if (!time) take(/\s(?:at\s+)?([01]?\d|2[0-3]):([0-5]\d)(?=\s)/, (_, h, m) => { time = to24(h, m); });

  take(/\s(?:on\s+)?(?:the\s+)?day before yesterday(?=\s)/i, () => setD(ago(2)));
  take(/\s(?:on\s+)?yesterday(?=\s)/i, () => setD(ago(1)));
  take(/\s(?:on\s+)?today(?=\s)/i, () => setD(base));
  take(/\s(\d{1,2}|an?|one|two|three|four|five)\s+days?\s+ago(?=\s)/i, (_, n) => setD(ago(NUM[n.toLowerCase()] ?? +n)));
  take(/\s(?:a|one)\s+week\s+ago(?=\s)/i, () => setD(ago(7)));
  take(new RegExp(`\\s(last\\s+|on\\s+)?(${WEEKDAYS.join('|')})(?=\\s)`, 'i'), (_, mod, wd) => {
    const idx = WEEKDAYS.indexOf(wd.toLowerCase());
    let n = (base.getDay() - idx + 7) % 7;
    if (n === 0 && /last/i.test(mod || '')) n = 7;
    return setD(ago(n));
  });
  take(/\s(last|on)\s+(sun|mon|tues?|wed|thu(?:rs?)?|fri|sat)(?=\s)/i, (_, mod, wd) => {
    let n = (base.getDay() - SHORT_WD[wd.toLowerCase()] + 7) % 7;
    if (n === 0 && /last/i.test(mod)) n = 7;
    return setD(ago(n));
  });
  take(/\s(?:on\s+)?(\d{4})-(\d{1,2})-(\d{1,2})(?=\s)/, (_, y, m, d) => setD(new Date(+y, +m - 1, +d)));
  take(new RegExp(`\\s(?:on\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MON}(?:\\s+(\\d{4}))?(?=\\s)`, 'i'), (_, d, m, y) => setD(past(MONTHS.indexOf(m.toLowerCase()), +d, y ? +y : null)));
  take(new RegExp(`\\s(?:on\\s+)?${MON}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?(?=\\s)`, 'i'), (_, m, d, y) => setD(past(MONTHS.indexOf(m.toLowerCase()), +d, y ? +y : null)));
  const title = s.replace(/\s+/g, ' ').trim();
  return { title: title || text.trim(), date: date || ymd(base), time, end, tags };
}

export function openDiaryEditor({ id = null, date = null, time = null, end = null, title = '', taskId = null } = {}) {
  const ex = id ? (store.state.diary || []).find(e => e.id === id) : null;
  const d = ex ? { ...ex, tags: [...(ex.tags || [])] } : { date: date || today(), time, end, title, notes: '', tags: [], mood: null, taskId };
  const m = modal({
    title: ex ? 'Diary entry' : 'New diary entry', className: 'de-modal', width: 'min(560px, 100%)',
    body: `<div class="de">
      <input class="input de-title" name="title" autofocus autocomplete="off" placeholder="What did you do?" value="${esc(d.title)}">
      <div class="de-when">
        <label class="field"><span>${icon('calendar', 12)}Day</span><input type="date" name="date" value="${d.date}"></label>
        <label class="field"><span>${icon('clock', 12)}From</span><input type="time" name="time" value="${d.time || ''}"></label>
        <label class="field"><span>${icon('clock', 12)}To</span><input type="time" name="end" value="${d.end || ''}"></label>
        <button type="button" class="chip de-allday ${d.time ? '' : 'on'}" data-de="allday" data-tip="No set time: shows in the all-day row">All day</button>
      </div>
      <label class="lbl">How did it go?</label>
      <div class="de-moods">${MOODS.map(x => `<button type="button" class="de-mood ${d.mood === x.v ? 'on' : ''}" data-de="mood" data-v="${x.v}" data-tip="${x.name}">${x.emoji}</button>`).join('')}</div>
      <label class="lbl">Notes</label>
      <textarea class="input" name="notes" rows="4" placeholder="Details, what you learned, how long it took…">${esc(d.notes || '')}</textarea>
      <label class="lbl">Tags</label>
      <div class="tag-box de-tags"></div>
      <p class="muted small de-cal"></p>
    </div>`,
    footer: `${ex ? `<button class="btn btn-ghost danger" data-de="delete">${icon('trash', 15)}Delete</button>` : ''}<span class="grow"></span>
      <button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary" data-de="save">${icon('check', 15)}${ex ? 'Save' : 'Add to diary'}</button>`,
  });
  const el = m.el;
  const f = n => el.querySelector(`[name="${n}"]`);
  const sync = () => {
    el.querySelector('.de-allday').classList.toggle('on', !d.time);
    el.querySelectorAll('.de-mood').forEach(b => b.classList.toggle('on', +b.dataset.v === d.mood));
    el.querySelector('.de-tags').innerHTML = (d.tags || []).map(g => `<span class="tag-chip">#${esc(g)}<button type="button" data-de="tagdel" data-v="${esc(g)}">${icon('x', 11)}</button></span>`).join('') + '<input name="newtag" placeholder="Add tag + Enter">';
    el.querySelector('.de-cal').innerHTML = `${icon('calendar', 12)} Shows on the calendar ${esc(onDay(d.date))}${d.time ? `, ${esc(fmtTimeStr(d.time))}${d.end ? '–' + esc(fmtTimeStr(d.end)) : ''}` : ', all day'}.`;
  };
  el.addEventListener('change', e => {
    const n = e.target.name, v = e.target.value;
    if (n === 'date') d.date = v || today();
    else if (n === 'time') { d.time = v || null; if (!v) { d.end = null; f('end').value = ''; } }
    else if (n === 'end') { d.end = v || null; if (v && !d.time) { d.time = v; f('time').value = v; d.end = null; f('end').value = ''; } }
    sync();
  });
  el.addEventListener('keydown', e => {
    if (e.target.name === 'title' && e.key === 'Enter') { e.preventDefault(); save(); }
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); save(); }
    if (e.target.name === 'newtag' && (e.key === 'Enter' || e.key === ',') && e.target.value.trim()) {
      e.preventDefault();
      const tag = e.target.value.trim().replace(/^#/, '').toLowerCase();
      if (!d.tags.includes(tag)) d.tags.push(tag);
      sync();
      el.querySelector('[name="newtag"]').focus();
    }
  });
  el.addEventListener('click', async e => {
    const b = e.target.closest('[data-de]');
    if (!b) return;
    const a = b.dataset.de;
    if (a === 'allday') { d.time = d.end = null; f('time').value = f('end').value = ''; }
    else if (a === 'mood') d.mood = d.mood === +b.dataset.v ? null : +b.dataset.v;
    else if (a === 'tagdel') d.tags = d.tags.filter(g => g !== b.dataset.v);
    else if (a === 'save') return save();
    else if (a === 'delete') {
      if (!(await confirmDialog(`Delete “${ex.title || 'this entry'}” from your diary?`, { ok: 'Delete', danger: true }))) return;
      const snap = store.snapshot();
      M.deleteDiary(ex.id);
      m.close();
      toast('Diary entry deleted', { action: { label: 'Undo', fn: () => store.restore(snap) } });
      return;
    }
    sync();
  });
  function save() {
    let title = f('title').value.trim();
    if (!title) { f('title').focus(); return; }
    // Only read shortcuts like "6-7pm" or "yesterday" from the title of a new entry whose time wasn't set by hand.
    if (!ex && !d.time && f('date').value === (date || today())) {
      const p = parseDiaryText(title);
      if (p.title && (p.time || p.date !== today() || p.tags.length)) { title = p.title; d.date = p.date; d.time = p.time; d.end = p.end; d.tags = [...new Set([...d.tags, ...p.tags])]; }
    }
    const entry = { ...(ex ? { id: ex.id } : {}), date: d.date, time: d.time, end: d.time ? d.end : null, title, notes: f('notes').value, tags: d.tags, mood: d.mood, taskId: d.taskId || null };
    M.saveDiary(entry);
    m.close();
    if (!ex) toast(`Added to your diary${d.date !== today() ? ' ' + onDay(d.date) : ''}`, { type: 'success', icon: 'book' });
  }
  sync();
  return m;
}
