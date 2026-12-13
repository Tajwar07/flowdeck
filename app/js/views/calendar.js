// Calendar page: Outlook-style Day / Work week / Week / Month / Agenda views,
// drag to create / move / resize, drop tasks to time-block, ICS subscriptions.
import { store } from '../store.js';
import * as M from '../model.js';
import { $, $$, h, esc, clamp, dstr, pdate, addDays, addDaysStr, startOfDay, startOfWeek, startOfMonth, sameDay, fmt, fmtTime, fmtHour, fmtDur, minutesOfDay, combine, today, relDay, relDayLower, diffDays, plural, paint } from '../util.js';
import { icon } from '../icons.js';
import { menu, modal, toast, promptDialog, confirmDialog, swatchesHTML, bindSwatches, popover } from '../ui.js';
import { openEventEditor } from '../eventeditor.js';
import { openTask } from '../panel.js';
import { completeWithFx, urgencyAttrs } from '../taskrow.js';
import { openTaskEditor } from '../taskeditor.js';
import { openDiaryEditor } from '../diaryeditor.js';
import { syncAll, syncFeed, addSubscription, feedCheckedAt } from '../feeds.js';
import { syncNow as msSyncNow, disableCalendar } from '../mssync.js';
import { gSyncNow, disableCalendar as disableGoogleCalendar } from '../gsync.js';

const HOUR_DEFAULT = 48;
let HOUR_H = HOUR_DEFAULT; // pixels per hour; smaller when "Fit 24 hours" is on
// "Fit 24 hours" is per device: it depends on the screen.
const FIT = 'flowdeck:calfit';
const fitOn = () => localStorage.getItem(FIT) === '1';
let root = null;
let anchor = startOfDay(new Date());
let miniMonth = startOfMonth(new Date());
let instMap = new Map();
let draggingTask = null;

document.addEventListener('dragstart', e => {
  const el = e.target.closest?.('[data-task], .task');
  draggingTask = el ? el.dataset.task || el.dataset.id : null;
});
document.addEventListener('dragend', () => { draggingTask = null; });

const VIEWS = { day: 'Day', workweek: 'Work week', week: 'Week', month: 'Month', year: 'Year', agenda: 'Agenda' };
const isGrid = v => v === 'day' || v === 'workweek' || v === 'week';
// Phones keep their own view (not synced): a week grid doesn't fit on a phone screen.
const PHONE_VIEW = 'flowdeck:calview-phone';
const narrow = () => innerWidth < 700;
const view = () => (narrow() ? localStorage.getItem(PHONE_VIEW) || 'day' : store.state.settings.calView || 'week');
function saveView(v) { if (narrow()) localStorage.setItem(PHONE_VIEW, v); else store.update(s => { s.settings.calView = v; }); }

function range() {
  const ws = store.state.settings.weekStart;
  switch (view()) {
    case 'day': return { from: anchor, days: 1 };
    case 'workweek': return { from: startOfWeek(anchor, 1), days: 5 };
    case 'month': return { from: startOfWeek(startOfMonth(anchor), ws), days: 42 };
    case 'year': { const from = new Date(anchor.getFullYear(), 0, 1); return { from, days: diffDays(from, new Date(anchor.getFullYear() + 1, 0, 1)) }; }
    case 'agenda': return { from: anchor, days: 30 };
    default: return { from: startOfWeek(anchor, ws), days: 7 };
  }
}

export function gotoDate(d) {
  anchor = startOfDay(d);
  miniMonth = startOfMonth(anchor);
  if (!isGrid(view())) saveView('day');
  if (location.hash.startsWith('#/calendar') && root?.isConnected) render();
  else location.hash = '#/calendar';
}

/** Switch the calendar to a view (day, week, month, year…), opening the page if needed. */
export function showCalView(v) {
  if (!VIEWS[v]) return;
  saveView(v);
  if (location.hash.startsWith('#/calendar') && root?.isConnected) render(true);
  else location.hash = '#/calendar';
}

export default {
  mount(host) {
    root = host;
    root.innerHTML = `
    <header class="view-head cal-head" style="--c:#4cc3ff">
      <div class="vh-title"><span class="vh-icon">${icon('calendar', 22)}</span><div><h1 class="cal-title"></h1><p class="vh-sub cal-sub"></p></div></div>
      <div class="vh-actions">
        <div class="cal-nav"><button class="btn btn-ghost" data-act="today">Today</button><button class="icon-btn" data-act="prev" aria-label="Previous">${icon('chev-l')}</button><button class="icon-btn" data-act="next" aria-label="Next">${icon('chev-r')}</button></div>
        <div class="seg" data-role="view">${Object.entries(VIEWS).map(([k, v]) => `<button data-view="${k}">${v}</button>`).join('')}</div>
        <button class="btn btn-ghost" data-act="tasks" data-tip="Show tasks with due dates" aria-label="Tasks">${icon('check-circle', 16)}<span class="lbl">Tasks</span></button>
        <button class="btn btn-ghost" data-act="diary" data-tip="Show diary entries" aria-label="Diary">${icon('book', 16)}<span class="lbl">Diary</span></button>
        <button class="icon-btn" data-act="fit" data-tip="Fit all 24 hours on screen" aria-label="Fit all 24 hours">${icon('expand', 18)}</button>
        <button class="icon-btn" data-act="sync" data-tip="Sync subscribed calendars" aria-label="Sync">${icon('refresh', 18)}</button>
        <button class="btn btn-primary" data-act="new" aria-label="New">${icon('plus', 16)}<span class="lbl">New</span></button>
      </div>
    </header>
    <div class="cal-layout">
      <aside class="cal-side">
        <section class="card mini-cal"></section>
        <section class="card cal-list"></section>
        <section class="card tray"><h4>${icon('target', 15)}Time-block a task</h4><p class="muted small">Drag onto the calendar to reserve time for it. To take something off, drag it to the bin that appears, or right-click it.</p><div class="tray-list"></div></section>
      </aside>
      <section class="cal-main card"></section>
    </div>`;
    outEl?.remove();
    outEl = h(`<div class="cal-out" hidden>${icon('trash', 17)}<span>Drop here to take it off the calendar</span></div>`);
    document.body.append(outEl); // fixed to the screen, outside the page's own animations
    outEl.addEventListener('dragover', onDragOver);
    outEl.addEventListener('dragleave', onDragLeave);
    outEl.addEventListener('drop', onDrop);
    root.addEventListener('click', onClick);
    root.addEventListener('pointerdown', onPressStart, true);
    root.addEventListener('pointerdown', onPointerDown);
    root.addEventListener('contextmenu', onContext);
    root.addEventListener('dragover', onDragOver);
    root.addEventListener('dragleave', onDragLeave);
    root.addEventListener('drop', onDrop);
    root.addEventListener('dragstart', onDragStart);
    root.addEventListener('dragend', onDragEnd);
    addEventListener('resize', onResize);
    render(true);
  },
  unmount() { removeEventListener('resize', onResize); outEl?.remove(); outEl = null; },
  update(meta = {}) { if (root?.isConnected && meta.source !== 'panel-text' && meta.source !== 'fold') render(false, meta); },
  tick() { if (root?.isConnected) placeNowLine(); },
  onKey(e) {
    const k = e.key.toLowerCase();
    if (k === 't') { anchor = startOfDay(new Date()); render(true); return true; }
    if (e.key === 'ArrowLeft') { step(-1); return true; }
    if (e.key === 'ArrowRight') { step(1); return true; }
    if (k === 'f' && isGrid(view())) { toggleFit(); return true; }
    const map = { d: 'day', w: 'week', m: 'month', y: 'year', a: 'agenda', x: 'workweek' };
    if (map[k]) { setView(map[k]); return true; }
    return false;
  },
};

let resizeT = 0;
function onResize() {
  clearTimeout(resizeT);
  resizeT = setTimeout(() => { if (root?.isConnected && fitOn() && isGrid(view())) render(); }, 120);
}
function toggleFit() {
  if (fitOn()) localStorage.removeItem(FIT); else localStorage.setItem(FIT, '1');
  render(true);
  toast(fitOn() ? 'Showing all 24 hours' : 'Back to scrolling hours', { icon: 'expand', timeout: 1800 });
}

