// Calendar page: Outlook-style Day / Work week / Week / Month / Agenda views,
// drag to create / move / resize, drop tasks to time-block, ICS subscriptions.
import { store } from '../store.js';
import * as M from '../model.js';
import { $, $$, h, esc, clamp, dstr, pdate, addDays, addDaysStr, startOfDay, startOfWeek, startOfMonth, sameDay, fmt, fmtTime, fmtHour, fmtDur, minutesOfDay, combine, today, relDay, relDayLower, diffDays } from '../util.js';
import { icon } from '../icons.js';
import { menu, modal, toast, promptDialog, confirmDialog, swatchesHTML, bindSwatches } from '../ui.js';
import { openEventEditor } from '../eventeditor.js';
import { openTask } from '../panel.js';
import { completeWithFx } from '../taskrow.js';
import { syncAll, syncFeed, addSubscription } from '../feeds.js';
import { syncNow as msSyncNow, disableCalendar } from '../mssync.js';
import { gSyncNow, disableCalendar as disableGoogleCalendar } from '../gsync.js';

const HOUR_H = 48;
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

const VIEWS = { day: 'Day', workweek: 'Work week', week: 'Week', month: 'Month', agenda: 'Agenda' };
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
    case 'agenda': return { from: anchor, days: 30 };
    default: return { from: startOfWeek(anchor, ws), days: 7 };
  }
}