function setView(v) { saveView(v); render(true); }
function step(dir) {
  const v = view();
  anchor = v === 'year' ? new Date(anchor.getFullYear() + dir, anchor.getMonth(), 1)
    : v === 'month' ? new Date(anchor.getFullYear(), anchor.getMonth() + dir, 1)
    : addDays(anchor, dir * (v === 'day' ? 1 : v === 'agenda' ? 30 : 7));
  miniMonth = startOfMonth(anchor);
  render(true);
}

function render(resetScroll = false) {
  const { from, days } = range();
  const v = view();
  const to = addDays(from, days);
  $$('[data-role="view"] button', root).forEach(b => b.classList.toggle('on', b.dataset.view === v));
  $('[data-act="tasks"]', root).classList.toggle('on', store.state.settings.showTasksInCalendar);
  $('[data-act="diary"]', root).classList.toggle('on', store.state.settings.showDiaryInCalendar !== false);
  const fitBtn = $('[data-act="fit"]', root);
  fitBtn.classList.toggle('on', fitOn());
  fitBtn.hidden = !isGrid(v);
  const title = $('.cal-title', root), sub = $('.cal-sub', root);
  if (v === 'day') { title.textContent = fmt(anchor, { weekday: 'long', day: 'numeric', month: 'long' }); sub.textContent = relDay(dstr(anchor)) === 'Today' ? 'Today' : fmt(anchor, { year: 'numeric' }); }
  else if (v === 'month') { title.textContent = fmt(anchor, { month: 'long', year: 'numeric' }); sub.textContent = ''; }
  else if (v === 'year') { title.textContent = String(anchor.getFullYear()); sub.textContent = 'Busy days are shaded; important days have a ring'; }
  else {
    const last = addDays(to, -1);
    title.textContent = fmt(from, { month: 'long', year: 'numeric' }) + (from.getMonth() !== last.getMonth() ? ' – ' + fmt(last, { month: 'short' }) : '');
    sub.textContent = `${fmt(from, { weekday: 'short', day: 'numeric', month: 'short' })} – ${fmt(last, { weekday: 'short', day: 'numeric', month: 'short' })}`;
  }
  renderMini(from, to);
  renderCalList();
  renderTray();
  const main = $('.cal-main', root);
  const prevScroll = main.querySelector('.wk-scroll')?.scrollTop;
  main.dataset.view = v;
  animateMain = resetScroll; // entrance animations only for a fresh view, never for background updates
  if (resetScroll) main.classList.remove('no-enter');
  $('.cal-layout', root).classList.toggle('wide', v === 'year'); // the year has its own side list
  if (v === 'month') renderMonth(main, from);
  else if (v === 'year') {
    const sc = main.querySelector('.yr'), keep = sc?.scrollTop;
    renderYear(main, from);
    const now = main.querySelector('.yr-m.now'), box = main.querySelector('.yr');
    if (!resetScroll && keep != null) box.scrollTop = keep;
    else if (narrow() && now) box.scrollTop = now.getBoundingClientRect().top - box.getBoundingClientRect().top - 8; // phones: start at this month
  }
  else if (v === 'agenda') {
    const keep = main.querySelector('.agenda')?.scrollTop;
    renderAgenda(main, from, to);
    if (!resetScroll && keep != null) main.querySelector('.agenda').scrollTop = keep;
  }
  else {
    const fit = fitOn();
    if (!fit) HOUR_H = HOUR_DEFAULT;
    renderWeek(main, from, days);
    let sc = main.querySelector('.wk-scroll');
    if (fit) {
      // Size the hours so all 24 fit the space left under the all-day row.
      const want = Math.max(14, Math.floor((sc.clientHeight / 24) * 4) / 4);
      if (Math.abs(want - HOUR_H) >= 0.25) { HOUR_H = want; renderWeek(main, from, days); sc = main.querySelector('.wk-scroll'); }
      sc.scrollTop = 0;
    } else if (resetScroll || prevScroll == null) {
      const hasToday = sameDay(new Date(), from) || (new Date() >= from && new Date() < to);
      const ds = store.state.settings.dayStart, nowH = minutesOfDay(new Date()) / 60;
      sc.scrollTop = Math.max(0, (hasToday && nowH >= ds ? nowH - 2.5 : ds - 1) * HOUR_H);
    } else sc.scrollTop = prevScroll;
  }
  if (resetScroll) {
    main.classList.remove('swap');
    void main.offsetWidth; // restart the entrance animation
    main.classList.add('swap');
  }
}

/* ------------------------------------------------------------ side bar */
function renderMini(from, to) {
  const ws = store.state.settings.weekStart;
  const start = startOfWeek(miniMonth, ws);
  const insts = M.eventInstances(start, addDays(start, 42));
  const busy = new Set();
  for (const i of insts) { for (let d = startOfDay(i.start); d < i.end && busy.size < 500; d = addDays(d, 1)) busy.add(dstr(d)); }
  const heads = Array.from({ length: 7 }, (_, i) => fmt(addDays(start, i), { weekday: 'narrow' }));
  let cells = '';
  for (let i = 0; i < 42; i++) {
    const d = addDays(start, i), ds = dstr(d);
    const inRange = d >= from && d < to;
    cells += `<button class="mc-d ${d.getMonth() !== miniMonth.getMonth() ? 'other' : ''} ${ds === today() ? 'today' : ''} ${inRange ? 'sel' : ''} ${busy.has(ds) ? 'busy' : ''}" data-goto="${ds}">${d.getDate()}</button>`;
  }
  paint($('.mini-cal', root), `<div class="mc-h"><b>${fmt(miniMonth, { month: 'long', year: 'numeric' })}</b><button class="icon-btn xs" data-act="mprev">${icon('chev-l', 14)}</button><button class="icon-btn xs" data-act="mnext">${icon('chev-r', 14)}</button></div>
    <div class="mc-grid">${heads.map(x => `<span>${x}</span>`).join('')}${cells}</div>`);
}

function renderCalList() {
  const cals = store.state.calendars;
  paint($('.cal-list', root), `<div class="cl-h"><h4>Calendars</h4><button class="icon-btn xs" data-act="addcal" data-tip="Add calendar">${icon('plus', 15)}</button></div>
    ${cals.map(c => {
      const feed = store.state.feeds[c.id];
      return `<label class="cl-row" style="--c:${c.color}">
        <input type="checkbox" class="cb-color" data-vis="${c.id}" ${c.visible !== false ? 'checked' : ''}>
        <span class="cl-name">${esc(c.name)}</span>
        ${c.type === 'ics' ? `<span class="cl-badge ${feed?.error ? 'err' : ''}" data-tip="${feed?.error ? esc(feed.error) : feedCheckedAt(c.id) ? 'Synced ' + fmt(new Date(feedCheckedAt(c.id)), { hour: 'numeric', minute: '2-digit', day: 'numeric', month: 'short' }) : 'Not synced yet'}">${icon(feed?.error ? 'alert' : 'link', 12)}</span>` : ''}
        ${c.type === 'outlook' ? `<span class="cl-badge ms ${c.msGone ? 'err' : ''}" data-tip="${c.msGone ? 'No longer available in Outlook' : c.canEdit === false ? 'Outlook · read-only' : 'Two-way with Outlook'}">${icon(c.msGone ? 'alert' : 'cloud-sync', 12)}</span>` : ''}
        ${c.type === 'google' ? `<span class="cl-badge gg ${c.gGone ? 'err' : ''}" data-tip="${c.gGone ? 'No longer available in Google Calendar' : c.canEdit === false ? 'Google · read-only' : 'Two-way with Google Calendar'}">${icon(c.gGone ? 'alert' : 'cloud-sync', 12)}</span>` : ''}
        <button class="icon-btn xs cl-more" data-calmenu="${c.id}">${icon('more', 14)}</button>
      </label>`;
    }).join('')}`);
}

function renderTray() {
  const blocked = new Set(store.state.events.filter(e => e.taskId && new Date(e.end || e.start) >= startOfDay(new Date())).map(e => e.taskId));
  const tasks = store.state.tasks.filter(t => !M.isDone(t) && !blocked.has(t.id) && (M.inMyDay(t) || (t.due && M.daysUntilDue(t) <= 7) || t.priority >= 3))
    .sort((a, b) => M.smartScore(b) - M.smartScore(a)).slice(0, 10);
  paint($('.tray-list', root), tasks.length ? tasks.map(t => `<div class="tray-task" draggable="true" data-task="${t.id}" style="--c:${M.listColor(t)};--pc:${M.PRIO[t.priority].color}">
      <i class="pdot"></i><span>${esc(t.title)}</span><small>${fmtDur(M.remainingMinutes(t) * 60)}</small></div>`).join('')
    : '<p class="muted small">Everything important already has time reserved. 🎉</p>');
}

/* ----------------------------------------------------------- week/day */
function layoutDay(d, insts) {
  const ds = d.getTime(), de = addDays(d, 1).getTime();
  const segs = insts.filter(i => i.start.getTime() < de && i.end.getTime() > ds)
    .map(i => ({ i, s: Math.max(i.start.getTime(), ds), e: Math.min(i.end.getTime(), de) }))
    .sort((a, b) => a.s - b.s || (b.e - b.s) - (a.e - a.s));
  const out = [];
  let cluster = [], clusterEnd = -1;
  const flush = () => {
    const cols = [];
    for (const sg of cluster) { let c = cols.findIndex(end => end <= sg.s); if (c < 0) { c = cols.length; cols.push(0); } cols[c] = sg.e; sg.col = c; }
    for (const sg of cluster) { sg.cols = cols.length; out.push(sg); }
    cluster = [];
  };
  for (const sg of segs) {
    if (cluster.length && sg.s >= clusterEnd) { flush(); clusterEnd = -1; }
    cluster.push(sg);
    clusterEnd = Math.max(clusterEnd, sg.e);
  }
  if (cluster.length) flush();
  return out.map(sg => ({ ...sg, top: ((sg.s - ds) / 36e5) * HOUR_H, height: Math.max(HOUR_H < 30 ? 12 : 20, ((sg.e - sg.s) / 36e5) * HOUR_H - 2) }));
}

/* Diary entries shown like events: all day without a time, otherwise timed. */
const showDiary = () => store.state.settings.showDiaryInCalendar !== false;
function diaryInsts(from, to) {
  if (!showDiary()) return [];
  const a = dstr(from), b = dstr(to);
  return (store.state.diary || []).filter(e => e.date >= a && e.date < b).map(e => ({ ...M.diarySpan(e), key: 'diary:' + e.id, diary: e, ev: { title: e.title || 'Diary entry' } }));
}
function diaryChipHTML(i) {
  return `<div class="chip-ev diary ${i.allDay ? 'allday' : 'timed'}" data-diary="${i.diary.id}" title="Diary: ${esc(i.diary.title)}">${icon('book', 11)}${!i.allDay ? `<span class="ct">${fmtTime(i.start)}</span>` : ''}<span class="cx">${esc(i.diary.title || 'Diary entry')}</span></div>`;
}

function evHTML(sg) {
  const i = sg.i, ev = i.ev;
  if (i.diary) {
    return `<div class="ev diary-ev ${sg.height < 38 ? 'short' : ''}" data-diary="${i.diary.id}" style="top:${sg.top}px;height:${sg.height}px;left:calc(${(sg.col / sg.cols) * 100}% + 2px);width:calc(${100 / sg.cols}% - 4px)">
      <div class="ev-t">${icon('book', 11)}${esc(ev.title)}</div><div class="ev-s">${fmtTime(i.start)} – ${fmtTime(i.end)} · diary</div></div>`;
  }
  const short = sg.height < 38;
  const editable = !ev.readonly && !ev.rrule;
  return `<div class="ev ${ev.readonly ? 'ro' : ''} ${short ? 'short' : ''} ${ev.taskId ? 'block' : ''} ${i.end < new Date() ? 'past' : ''}" data-key="${esc(i.key)}"
      style="top:${sg.top}px;height:${sg.height}px;left:calc(${(sg.col / sg.cols) * 100}% + 2px);width:calc(${100 / sg.cols}% - 4px);--c:${M.eventColor(i)}">
    <div class="ev-t">${ev.taskId ? icon('target', 11) : ev.rrule ? icon('repeat', 10) : ''}${esc(ev.title)}</div>
    <div class="ev-s">${fmtTime(i.start)} – ${fmtTime(i.end)}${ev.location ? ' · ' + esc(ev.location) : ''}</div>
    ${editable ? '<i class="ev-rs"></i>' : ''}</div>`;
}

function chipHTML(i, { time = false } = {}) {
  const ev = i.ev;
  const drag = !ev.readonly && !ev.rrule;
  return `<div class="chip-ev ${i.allDay ? 'allday' : 'timed'} ${ev.readonly ? 'ro' : ''}" data-key="${esc(i.key)}" ${drag ? 'draggable="true"' : ''} style="--c:${M.eventColor(i)}">${time && !i.allDay ? `<i></i><span class="ct">${fmtTime(i.start)}</span>` : ''}<span class="cx">${esc(ev.title)}</span></div>`;
}
function taskChipHTML(t) {
  const ua = urgencyAttrs(t);
  const head = M.children(t.id).length > 0;
  return `<div class="chip-ev ctask ${M.isOverdue(t) ? 'over' : ''} ${head ? 'head' : ''}" data-task="${t.id}" data-urg-task="${t.id}" ${ua.attr} draggable="true" style="--c:${M.PRIO[t.priority].color};${ua.style}"><button class="mini-check" data-check="${t.id}">${icon('check', 9)}</button>${head ? icon('layers', 10) : ''}<span class="cx">${esc(t.title)}</span></div>`;
}

function renderWeek(main, from, days) {
  const st = store.state.settings;
  const dates = Array.from({ length: days }, (_, i) => addDays(from, i));
  const to = addDays(from, days);
  const insts = M.eventInstances(from, to);
  instMap = new Map(insts.map(i => [i.key, i]));
  const diary = diaryInsts(from, to);
  const tasks = st.showTasksInCalendar ? store.state.tasks.filter(t => t.due && !M.isDone(t) && t.due >= dstr(from) && t.due < dstr(to)) : [];
  const now = new Date();
  const head = dates.map(d => `<div class="wk-dh ${sameDay(d, now) ? 'today' : ''}" data-goto="${dstr(d)}"><span>${fmt(d, { weekday: 'short' })}</span><b>${d.getDate()}</b></div>`).join('');
  const allday = dates.map(d => {
    const ds = dstr(d), nd = addDays(d, 1);
    const evs = insts.filter(i => i.allDay && i.start < nd && i.end > d);
    const tks = tasks.filter(t => t.due === ds && !t.dueTime);
    const dy = diary.filter(i => i.allDay && i.diary.date === ds);
    return `<div class="wk-ad" data-date="${ds}">${evs.map(i => chipHTML(i)).join('')}${tks.map(taskChipHTML).join('')}${dy.map(diaryChipHTML).join('')}</div>`;
  }).join('');
  const hours = Array.from({ length: 23 }, (_, k) => { const d = new Date(); d.setHours(k + 1, 0, 0, 0); return `<div class="wk-hr" style="top:${(k + 1) * HOUR_H}px"><span>${fmtHour(d)}</span></div>`; }).join('');
  const timed = [...insts.filter(i => !i.allDay), ...diary.filter(i => !i.allDay)];
  const cols = dates.map(d => {
    const ds = dstr(d);
    const segs = layoutDay(d, timed);
    const tks = tasks.filter(t => t.due === ds && t.dueTime).map(t => {
      const [hh, mm] = t.dueTime.split(':').map(Number);
      const ua = urgencyAttrs(t);
      return `<div class="ev task-ev" draggable="true" data-task="${t.id}" data-urg-task="${t.id}" ${ua.attr} style="top:${((hh * 60 + mm) / 60) * HOUR_H}px;--c:${M.PRIO[t.priority].color};${ua.style}"><button class="mini-check" data-check="${t.id}">${icon('check', 9)}</button><span>${esc(t.title)}</span></div>`;
    }).join('');
    const isToday = sameDay(d, now);
    // the now line's position is set separately (placeNowLine), so the HTML doesn't change every minute
    return `<div class="wk-col ${isToday ? 'today' : ''} ${d.getDay() % 6 === 0 ? 'wkend' : ''}" data-date="${ds}">${segs.map(evHTML).join('')}${tks}${isToday ? '<div class="now-line"><i></i></div>' : ''}</div>`;
  }).join('');
  paintMain(main, `<div class="wk ${fitOn() ? 'fit' : ''}" style="--cols:${days};--hh:${HOUR_H}px;--ds:${st.dayStart * HOUR_H}px;--de:${st.dayEnd * HOUR_H}px">
    <div class="wk-head"><div class="wk-gut"></div>${head}</div>
    <div class="wk-allday"><div class="wk-gut">all day</div>${allday}</div>
    <div class="wk-scroll"><div class="wk-body" style="height:${24 * HOUR_H}px"><div class="wk-hours">${hours}</div><div class="wk-cols">${cols}</div></div></div>
  </div>`);
  placeNowLine();
}