export function gotoDate(d) {
  anchor = startOfDay(d);
  miniMonth = startOfMonth(anchor);
  if (view() === 'month' || view() === 'agenda') saveView('day');
  if (location.hash.startsWith('#/calendar') && root?.isConnected) render();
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
        <button class="btn btn-ghost" data-act="tasks" data-tip="Show tasks with due dates">${icon('check-circle', 16)}Tasks</button>
        <button class="icon-btn" data-act="sync" data-tip="Sync subscribed calendars">${icon('refresh', 18)}</button>
        <button class="btn btn-primary" data-act="new">${icon('plus', 16)}New event</button>
      </div>
    </header>
    <div class="cal-layout">
      <aside class="cal-side">
        <section class="card mini-cal"></section>
        <section class="card cal-list"></section>
        <section class="card tray"><h4>${icon('target', 15)}Time-block a task</h4><p class="muted small">Drag onto the calendar to reserve time for it.</p><div class="tray-list"></div></section>
      </aside>
      <section class="cal-main card"></section>
    </div>`;
    root.addEventListener('click', onClick);
    root.addEventListener('pointerdown', onPointerDown);
    root.addEventListener('dragover', onDragOver);
    root.addEventListener('dragleave', onDragLeave);
    root.addEventListener('drop', onDrop);
    root.addEventListener('dragstart', onDragStart);
    render(true);
  },
  update(meta = {}) { if (root?.isConnected) render(false, meta); },
  tick() {
    if (!root?.isConnected) return;
    const line = root.querySelector('.now-line');
    if (line) line.style.top = (minutesOfDay(new Date()) / 60) * HOUR_H + 'px';
  },
  onKey(e) {
    const k = e.key.toLowerCase();
    if (k === 't') { anchor = startOfDay(new Date()); render(true); return true; }
    if (e.key === 'ArrowLeft') { step(-1); return true; }
    if (e.key === 'ArrowRight') { step(1); return true; }
    const map = { d: 'day', w: 'week', m: 'month', a: 'agenda', x: 'workweek' };
    if (map[k]) { setView(map[k]); return true; }
    return false;
  },
};

function setView(v) { saveView(v); render(true); }
function step(dir) {
  const v = view();
  anchor = v === 'month' ? new Date(anchor.getFullYear(), anchor.getMonth() + dir, 1) : addDays(anchor, dir * (v === 'day' ? 1 : v === 'agenda' ? 30 : 7));
  miniMonth = startOfMonth(anchor);
  render(true);
}

function render(resetScroll = false) {
  const { from, days } = range();
  const v = view();
  const to = addDays(from, days);
  $$('[data-role="view"] button', root).forEach(b => b.classList.toggle('on', b.dataset.view === v));
  $('[data-act="tasks"]', root).classList.toggle('on', store.state.settings.showTasksInCalendar);
  const title = $('.cal-title', root), sub = $('.cal-sub', root);
  if (v === 'day') { title.textContent = fmt(anchor, { weekday: 'long', day: 'numeric', month: 'long' }); sub.textContent = relDay(dstr(anchor)) === 'Today' ? 'Today' : fmt(anchor, { year: 'numeric' }); }
  else if (v === 'month') { title.textContent = fmt(anchor, { month: 'long', year: 'numeric' }); sub.textContent = ''; }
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
  if (v === 'month') renderMonth(main, from);
  else if (v === 'agenda') renderAgenda(main, from, to);
  else {
    renderWeek(main, from, days);
    const sc = main.querySelector('.wk-scroll');
    if (resetScroll || prevScroll == null) {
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
  $('.mini-cal', root).innerHTML = `<div class="mc-h"><b>${fmt(miniMonth, { month: 'long', year: 'numeric' })}</b><button class="icon-btn xs" data-act="mprev">${icon('chev-l', 14)}</button><button class="icon-btn xs" data-act="mnext">${icon('chev-r', 14)}</button></div>
    <div class="mc-grid">${heads.map(x => `<span>${x}</span>`).join('')}${cells}</div>`;
}

function renderCalList() {
  const cals = store.state.calendars;
  $('.cal-list', root).innerHTML = `<div class="cl-h"><h4>Calendars</h4><button class="icon-btn xs" data-act="addcal" data-tip="Add calendar">${icon('plus', 15)}</button></div>
    ${cals.map(c => {
      const feed = store.state.feeds[c.id];
      return `<label class="cl-row" style="--c:${c.color}">
        <input type="checkbox" class="cb-color" data-vis="${c.id}" ${c.visible !== false ? 'checked' : ''}>
        <span class="cl-name">${esc(c.name)}</span>
        ${c.type === 'ics' ? `<span class="cl-badge ${feed?.error ? 'err' : ''}" data-tip="${feed?.error ? esc(feed.error) : feed?.syncedAt ? 'Synced ' + fmt(new Date(feed.syncedAt), { hour: 'numeric', minute: '2-digit', day: 'numeric', month: 'short' }) : 'Not synced yet'}">${icon(feed?.error ? 'alert' : 'link', 12)}</span>` : ''}
        ${c.type === 'outlook' ? `<span class="cl-badge ms ${c.msGone ? 'err' : ''}" data-tip="${c.msGone ? 'No longer available in Outlook' : c.canEdit === false ? 'Outlook · read-only' : 'Two-way with Outlook'}">${icon(c.msGone ? 'alert' : 'cloud-sync', 12)}</span>` : ''}
        ${c.type === 'google' ? `<span class="cl-badge gg ${c.gGone ? 'err' : ''}" data-tip="${c.gGone ? 'No longer available in Google Calendar' : c.canEdit === false ? 'Google · read-only' : 'Two-way with Google Calendar'}">${icon(c.gGone ? 'alert' : 'cloud-sync', 12)}</span>` : ''}
        <button class="icon-btn xs cl-more" data-calmenu="${c.id}">${icon('more', 14)}</button>
      </label>`;
    }).join('')}`;
}

function renderTray() {
  const blocked = new Set(store.state.events.filter(e => e.taskId && new Date(e.end || e.start) >= startOfDay(new Date())).map(e => e.taskId));
  const tasks = store.state.tasks.filter(t => !M.isDone(t) && !blocked.has(t.id) && (M.inMyDay(t) || (t.due && M.daysUntilDue(t) <= 7) || t.priority >= 3))
    .sort((a, b) => M.smartScore(b) - M.smartScore(a)).slice(0, 10);
  $('.tray-list', root).innerHTML = tasks.length ? tasks.map(t => `<div class="tray-task" draggable="true" data-task="${t.id}" style="--c:${M.listColor(t)};--pc:${M.PRIO[t.priority].color}">
      <i class="pdot"></i><span>${esc(t.title)}</span><small>${fmtDur(M.remainingMinutes(t) * 60)}</small></div>`).join('')
    : '<p class="muted small">Everything important already has time reserved. 🎉</p>';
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
  return out.map(sg => ({ ...sg, top: ((sg.s - ds) / 36e5) * HOUR_H, height: Math.max(20, ((sg.e - sg.s) / 36e5) * HOUR_H - 2) }));
}

function evHTML(sg) {
  const i = sg.i, ev = i.ev;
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
  return `<div class="chip-ev task ${M.isOverdue(t) ? 'over' : ''}" data-task="${t.id}" draggable="true" style="--c:${M.PRIO[t.priority].color}"><button class="mini-check" data-check="${t.id}">${icon('check', 9)}</button><span class="cx">${esc(t.title)}</span></div>`;
}

function renderWeek(main, from, days) {
  const st = store.state.settings;
  const dates = Array.from({ length: days }, (_, i) => addDays(from, i));
  const to = addDays(from, days);
  const insts = M.eventInstances(from, to);
  instMap = new Map(insts.map(i => [i.key, i]));
  const tasks = st.showTasksInCalendar ? store.state.tasks.filter(t => t.due && !M.isDone(t) && t.due >= dstr(from) && t.due < dstr(to)) : [];
  const now = new Date();
  const head = dates.map(d => `<div class="wk-dh ${sameDay(d, now) ? 'today' : ''}" data-goto="${dstr(d)}"><span>${fmt(d, { weekday: 'short' })}</span><b>${d.getDate()}</b></div>`).join('');
  const allday = dates.map(d => {
    const ds = dstr(d), nd = addDays(d, 1);
    const evs = insts.filter(i => i.allDay && i.start < nd && i.end > d);
    const tks = tasks.filter(t => t.due === ds && !t.dueTime);
    return `<div class="wk-ad" data-date="${ds}">${evs.map(i => chipHTML(i)).join('')}${tks.map(taskChipHTML).join('')}</div>`;
  }).join('');
  const hours = Array.from({ length: 23 }, (_, k) => { const d = new Date(); d.setHours(k + 1, 0, 0, 0); return `<div class="wk-hr" style="top:${(k + 1) * HOUR_H}px"><span>${fmtHour(d)}</span></div>`; }).join('');
  const cols = dates.map(d => {
    const ds = dstr(d);
    const timed = insts.filter(i => !i.allDay);
    const segs = layoutDay(d, timed);
    const tks = tasks.filter(t => t.due === ds && t.dueTime).map(t => {
      const [hh, mm] = t.dueTime.split(':').map(Number);
      return `<div class="ev task-ev" data-task="${t.id}" style="top:${((hh * 60 + mm) / 60) * HOUR_H}px;--c:${M.PRIO[t.priority].color}"><button class="mini-check" data-check="${t.id}">${icon('check', 9)}</button><span>${esc(t.title)}</span></div>`;
    }).join('');
    const isToday = sameDay(d, now);
    return `<div class="wk-col ${isToday ? 'today' : ''} ${d.getDay() % 6 === 0 ? 'wkend' : ''}" data-date="${ds}">${segs.map(evHTML).join('')}${tks}${isToday ? `<div class="now-line" style="top:${(minutesOfDay(now) / 60) * HOUR_H}px"><i></i></div>` : ''}</div>`;
  }).join('');
  main.innerHTML = `<div class="wk" style="--cols:${days};--hh:${HOUR_H}px;--ds:${st.dayStart * HOUR_H}px;--de:${st.dayEnd * HOUR_H}px">
    <div class="wk-head"><div class="wk-gut"></div>${head}</div>
    <div class="wk-allday"><div class="wk-gut">all day</div>${allday}</div>
    <div class="wk-scroll"><div class="wk-body" style="height:${24 * HOUR_H}px"><div class="wk-hours">${hours}</div><div class="wk-cols">${cols}</div></div></div>
  </div>`;
}

/* -------------------------------------------------------------- month */
function renderMonth(main, from) {
  const to = addDays(from, 42);
  const insts = M.eventInstances(from, to);
  instMap = new Map(insts.map(i => [i.key, i]));
  const st = store.state.settings;
  const tasks = st.showTasksInCalendar ? store.state.tasks.filter(t => t.due && !M.isDone(t)) : [];
  const heads = Array.from({ length: 7 }, (_, i) => `<div>${fmt(addDays(from, i), { weekday: 'short' })}</div>`).join('');
  let cells = '';
  for (let k = 0; k < 42; k++) {
    const d = addDays(from, k), ds = dstr(d), nd = addDays(d, 1);
    const dayEvs = insts.filter(i => i.start < nd && i.end > d).sort((a, b) => (b.allDay - a.allDay) || a.start - b.start);
    const dayTasks = tasks.filter(t => t.due === ds);
    const chips = [...dayEvs.map(i => chipHTML(i, { time: true })), ...dayTasks.map(taskChipHTML)];
    const max = 3;
    cells += `<div class="mo-cell ${d.getMonth() !== anchor.getMonth() ? 'other' : ''} ${ds === today() ? 'today' : ''} ${d.getDay() % 6 === 0 ? 'wkend' : ''}" data-date="${ds}" style="--i:${k}">
      <div class="mo-num"><button data-goto="${ds}">${d.getDate() === 1 ? fmt(d, { month: 'short' }) + ' ' : ''}${d.getDate()}</button></div>
      <div class="mo-evs">${chips.slice(0, max).join('')}</div>
      ${chips.length > max ? `<button class="mo-more" data-goto="${ds}">+${chips.length - max} more</button>` : ''}</div>`;
  }
  main.innerHTML = `<div class="mo"><div class="mo-head">${heads}</div><div class="mo-grid">${cells}</div></div>`;
}

/* ------------------------------------------------------------- agenda */
function renderAgenda(main, from, to) {
  const insts = M.eventInstances(from, to);
  instMap = new Map(insts.map(i => [i.key, i]));
  const tasks = store.state.settings.showTasksInCalendar ? store.state.tasks.filter(t => t.due && !M.isDone(t)) : [];
  let html = '', n = 0;
  for (let d = new Date(from); d < to; d = addDays(d, 1)) {
    const ds = dstr(d), nd = addDays(d, 1);
    const evs = insts.filter(i => i.start < nd && i.end > d);
    const tks = tasks.filter(t => t.due === ds);
    if (!evs.length && !tks.length) continue;
    html += `<div class="ag-day" style="--i:${n++}"><div class="ag-date ${ds === today() ? 'today' : ''}"><b>${d.getDate()}</b><span>${fmt(d, { weekday: 'short' })}<br>${fmt(d, { month: 'short' })}</span></div><div class="ag-items">
      ${evs.map(i => `<div class="ag-ev" data-key="${esc(i.key)}" style="--c:${M.eventColor(i)}"><span class="ag-t">${i.allDay ? 'All day' : `${fmtTime(i.start)}<small>${fmtTime(i.end)}</small>`}</span><i></i><div><b>${esc(i.ev.title)}</b>${i.ev.location ? `<span>${icon('pin', 12)}${esc(i.ev.location)}</span>` : ''}</div></div>`).join('')}
      ${tks.map(t => `<div class="ag-ev task" data-task="${t.id}" style="--c:${M.PRIO[t.priority].color}"><span class="ag-t">${t.dueTime ? fmtTime(combine(t.due, t.dueTime)) : 'Due'}</span><i></i><div><b>${esc(t.title)}</b><span>${esc(M.list(t.listId)?.name || '')}</span></div></div>`).join('')}
    </div></div>`;
  }
  main.innerHTML = `<div class="agenda">${html || `<div class="empty"><div class="empty-art">${icon('calendar', 34)}</div><h3>Nothing in the next 30 days</h3><p>Enjoy the open space — or plan something.</p></div>`}</div>`;
}

/* --------------------------------------------------------- interactions */
function onClick(e) {
  const t = e.target;
  const chk = t.closest('[data-check]');
  if (chk) { e.stopPropagation(); completeWithFx(chk.dataset.check, null, chk); return; }
  const go = t.closest('[data-goto]');
  if (go) { anchor = pdate(go.dataset.goto); if (view() === 'month' || t.closest('.wk-dh, .mo-num, .mo-more')) { saveView('day'); } render(true); return; }
  const vb = t.closest('[data-view]');
  if (vb) { setView(vb.dataset.view); return; }
  const taskEl = t.closest('[data-task]');
  if (taskEl && !t.closest('.wk-cols') || (taskEl && taskEl.classList.contains('task-ev'))) { openTask(taskEl.dataset.task); return; }
  const chip = t.closest('.chip-ev[data-key], .ag-ev[data-key]');
  if (chip) { const inst = instMap.get(chip.dataset.key); if (inst) openEventEditor({ inst }); return; }
  const vis = t.closest('[data-vis]');
  if (vis) { store.update(s => { const c = s.calendars.find(x => x.id === vis.dataset.vis); c.visible = vis.checked; }); return; }
  const cm = t.closest('[data-calmenu]');
  if (cm) { e.preventDefault(); calMenu(cm, cm.dataset.calmenu); return; }
  const cell = t.closest('.mo-cell');
  if (cell && !t.closest('.chip-ev, button')) { openEventEditor({ start: combine(cell.dataset.date, '09:00'), end: combine(cell.dataset.date, '10:00') }); return; }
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
    case 'sync': b.classList.add('spin'); syncAll().finally(() => b.classList.remove('spin')); break;
    case 'new': openEventEditor({ start: nextSlot(), end: new Date(nextSlot().getTime() + 3600e3) }); break;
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
  if (!cols || !colEl || e.target.closest('.task-ev, [data-check]')) return;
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
      moved = true;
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
    const up = () => {
      cols.removeEventListener('pointermove', move);
      cols.removeEventListener('pointerup', up);
      cols.removeEventListener('pointercancel', up);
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

/* HTML5 drag & drop: tasks from tray/lists, chips between month cells */
function onDragStart(e) {
  const chip = e.target.closest('.chip-ev[data-key]');
  if (chip) { e.dataTransfer.setData('text/x-event', chip.dataset.key); e.dataTransfer.effectAllowed = 'move'; return; }
  const tk = e.target.closest('[data-task]');
  if (tk) { e.dataTransfer.setData('text/x-task', tk.dataset.task); e.dataTransfer.effectAllowed = 'move'; }
}

let dropGhost = null;
function onDragOver(e) {
  const types = e.dataTransfer.types;
  const isTask = types.includes('text/x-task'), isEv = types.includes('text/x-event');
  if (!isTask && !isEv) return;
  const col = e.target.closest('.wk-col');
  const cell = e.target.closest('.mo-cell, .wk-ad');
  if (col && isTask) {
    e.preventDefault();
    const t = M.task(draggingTask);
    const mins = Math.floor((((e.clientY - col.getBoundingClientRect().top) / HOUR_H) * 60) / 15) * 15;
    const dur = t ? M.remainingMinutes(t) * M.estimateFactor().factor : 60;
    if (!dropGhost) dropGhost = h(`<div class="ev ghost drop"><div class="ev-t"></div><div class="ev-s"></div></div>`);
    if (dropGhost.parentElement !== col) col.append(dropGhost);
    dropGhost.style.top = (mins / 60) * HOUR_H + 'px';
    dropGhost.style.height = (Math.round(dur / 15) * 15 / 60) * HOUR_H - 2 + 'px';
    dropGhost.querySelector('.ev-t').textContent = t?.title || 'Task';
    dropGhost.querySelector('.ev-s').textContent = fmtTime(combine(col.dataset.date, hhmm(mins)));
    dropGhost.dataset.mins = mins;
    return;
  }
  if (cell) { e.preventDefault(); $$('.drop-hl', root).forEach(x => x !== cell && x.classList.remove('drop-hl')); cell.classList.add('drop-hl'); }
}
function onDragLeave(e) {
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
  $$('.drop-hl', root).forEach(x => x.classList.remove('drop-hl'));
  if (col && taskId) {
    e.preventDefault();
    const mins = +(dropGhost?.dataset.mins || 540);
    dropGhost?.remove(); dropGhost = null;
    const start = pdate(col.dataset.date); start.setMinutes(mins);
    const res = M.blockTask(taskId, { start });
    if (res) toast(`Time-blocked “${M.task(taskId).title}”`, { type: 'success', icon: 'calendar-plus' });
    return;
  }
  if (cell && taskId) { e.preventDefault(); M.updateTask(taskId, { due: cell.dataset.date }); toast(`Due ${relDayLower(cell.dataset.date)}`, { type: 'success', icon: 'calendar' }); return; }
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