function placeNowLine() {
  const line = root?.querySelector('.now-line');
  if (line) line.style.top = (minutesOfDay(new Date()) / 60) * HOUR_H + 'px';
}

/** Repaint the main area only if it changed; entrance animations only on a fresh view (see render). */
let animateMain = false;
const paintMain = (main, html) => paint(main, html, { animate: animateMain });

/* -------------------------------------------------------------- month */
function renderMonth(main, from) {
  const to = addDays(from, 42);
  const insts = M.eventInstances(from, to);
  instMap = new Map(insts.map(i => [i.key, i]));
  const st = store.state.settings;
  const tasks = st.showTasksInCalendar ? store.state.tasks.filter(t => t.due && !M.isDone(t)) : [];
  const diary = diaryInsts(from, to);
  const heads = Array.from({ length: 7 }, (_, i) => `<div>${fmt(addDays(from, i), { weekday: 'short' })}</div>`).join('');
  let cells = '';
  for (let k = 0; k < 42; k++) {
    const d = addDays(from, k), ds = dstr(d), nd = addDays(d, 1);
    const dayEvs = insts.filter(i => i.start < nd && i.end > d).sort((a, b) => (b.allDay - a.allDay) || a.start - b.start);
    const dayTasks = tasks.filter(t => t.due === ds);
    const chips = [...dayEvs.map(i => chipHTML(i, { time: true })), ...dayTasks.map(taskChipHTML), ...diary.filter(i => i.diary.date === ds).map(diaryChipHTML)];
    const max = 3;
    // phones show coloured dots instead of chips (there's no room for text)
    const dots = [...dayEvs.map(i => M.eventColor(i)), ...dayTasks.map(t => M.PRIO[t.priority].color), ...diary.filter(i => i.diary.date === ds).map(() => '#f7b955')];
    cells += `<div class="mo-cell ${d.getMonth() !== anchor.getMonth() ? 'other' : ''} ${ds === today() ? 'today' : ''} ${d.getDay() % 6 === 0 ? 'wkend' : ''}" data-date="${ds}" style="--i:${k}">
      <div class="mo-num"><button data-goto="${ds}">${d.getDate() === 1 ? `<span class="mo-mon">${fmt(d, { month: 'short' })} </span>` : ''}${d.getDate()}</button></div>
      <div class="mo-evs">${chips.slice(0, max).join('')}</div>
      ${chips.length > max ? `<button class="mo-more" data-goto="${ds}">+${chips.length - max} more</button>` : ''}
      ${dots.length ? `<div class="mo-dots">${dots.slice(0, 4).map(c => `<i style="--c:${c}"></i>`).join('')}${dots.length > 4 ? '<b>+</b>' : ''}</div>` : ''}</div>`;
  }
  paintMain(main, `<div class="mo"><div class="mo-head">${heads}</div><div class="mo-grid">${cells}</div></div>`);
}

/* --------------------------------------------------------------- year */
/** Per-day summary for the year view. Important = starred events, high-priority,
 *  starred or pressing tasks, and head tasks. */
function yearDays(from, to) {
  const st = store.state.settings;
  const days = new Map();
  const day = ds => { let d = days.get(ds); if (!d) days.set(ds, d = { ev: [], tasks: [], diary: [], imp: 0, color: null }); return d; };
  const insts = M.eventInstances(from, to);
  instMap = new Map(insts.map(i => [i.key, i]));
  for (const i of insts) {
    let d = startOfDay(i.start < from ? from : i.start);
    for (let n = 0; d < i.end && d < to && n < 62; d = addDays(d, 1), n++) {
      const x = day(dstr(d));
      x.ev.push(i);
      if (i.ev.important) { x.imp++; x.color ||= M.eventColor(i); }
    }
  }
  if (st.showTasksInCalendar) {
    const a = dstr(from), b = dstr(to);
    for (const t of store.state.tasks) {
      if (!t.due || t.due < a || t.due >= b) continue;
      const x = day(t.due);
      x.tasks.push(t);
      if (M.isDone(t)) continue;
      const u = M.urgency(t);
      if (t.priority >= 3 || t.important || M.children(t.id).length || u.value >= 0.6) { x.imp++; if (!x.color || t.priority >= 3) x.color = t.priority >= 3 ? M.PRIO[t.priority].color : 'var(--accent)'; }
    }
  }
  for (const i of diaryInsts(from, to)) day(i.diary.date).diary.push(i.diary);
  return days;
}

function renderYear(main, from) {
  const y = from.getFullYear(), to = new Date(y + 1, 0, 1);
  const ws = store.state.settings.weekStart;
  const days = yearDays(from, to);
  const max = Math.max(4, ...[...days.values()].map(d => d.ev.length + d.tasks.length));
  const td = today();
  const months = Array.from({ length: 12 }, (_, m) => {
    const first = new Date(y, m, 1);
    const start = startOfWeek(first, ws);
    const heads = Array.from({ length: 7 }, (_, i) => `<span>${fmt(addDays(start, i), { weekday: 'narrow' })}</span>`).join('');
    let cells = '';
    for (let k = 0; k < 42; k++) {
      const d = addDays(start, k);
      if (d.getMonth() !== m) { cells += '<span class="yr-d out"></span>'; continue; }
      const ds = dstr(d), x = days.get(ds);
      const load = x ? Math.min(1, (x.ev.length + x.tasks.length) / max) : 0;
      const tip = x ? [x.ev.length && plural(x.ev.length, 'event'), x.tasks.length && plural(x.tasks.length, 'task'), x.diary.length && plural(x.diary.length, 'diary entry', 'diary entries')].filter(Boolean).join(' · ') : '';
      cells += `<button class="yr-d ${ds === td ? 'today' : ''} ${ds < td ? 'past' : ''} ${x?.imp ? 'imp' : ''} ${x?.diary.length ? 'has-diary' : ''}" data-yday="${ds}" style="--load:${load.toFixed(2)};${x?.color ? `--ic:${x.color}` : ''}" ${tip ? `data-tip="${esc(fmt(d, { weekday: 'short', day: 'numeric', month: 'short' }) + ' · ' + tip)}"` : ''}>${d.getDate()}</button>`;
    }
    return `<section class="yr-m ${y === new Date().getFullYear() && m === new Date().getMonth() ? 'now' : ''}" style="--i:${m}"><h4><button data-ymonth="${m}">${fmt(first, { month: 'long' })}</button></h4><div class="yr-grid">${heads}${cells}</div></section>`;
  }).join('');
  // Highlights: the important things this year, soonest first.
  const hl = [];
  for (const [ds, x] of [...days.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    for (const i of x.ev) if (i.ev.important && dstr(i.start < from ? from : i.start) === ds) hl.push({ ds, html: `<button class="yr-hl" data-key="${esc(i.key)}" style="--c:${M.eventColor(i)}"><b>${fmt(pdate(ds), { day: 'numeric', month: 'short' })}</b><i></i><span>${esc(i.ev.title)}</span>${icon('star', 12)}</button>` });
    for (const t of x.tasks) if (!M.isDone(t) && (t.priority >= 3 || t.important || M.children(t.id).length)) hl.push({ ds, html: `<button class="yr-hl" data-task="${t.id}" style="--c:${M.PRIO[t.priority].color}"><b>${fmt(pdate(ds), { day: 'numeric', month: 'short' })}</b><i></i><span>${esc(t.title)}</span>${M.children(t.id).length ? icon('layers', 12) : t.important ? icon('star', 12) : ''}</button>` });
  }
  const upcoming = hl.filter(x => x.ds >= td);
  const shown = (upcoming.length ? upcoming : hl).slice(0, 24);
  paintMain(main, `<div class="yr">
    <div class="yr-months">${months}</div>
    <aside class="yr-side">
      <h4>${icon('star', 15)}${upcoming.length ? 'Coming up' : 'Highlights'} in ${y}</h4>
      ${shown.length ? `<div class="yr-hls">${shown.map(x => x.html).join('')}</div>` : `<p class="muted small">Nothing marked important yet. Star an event, or give a task High or Urgent priority, and it shows here.</p>`}
      <div class="yr-legend"><span><i class="lg-load"></i>Busier</span><span><i class="lg-imp"></i>Important</span><span><i class="lg-diary"></i>Diary</span></div>
    </aside></div>`);
}

function yearDayPopover(btn) {
  const ds = btn.dataset.yday, d = pdate(ds), nd = addDays(d, 1);
  const evs = M.eventInstances(d, nd).sort((a, b) => (b.allDay - a.allDay) || a.start - b.start);
  for (const i of evs) instMap.set(i.key, i);
  const tks = store.state.settings.showTasksInCalendar ? store.state.tasks.filter(t => t.due === ds) : [];
  const dy = showDiary() ? M.diaryOn(ds) : [];
  const rows = [
    ...evs.map(i => `<button class="yp-row" data-key="${esc(i.key)}" style="--c:${M.eventColor(i)}"><i></i><span class="yp-t">${i.allDay ? 'All day' : fmtTime(i.start)}</span><span class="yp-x">${esc(i.ev.title)}</span>${i.ev.important ? icon('star', 12) : ''}</button>`),
    ...tks.map(t => `<button class="yp-row yp-task ${M.isDone(t) ? 'done' : ''}" data-task="${t.id}" style="--c:${M.PRIO[t.priority].color}"><i></i><span class="yp-t">${t.dueTime ? fmtTime(combine(ds, t.dueTime)) : 'Due'}</span><span class="yp-x">${esc(t.title)}</span></button>`),
    ...dy.map(e => `<button class="yp-row diary" data-diary="${e.id}"><i></i><span class="yp-t">${e.time ? fmtTime(combine(ds, e.time)) : 'Diary'}</span><span class="yp-x">${esc(e.title || 'Diary entry')}</span></button>`),
  ];
  const near = /^(Today|Tomorrow|Yesterday)$/.test(relDay(ds)) ? relDay(ds) : '';
  popover(btn, `<div class="yp-head"><b>${fmt(d, { weekday: 'long', day: 'numeric', month: 'long' })}</b>${near ? `<span class="muted small">${near}</span>` : ''}</div>
    <div class="yp-list">${rows.join('') || '<p class="muted small">Nothing on this day.</p>'}</div>
    <div class="yp-foot"><button class="btn btn-ghost btn-sm" data-yp="open">${icon('calendar', 14)}Open day</button><button class="btn btn-ghost btn-sm" data-yp="add">${icon('plus', 14)}Add</button></div>`, {
    className: 'year-pop',
    onMount(el, close) {
      el.addEventListener('click', e => {
        const r = e.target.closest('[data-key], [data-task], [data-diary], [data-yp]');
        if (!r) return;
        close();
        if (r.dataset.key) { const inst = instMap.get(r.dataset.key); if (inst) openEventEditor({ inst }); }
        else if (r.dataset.task) openTask(r.dataset.task);
        else if (r.dataset.diary) openDiaryEditor({ id: r.dataset.diary });
        else if (r.dataset.yp === 'open') { anchor = d; saveView('day'); render(true); }
        else addMenu(btn, d);
      });
    },
  });
}

/** "New" menu: an event, a task or a diary entry, on day `d`. */
function addMenu(at, d = null) {
  const ds = d ? dstr(d) : view() === 'day' ? dstr(anchor) : today();
  const start = d ? combine(ds, '09:00') : nextSlot();
  menu(at, [
    { label: 'Event', icon: 'calendar-plus', fn: () => openEventEditor({ start, end: new Date(start.getTime() + 3600e3) }) },
    { label: 'Task', icon: 'check-circle', hint: 'N', fn: () => openTaskEditor({ due: ds }) },
    { label: 'Diary entry', icon: 'book', fn: () => openDiaryEditor({ date: ds }) },
  ], { align: 'end' });
}

/* ------------------------------------------------------------- agenda */
function renderAgenda(main, from, to) {
  const insts = M.eventInstances(from, to);
  instMap = new Map(insts.map(i => [i.key, i]));
  const tasks = store.state.settings.showTasksInCalendar ? store.state.tasks.filter(t => t.due && !M.isDone(t)) : [];
  const diary = diaryInsts(from, to);
  let html = '', n = 0;
  for (let d = new Date(from); d < to; d = addDays(d, 1)) {
    const ds = dstr(d), nd = addDays(d, 1);
    const evs = insts.filter(i => i.start < nd && i.end > d);
    const tks = tasks.filter(t => t.due === ds);
    const dy = diary.filter(i => i.diary.date === ds);
    if (!evs.length && !tks.length && !dy.length) continue;
    html += `<div class="ag-day" style="--i:${n++}"><div class="ag-date ${ds === today() ? 'today' : ''}"><b>${d.getDate()}</b><span>${fmt(d, { weekday: 'short' })}<br>${fmt(d, { month: 'short' })}</span></div><div class="ag-items">
      ${evs.map(i => `<div class="ag-ev" data-key="${esc(i.key)}" style="--c:${M.eventColor(i)}"><span class="ag-t">${i.allDay ? 'All day' : `${fmtTime(i.start)}<small>${fmtTime(i.end)}</small>`}</span><i></i><div><b>${esc(i.ev.title)}</b>${i.ev.location ? `<span>${icon('pin', 12)}${esc(i.ev.location)}</span>` : ''}</div></div>`).join('')}
      ${tks.map(t => { const ua = urgencyAttrs(t); return `<div class="ag-ev ctask" data-task="${t.id}" data-urg-task="${t.id}" ${ua.attr} style="--c:${M.PRIO[t.priority].color};${ua.style}"><span class="ag-t">${t.dueTime ? fmtTime(combine(t.due, t.dueTime)) : 'Due'}</span><i></i><div><b>${esc(t.title)}</b><span>${esc([...M.ancestors(t).map(a => a.title), M.list(t.listId)?.name || ''].filter(Boolean).join(' › '))}</span></div></div>`; }).join('')}
      ${dy.map(i => `<div class="ag-ev diary" data-diary="${i.diary.id}"><span class="ag-t">${i.allDay ? 'Diary' : fmtTime(i.start)}</span><i></i><div><b>${esc(i.diary.title || 'Diary entry')}</b>${i.diary.notes ? `<span>${esc(i.diary.notes.slice(0, 90))}</span>` : ''}</div></div>`).join('')}
    </div></div>`;
  }
  paintMain(main, `<div class="agenda">${html || `<div class="empty"><div class="empty-art">${icon('calendar', 34)}</div><h3>Nothing in the next 30 days</h3><p>Enjoy the open space — or plan something.</p></div>`}</div>`);
}

/* --------------------------------------------------------- interactions */
function onClick(e) {
  if (Date.now() < suppressClickUntil) return; // the tap that ended a long press
  const t = e.target;
  const chk = t.closest('[data-check]');
  if (chk) { e.stopPropagation(); completeWithFx(chk.dataset.check, null, chk); return; }
  const di = t.closest('[data-diary]');
  if (di) { e.stopPropagation(); openDiaryEditor({ id: di.dataset.diary }); return; }
  const yd = t.closest('[data-yday]');
  if (yd) { yearDayPopover(yd); return; }
  const ym = t.closest('[data-ymonth]');
  if (ym) { anchor = new Date(anchor.getFullYear(), +ym.dataset.ymonth, 1); miniMonth = anchor; saveView('month'); render(true); return; }
  const go = t.closest('[data-goto]');
  if (go) { anchor = pdate(go.dataset.goto); if (!isGrid(view()) || t.closest('.wk-dh, .mo-num, .mo-more')) { saveView('day'); } render(true); return; }
  const vb = t.closest('[data-view]');
  if (vb) { setView(vb.dataset.view); return; }
  const taskEl = t.closest('[data-task]');
  if (taskEl && !t.closest('.wk-cols') || (taskEl && taskEl.classList.contains('task-ev'))) { openTask(taskEl.dataset.task); return; }
  const chip = t.closest('.chip-ev[data-key], .ag-ev[data-key], .yr-hl[data-key]');
  if (chip) { const inst = instMap.get(chip.dataset.key); if (inst) openEventEditor({ inst }); return; }
  const vis = t.closest('[data-vis]');
  if (vis) { store.update(s => { const c = s.calendars.find(x => x.id === vis.dataset.vis); c.visible = vis.checked; }); return; }
  const cm = t.closest('[data-calmenu]');
  if (cm) { e.preventDefault(); calMenu(cm, cm.dataset.calmenu); return; }
  const cell = t.closest('.mo-cell');
  if (cell && !t.closest('.chip-ev, button')) {
    if (narrow()) { anchor = pdate(cell.dataset.date); saveView('day'); render(true); return; } // phones: a tap opens the day
    openEventEditor({ start: combine(cell.dataset.date, '09:00'), end: combine(cell.dataset.date, '10:00') }); return;
  }
  const adCell = t.closest('.wk-ad');
  if (adCell && !t.closest('.chip-ev')) { openEventEditor({ start: pdate(adCell.dataset.date), allDay: true }); return; }
  const b = t.closest('[data-act]');
  if (!b) return;
  switch (b.dataset.act) {
    case 'today': anchor = startOfDay(new Date()); miniMonth = startOfMonth(anchor); render(true); break;
    case 'prev': step(-1); break;
    case 'next': step(1); break;
    case 'mprev': miniMonth = new Date(miniMonth.getFullYear(), miniMonth.getMonth() - 1, 1); renderMini(range().from, addDays(range().from, range().days)); break;
    case 'mnext': miniMonth = new Date(miniMonth.getFullYear(), miniMonth.getMonth() + 1, 1); renderMini(range().from, addDays(range().from, range().days)); break;
    case 'tasks': store.update(s => { s.settings.showTasksInCalendar = !s.settings.showTasksInCalendar; }); break;
    case 'diary': store.update(s => { s.settings.showDiaryInCalendar = s.settings.showDiaryInCalendar === false; }); break;
    case 'fit': toggleFit(); break;
    case 'sync': b.classList.add('spin'); syncAll().finally(() => b.classList.remove('spin')); break;
    case 'new': addMenu(b); break;
    case 'addcal': menu(b, [
      { label: 'New local calendar', icon: 'calendar-plus', fn: newLocalCalendar },
      { label: 'Subscribe with a link (Outlook, Google…)', icon: 'link', fn: () => subscribeDialog() },
    ]); break;
  }
}

function nextSlot() {
  const base = sameDay(anchor, new Date()) ? new Date() : combine(dstr(anchor), '09:00');
  return new Date(Math.ceil(base.getTime() / 18e5) * 18e5);
}

function calMenu(anchorEl, id) {
  const c = M.calendar(id);
  const synced = c.type === 'outlook' || c.type === 'google';
  menu(anchorEl, [
    { label: 'Rename', icon: 'edit', fn: async () => { const v = await promptDialog('Rename calendar', { value: c.name }); if (v) store.update(s => { s.calendars.find(x => x.id === id).name = v; }); } },
    { label: 'Change colour', icon: 'palette', fn: () => menu(anchorEl, M.COLORS.map(col => ({ label: col, swatch: col, active: c.color === col, fn: () => store.update(s => { s.calendars.find(x => x.id === id).color = col; }) }))) },
    c.type === 'ics' ? { label: 'Sync now', icon: 'refresh', fn: () => syncFeed(c).then(n => toast(`${c.name}: ${n} events`, { type: 'success' })).catch(err => toast(err.message, { type: 'error' })) } : null,
    c.type === 'outlook' ? { label: 'Sync now', icon: 'cloud-sync', fn: () => msSyncNow({ manual: true }) } : null,
    c.type === 'google' ? { label: 'Sync now', icon: 'cloud-sync', fn: () => gSyncNow({ manual: true }) } : null,
    synced && c.canEdit !== false ? { label: 'New events go here', icon: 'check', active: M.defaultCalendarId() === id, fn: () => store.update(s => { s.settings.defaultCalendar = id; }) } : null,
    synced ? '-' : null,
    synced ? { label: 'Stop syncing', icon: 'cloud-off', danger: true, fn: async () => {
      if (!(await confirmDialog(`Stop syncing “${c.name}”? Its events leave Flowdeck but stay in ${M.syncedLabel(c)}.`, { ok: 'Stop syncing' }))) return;
      if (c.type === 'google') disableGoogleCalendar(id); else disableCalendar(id);
    } } : null,
    !['personal', 'blocks'].includes(id) && !synced ? '-' : null,
    !['personal', 'blocks'].includes(id) && !synced ? { label: c.type === 'ics' ? 'Unsubscribe' : 'Delete calendar', icon: 'trash', danger: true, fn: () => {
      const snap = store.snapshot();
      store.update(s => { s.calendars = s.calendars.filter(x => x.id !== id); s.events = s.events.filter(ev => ev.calendarId !== id); delete s.feeds[id]; });
      toast(`Removed “${c.name}”`, { action: { label: 'Undo', fn: () => store.restore(snap) } });
    } } : null,
  ], { align: 'end' });
}

async function newLocalCalendar() {
  const name = await promptDialog('New calendar', { placeholder: 'e.g. Uni, Family, Side project', ok: 'Create' });
  if (!name) return;
  store.update(s => { s.calendars.push({ id: 'c' + Date.now().toString(36), name, color: M.COLORS[s.calendars.length % M.COLORS.length], type: 'local', visible: true }); });
}

export function subscribeDialog() {
  let color = M.COLORS[1];
  const m = modal({
    title: 'Subscribe to a calendar', className: 'sub-modal',
    body: `<p class="muted">Paste a <b>public ICS link</b>. Flowdeck shows it read-only and refreshes it automatically.</p>
      <label class="lbl">Calendar link</label><input class="input" name="url" autofocus placeholder="https://outlook.office365.com/owa/calendar/…/calendar.ics">
      <label class="lbl">Name</label><input class="input" name="name" placeholder="Work (Outlook)">
      <label class="lbl">Colour</label>${swatchesHTML(M.COLORS, color)}
      <details class="howto"><summary>${icon('info', 14)}Where do I find the link?</summary>
        <p><b>Outlook (web / Microsoft 365):</b> Settings → Calendar → Shared calendars → <i>Publish a calendar</i> → choose the calendar and “Can view all details” → Publish → copy the <b>ICS</b> link.</p>
        <p><b>Google Calendar:</b> Settings → your calendar → Integrate calendar → copy the <b>Secret address in iCal format</b>.</p>
        <p><b>Apple iCloud:</b> Calendar app → share icon → Public Calendar → copy link (webcal:// works).</p>
        <p class="muted">Treat these links like passwords — anyone with the link can read the calendar. If your work account hides “Publish a calendar”, your IT admin has turned it off.</p>
      </details>`,
    footer: `<button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary" data-save>${icon('link', 15)}Subscribe</button>`,
  });
  bindSwatches(m.el.querySelector('.swatches'), c => { color = c; });
  m.el.querySelector('[data-save]').onclick = async e => {
    const url = m.el.querySelector('[name="url"]').value.trim();
    if (!/^(https?|webcal):\/\//i.test(url)) { toast('Paste a link that starts with https:// or webcal://', { type: 'warn' }); return; }
    e.currentTarget.disabled = true;
    e.currentTarget.innerHTML = `${icon('refresh', 15, 'spin')}Syncing…`;
    await addSubscription({ url, name: m.el.querySelector('[name="name"]').value.trim(), color });
    m.close();
  };
}

/* pointer: create, move, resize */
function onPointerDown(e) {
  if (e.button !== 0) return;
  const cols = e.target.closest('.wk-cols');
  const colEl = e.target.closest('.wk-col');
  if (!cols || !colEl || e.target.closest('.task-ev, .diary-ev, [data-check]')) return;
  const colsList = [...cols.querySelectorAll('.wk-col')];
  const minuteAt = (y, col) => clamp(((y - col.getBoundingClientRect().top) / HOUR_H) * 60, 0, 1440);
  const snap = m => Math.round(m / 15) * 15;
  const colAt = x => { const r = cols.getBoundingClientRect(); return colsList[clamp(Math.floor((x - r.left) / (r.width / colsList.length)), 0, colsList.length - 1)]; };
  const evEl = e.target.closest('.ev');
  e.preventDefault();
  cols.setPointerCapture(e.pointerId);
  const x0 = e.clientX, y0 = e.clientY;
  let moved = false;

  if (evEl) {
    const inst = instMap.get(evEl.dataset.key);
    if (!inst) return;
    const editable = !inst.ev.readonly && !inst.ev.rrule;
    const mode = e.target.classList.contains('ev-rs') ? 'resize' : 'move';
    const top0 = parseFloat(evEl.style.top), h0 = parseFloat(evEl.style.height);
    const col0 = colsList.indexOf(colEl);
    let dMin = 0, dDay = 0;
    const move = ev => {
      if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return;
      if (!moved && mode === 'move') showOut(true);
      moved = true;
      outZone()?.classList.toggle('hot', overOut(ev.clientX, ev.clientY));
      if (!editable) return;
      evEl.classList.add('dragging');
      dMin = snap(((ev.clientY - y0) / HOUR_H) * 60);
      if (mode === 'resize') {
        const dur = Math.max(15, (inst.end - inst.start) / 6e4 + dMin);
        evEl.style.height = (dur / 60) * HOUR_H - 2 + 'px';
        evEl.querySelector('.ev-s').textContent = `${fmtTime(inst.start)} – ${fmtTime(new Date(inst.start.getTime() + dur * 6e4))}`;
      } else {
        const target = colAt(ev.clientX);
        dDay = colsList.indexOf(target) - col0;
        if (evEl.parentElement !== target) target.append(evEl);
        evEl.style.left = '2px'; evEl.style.width = 'calc(100% - 4px)';
        evEl.style.top = top0 + (dMin / 60) * HOUR_H + 'px';
        const ns = new Date(addDays(inst.start, dDay).getTime() + dMin * 6e4);
        evEl.querySelector('.ev-s').textContent = `${fmtTime(ns)} – ${fmtTime(new Date(ns.getTime() + (inst.end - inst.start)))}`;
      }
    };
    const up = ev => {
      cols.removeEventListener('pointermove', move);
      cols.removeEventListener('pointerup', up);
      cols.removeEventListener('pointercancel', up);
      const out = moved && ev?.type === 'pointerup' && overOut(ev.clientX, ev.clientY);
      showOut(false);
      if (Date.now() < suppressClickUntil) { render(); return; } // a long press opened the menu instead
      if (out) { render(); removeEvent(inst); return; } // dropped on "take it off the calendar"
      if (!moved) { openEventEditor({ inst }); return; }
      if (!editable) { toast(inst.ev.readonly ? (inst.ev.ms || inst.ev.g ? 'Only the organizer can move this meeting.' : 'Subscribed events are read-only.') : 'Recurring events: open the event to change the series.', { icon: 'info' }); render(); return; }
      if (mode === 'resize') {
        const end = new Date(Math.max(inst.start.getTime() + 15 * 6e4, inst.end.getTime() + dMin * 6e4));
        M.saveEvent({ ...inst.ev, end: end.toISOString() });
      } else {
        const s = new Date(addDays(inst.start, dDay).getTime() + dMin * 6e4);
        const en = new Date(s.getTime() + (inst.end - inst.start));
        if (dMin || dDay) M.saveEvent({ ...inst.ev, start: s.toISOString(), end: en.toISOString() }); else render();
      }
      void h0;
    };
    cols.addEventListener('pointermove', move);
    cols.addEventListener('pointerup', up);
    cols.addEventListener('pointercancel', up);
    return;
  }

  // create by dragging on empty space
  const m0 = Math.floor(minuteAt(y0, colEl) / 15) * 15;
  const ghost = h(`<div class="ev ghost" style="top:${(m0 / 60) * HOUR_H}px;height:${HOUR_H / 2 - 2}px"><div class="ev-t">New event</div><div class="ev-s"></div></div>`);
  colEl.append(ghost);
  let a = m0, b = m0 + 30;
  const label = () => { ghost.querySelector('.ev-s').textContent = `${fmtTime(combine(colEl.dataset.date, hhmm(a)))} – ${fmtTime(combine(colEl.dataset.date, hhmm(b)))}`; };
  label();
  const move = ev => {
    if (!moved && Math.abs(ev.clientY - y0) < 5) return;
    moved = true;
    const m1 = snap(minuteAt(ev.clientY, colEl));
    a = Math.min(m0, m1); b = Math.max(m0 + 15, m1);
    ghost.style.top = (a / 60) * HOUR_H + 'px';
    ghost.style.height = ((b - a) / 60) * HOUR_H - 2 + 'px';
    label();
  };
  const up = () => {
    cols.removeEventListener('pointermove', move);
    cols.removeEventListener('pointerup', up);
    cols.removeEventListener('pointercancel', up);
    if (!moved) { b = Math.min(1440, a + 60); }
    const ds = colEl.dataset.date;
    const start = addDays(pdate(ds), 0); start.setMinutes(a);
    const end = addDays(pdate(ds), 0); end.setMinutes(b);
    setTimeout(() => ghost.remove(), 150);
    openEventEditor({ start, end });
  };
  cols.addEventListener('pointermove', move);
  cols.addEventListener('pointerup', up);
  cols.addEventListener('pointercancel', up);
}
const hhmm = m => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/* ------------------------------------------------- taking things off the calendar */
// While something on the calendar is dragged, a drop zone appears. Drop a task
// there to clear its date (it stays in your tasks), or a time block / event to
// delete it. Right-click (long-press on a phone) gives the same choices.
let dragKind = null; // 'due' (a task on the calendar), 'tray' (a task not on it yet), 'event'
let outEl = null;
const outZone = () => outEl;
function showOut(on) { const z = outZone(); if (z) { z.hidden = !on; z.classList.remove('hot'); } }
const overOut = (x, y) => !!document.elementFromPoint(x, y)?.closest('.cal-out');

function withUndo(msg, fn, ic = 'calendar') {
  const snap = store.snapshot();
  fn();
  toast(msg, { icon: ic, action: { label: 'Undo', fn: () => store.restore(snap) } });
}
function takeTaskOff(id) {
  const t = M.task(id);
  if (!t?.due) return;
  withUndo(`“${t.title}” is off the calendar. It’s still in your tasks.`, () => M.updateTask(id, { due: null, dueTime: null }));
}
function removeEvent(inst) {
  const ev = inst.ev;
  if (ev.readonly) { toast(ev.ms || ev.g ? 'Only the organiser can remove this meeting.' : 'Subscribed calendars are read-only. You can hide the whole calendar instead.', { icon: 'info' }); return; }
  if (ev.rrule) { toast('This one repeats. Open it to delete the series.', { icon: 'info', action: { label: 'Open', fn: () => openEventEditor({ inst }) } }); return; }
  withUndo(ev.taskId ? `Removed the time block for “${ev.title}”` : `Deleted “${ev.title}”`, () => M.deleteEvent(ev.id), 'trash');
}

/** The right-click / long-press menu for anything on the calendar. */
function itemMenu(el, at) {
  if (el.dataset.diary) {
    const d = (store.state.diary || []).find(x => x.id === el.dataset.diary);
    if (!d) return;
    menu(at, [
      { label: 'Open diary entry', icon: 'book', fn: () => openDiaryEditor({ id: d.id }) },
      d.time ? { label: 'Make it all day', icon: 'calendar', fn: () => M.saveDiary({ id: d.id, time: null, end: null }) } : null,
      '-',
      { label: 'Delete entry', icon: 'trash', danger: true, fn: () => withUndo('Diary entry deleted', () => M.deleteDiary(d.id), 'trash') },
    ]);
    return;
  }
  const taskId = el.dataset.task;
  if (taskId) {
    const t = M.task(taskId);
    if (!t) return;
    menu(at, [
      { label: 'Open task', icon: 'edit', fn: () => openTask(taskId) },
      !M.isDone(t) ? { label: 'Mark complete', icon: 'check', fn: () => completeWithFx(taskId) } : null,
      t.dueTime ? { label: 'Make it all day', icon: 'calendar', fn: () => M.updateTask(taskId, { dueTime: null }) } : null,
      t.due ? '-' : null,
      t.due ? { label: 'Take off the calendar', icon: 'x', danger: true, fn: () => takeTaskOff(taskId) } : null,
    ]);
    return;
  }
  const inst = instMap.get(el.dataset.key);
  if (!inst) return;
  const ev = inst.ev, removable = !ev.readonly && !ev.rrule;
  menu(at, [
    { label: ev.readonly ? 'Details' : 'Open event', icon: 'edit', fn: () => openEventEditor({ inst }) },
    ev.taskId && M.task(ev.taskId) ? { label: 'Open the task', icon: 'check-circle', fn: () => openTask(ev.taskId) } : null,
    removable ? '-' : null,
    removable ? { label: ev.taskId ? 'Remove time block' : 'Delete event', icon: 'trash', danger: true, fn: () => removeEvent(inst) } : null,
  ]);
}
const ITEM = '.chip-ev, .ev:not(.ghost), .ag-ev, .task-ev, .yp-row, .yr-hl';
function onContext(e) {
  const el = e.target.closest(ITEM);
  if (!el || !el.matches('[data-task], [data-key], [data-diary]')) return;
  e.preventDefault();
  itemMenu(el, { x: e.clientX, y: e.clientY });
}
// Phones have no right-click: a long press opens the same menu.
let pressT = 0, suppressClickUntil = 0;
function onPressStart(e) {
  if (e.pointerType !== 'touch') return;
  const el = e.target.closest(ITEM);
  if (!el || !el.matches('[data-task], [data-key], [data-diary]')) return;
  const x = e.clientX, y = e.clientY;
  clearTimeout(pressT);
  const off = () => { removeEventListener('pointermove', cancel, true); removeEventListener('pointerup', cancel, true); removeEventListener('pointercancel', cancel, true); };
  const cancel = ev => { if (ev.type !== 'pointermove' || Math.hypot(ev.clientX - x, ev.clientY - y) > 8) { clearTimeout(pressT); off(); } };
  addEventListener('pointermove', cancel, true); addEventListener('pointerup', cancel, true); addEventListener('pointercancel', cancel, true);
  pressT = setTimeout(() => { off(); suppressClickUntil = Date.now() + 800; navigator.vibrate?.(10); itemMenu(el, { x, y: y + 10 }); }, 550);
}

/* HTML5 drag & drop: tasks from the tray, tasks and chips already on the calendar */
function onDragStart(e) {
  const chip = e.target.closest('.chip-ev[data-key]');
  if (chip) { e.dataTransfer.setData('text/x-event', chip.dataset.key); e.dataTransfer.effectAllowed = 'move'; dragKind = 'event'; showOut(true); return; }
  const tk = e.target.closest('[data-task]');
  if (tk) {
    e.dataTransfer.setData('text/x-task', tk.dataset.task); e.dataTransfer.effectAllowed = 'move';
    dragKind = tk.closest('.tray') ? 'tray' : 'due';
    if (dragKind === 'due') showOut(true);
  }
}
function onDragEnd() { dragKind = null; showOut(false); dropGhost?.remove(); dropGhost = null; }

let dropGhost = null;
function onDragOver(e) {
  const types = e.dataTransfer.types;
  const isTask = types.includes('text/x-task'), isEv = types.includes('text/x-event');
  if (!isTask && !isEv) return;
  if (e.target.closest('.cal-out')) {
    if (dragKind && dragKind !== 'tray') { e.preventDefault(); outZone().classList.add('hot'); }
    return;
  }
  const col = e.target.closest('.wk-col');
  const cell = e.target.closest('.mo-cell, .wk-ad');
  if (col && isTask) {
    e.preventDefault();
    const t = M.task(draggingTask);
    const mins = Math.floor((((e.clientY - col.getBoundingClientRect().top) / HOUR_H) * 60) / 15) * 15;
    const due = dragKind === 'due'; // moving a task's due time, not reserving time for it
    const dur = due ? 30 : t ? M.remainingMinutes(t) * M.estimateFactor().factor : 60;
    if (!dropGhost) dropGhost = h(`<div class="ev ghost drop"><div class="ev-t"></div><div class="ev-s"></div></div>`);
    if (dropGhost.parentElement !== col) col.append(dropGhost);
    dropGhost.style.top = (mins / 60) * HOUR_H + 'px';
    dropGhost.style.height = (Math.round(dur / 15) * 15 / 60) * HOUR_H - 2 + 'px';
    dropGhost.querySelector('.ev-t').textContent = t?.title || 'Task';
    dropGhost.querySelector('.ev-s').textContent = (due ? 'Due ' : '') + fmtTime(combine(col.dataset.date, hhmm(mins)));
    dropGhost.dataset.mins = mins;
    return;
  }
  if (cell) { e.preventDefault(); $$('.drop-hl', root).forEach(x => x !== cell && x.classList.remove('drop-hl')); cell.classList.add('drop-hl'); }
}
function onDragLeave(e) {
  const z = e.target.closest?.('.cal-out');
  if (z && !z.contains(e.relatedTarget)) z.classList.remove('hot');
  const col = e.target.closest('.wk-col');
  if (dropGhost && col && !col.contains(e.relatedTarget)) { dropGhost.remove(); dropGhost = null; }
  const cell = e.target.closest('.mo-cell, .wk-ad');
  if (cell && !cell.contains(e.relatedTarget)) cell.classList.remove('drop-hl');
}
function onDrop(e) {
  const col = e.target.closest('.wk-col');
  const cell = e.target.closest('.mo-cell, .wk-ad');
  const taskId = e.dataTransfer.getData('text/x-task');
  const evKey = e.dataTransfer.getData('text/x-event');
  const kind = dragKind;
  $$('.drop-hl', root).forEach(x => x.classList.remove('drop-hl'));
  if (e.target.closest('.cal-out')) {
    e.preventDefault();
    onDragEnd();
    if (taskId && kind === 'due') takeTaskOff(taskId);
    else if (evKey) { const inst = instMap.get(evKey); if (inst) removeEvent(inst); }
    return;
  }
  if (col && taskId) {
    e.preventDefault();
    const mins = +(dropGhost?.dataset.mins || 540);
    dropGhost?.remove(); dropGhost = null;
    if (kind === 'due') { // a task already on the calendar: move its due time
      M.updateTask(taskId, { due: col.dataset.date, dueTime: hhmm(mins) });
      toast(`Due ${relDayLower(col.dataset.date)} at ${fmtTime(combine(col.dataset.date, hhmm(mins)))}`, { type: 'success', icon: 'calendar' });
      return;
    }
    const start = pdate(col.dataset.date); start.setMinutes(mins);
    const res = M.blockTask(taskId, { start });
    if (res) toast(`Time-blocked “${M.task(taskId).title}”`, { type: 'success', icon: 'calendar-plus' });
    return;
  }
  if (cell && taskId) {
    e.preventDefault();
    const allDayRow = cell.classList.contains('wk-ad'); // dropped in the all-day row: no time any more
    M.updateTask(taskId, allDayRow ? { due: cell.dataset.date, dueTime: null } : { due: cell.dataset.date });
    toast(`Due ${relDayLower(cell.dataset.date)}${allDayRow ? ', all day' : ''}`, { type: 'success', icon: 'calendar' });
    return;
  }
  if (cell && evKey) {
    e.preventDefault();
    const inst = instMap.get(evKey);
    if (!inst || inst.ev.readonly || inst.ev.rrule) return;
    const dd = diffDays(startOfDay(inst.start), pdate(cell.dataset.date));
    if (!dd) return;
    if (inst.ev.allDay) M.saveEvent({ ...inst.ev, start: addDaysStr(inst.ev.start, dd), end: addDaysStr(inst.ev.end || inst.ev.start, dd) });
    else M.saveEvent({ ...inst.ev, start: addDays(inst.start, dd).toISOString(), end: addDays(inst.end, dd).toISOString() });
  }
}