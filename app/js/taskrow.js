// Shared task row rendering + behaviour (used by lists, board, matrix, dashboard).
import { store } from './store.js';
import * as M from './model.js';
import { on, esc, today, relDay, relDayLower, fmtTimeStr, fmtDur, clock, addDaysStr, pop, motionOK, fmtTime, dstr } from './util.js';
import { icon } from './icons.js';
import { toast, menu, confetti } from './ui.js';
import { chime } from './audio.js';
import { openTask, panelTaskId } from './panel.js';

export function taskRowHTML(t, { showList = false, card = false, draggable = true, compact = false } = {}) {
  const done = M.isDone(t), od = M.isOverdue(t), running = !!t.timerStartedAt, blocked = M.isBlocked(t);
  const meta = [];
  if (showList) { const l = M.list(t.listId); if (l) meta.push(`<span class="tm tm-list" style="--c:${l.color}"><i class="dot"></i>${esc(l.name)}</span>`); }
  if (!compact && t.myDay === today()) meta.push(`<span class="tm">${icon('sun', 12)}My Day</span>`);
  if (t.steps.length) meta.push(`<span class="tm">${icon('list-checks', 12)}${t.steps.filter(s => s.done).length}/${t.steps.length}</span>`);
  if (t.due) meta.push(`<span class="tm due ${od ? 'over' : ''} ${t.due === today() && !od ? 'today' : ''}">${icon('calendar', 12)}${relDay(t.due)}${t.dueTime ? ' ' + fmtTimeStr(t.dueTime) : ''}</span>`);
  if (t.repeat) meta.push(`<span class="tm" title="Repeats ${t.repeat}">${icon('repeat', 12)}</span>`);
  if (t.reminder && !t.remindedAt) meta.push(`<span class="tm" title="Reminder">${icon('bell', 12)}</span>`);
  if (t.estimate || t.tracked) {
    const tr = M.tracked(t);
    meta.push(`<span class="tm ${t.estimate && tr / 60 > t.estimate ? 'warn' : ''}">${icon('clock', 12)}${tr >= 60 ? fmtDur(tr) + (t.estimate ? ' / ' : '') : ''}${t.estimate ? fmtDur(t.estimate * 60) : ''}</span>`);
  }
  if (blocked) meta.push(`<span class="tm warn">${icon('link', 12)}Blocked</span>`);
  if (t.notes && !compact) meta.push(`<span class="tm" title="Has notes">${icon('note', 12)}</span>`);
  for (const g of t.tags.slice(0, 3)) meta.push(`<span class="tag">#${esc(g)}</span>`);
  const prog = M.progress(t);
  return `<div class="task ${card ? 'card-task' : ''} ${done ? 'done' : ''} ${od ? 'overdue' : ''} ${running ? 'running' : ''} ${t.status === 'doing' && !done ? 'doing' : ''} ${panelTaskId() === t.id ? 'selected' : ''}"
      data-id="${t.id}" draggable="${draggable}" style="--pc:${M.PRIO[t.priority]?.color || 'var(--p0)'};--lc:${M.listColor(t)}">
    <button class="check" data-act="toggle" aria-label="${done ? 'Mark not done' : 'Complete'}">${icon('check', 13)}</button>
    <div class="task-main">
      <div class="task-title">${esc(t.title)}</div>
      ${meta.length ? `<div class="task-meta">${meta.join('')}</div>` : ''}
      ${card && prog > 0 && !done ? `<div class="mini-prog"><i style="width:${prog}%"></i></div>` : ''}
    </div>
    <div class="task-side">
      ${!done ? `<button class="timer-btn ${running ? 'on' : ''}" data-act="timer" data-tip="${running ? 'Stop timer' : 'Track time'}">${icon(running ? 'pause' : 'play', 12)}${running ? `<span data-live-task="${t.id}">${clock(M.tracked(t))}</span>` : ''}</button>` : ''}
      <button class="star ${t.important ? 'on' : ''}" data-act="star" aria-label="Important">${icon('star', 16)}</button>
    </div>
  </div>`;
}

let celebratedOn = '';
export function completeWithFx(id, row, btn) {
  const t = M.task(id);
  if (!t) return;
  if (M.isDone(t)) { M.toggleDone(id); return; }
  const st = store.state.settings;
  row?.classList.add('completing');
  if (btn && st.confetti) { const r = btn.getBoundingClientRect(); confetti(r.left + r.width / 2, r.top + r.height / 2, { count: 28, spread: 0.55 }); }
  if (st.sounds) chime('done');
  const snap = store.snapshot();
  setTimeout(() => {
    const res = M.toggleDone(id);
    toast(`Completed “${t.title}”`, { type: 'success', action: { label: 'Undo', fn: () => store.restore(snap) } });
    if (res.next) toast(`Next one scheduled for ${relDayLower(res.next.due)}`, { icon: 'repeat' });
    const my = M.tasksFor('myday');
    if (my.length >= 2 && my.every(M.isDone) && celebratedOn !== today()) {
      celebratedOn = today();
      if (st.confetti) confetti(innerWidth / 2, innerHeight / 3, { count: 180, spread: 1.4 });
      toast('My Day is clear. Brilliant work! 🎉', { type: 'success', icon: 'trophy', timeout: 6000 });
    }
  }, motionOK() ? 360 : 0);
}

export function deleteWithUndo(id) {
  const t = M.task(id);
  if (!t) return;
  const snap = store.snapshot();
  M.deleteTask(id);
  toast(`Deleted “${t.title}”`, { action: { label: 'Undo', fn: () => store.restore(snap) } });
}

export function timeBlock(id) {
  const res = M.blockTask(id);
  if (!res) { toast('No free slot found in the next 7 days within your working hours.', { type: 'warn' }); return; }
  const day = relDay(dstr(res.start));
  toast(`Blocked ${fmtTime(res.start)}–${fmtTime(res.end)} ${day.toLowerCase()}`, { type: 'success', icon: 'calendar-plus', action: { label: 'View', fn: () => { location.hash = '#/calendar'; } } });
}

export function focusOn(id) {
  store.update(s => { s.focus.taskId = id; });
  location.hash = '#/focus';
}

export function taskMenu(id, at) {
  const t = M.task(id);
  if (!t) return;
  const td = today();
  menu(at, [
    { label: t.myDay === td ? 'Remove from My Day' : 'Add to My Day', icon: 'sun', fn: () => M.updateTask(id, { myDay: t.myDay === td ? null : td }) },
    { label: t.important ? 'Remove importance' : 'Mark as important', icon: 'star', fn: () => M.updateTask(id, { important: !t.important }) },
    { label: M.isDone(t) ? 'Mark as not completed' : 'Mark as completed', icon: 'check-circle', fn: () => completeWithFx(id) },
    '-',
    { label: 'Due today', icon: 'calendar', fn: () => M.updateTask(id, { due: td }) },
    { label: 'Due tomorrow', icon: 'calendar', fn: () => M.updateTask(id, { due: addDaysStr(td, 1) }) },
    { label: 'Due next week', icon: 'calendar', fn: () => M.updateTask(id, { due: M.nextWeekStr() }) },
    t.due ? { label: 'Remove due date', icon: 'x', fn: () => M.updateTask(id, { due: null, dueTime: null }) } : null,
    { label: 'Set priority…', icon: 'flag', fn: () => menu(at, M.PRIO.slice().reverse().map(p => ({ label: p.name, swatch: p.color, active: t.priority === p.v, fn: () => M.updateTask(id, { priority: p.v }) }))) },
    { label: 'Move to list…', icon: 'folder', fn: () => menu(at, M.sortedLists().map(l => ({ label: l.name, emoji: l.icon, active: l.id === t.listId, fn: () => M.updateTask(id, { listId: l.id }) }))) },
    '-',
    { label: 'Focus on this', icon: 'timer', fn: () => focusOn(id) },
    { label: 'Time-block it', icon: 'calendar-plus', fn: () => timeBlock(id) },
    { label: 'Duplicate', icon: 'copy', fn: () => M.duplicateTask(id) },
    '-',
    { label: 'Delete task', icon: 'trash', danger: true, fn: () => deleteWithUndo(id) },
  ]);
}

/** Wire click / context-menu / drag behaviour for every .task inside root. */
export function bindTasks(root) {
  on(root, 'click', '.task', (e, row) => {
    const id = row.dataset.id;
    const b = e.target.closest('[data-act]');
    if (b && row.contains(b)) {
      e.stopPropagation();
      const act = b.dataset.act;
      if (act === 'toggle') completeWithFx(id, row, b);
      else if (act === 'star') { pop(b); M.updateTask(id, { important: !M.task(id)?.important }); }
      else if (act === 'timer') M.toggleTimer(id);
      return;
    }
    openTask(id);
  });
  on(root, 'contextmenu', '.task', (e, row) => { e.preventDefault(); taskMenu(row.dataset.id, { x: e.clientX, y: e.clientY }); });
  on(root, 'dragstart', '.task', (e, row) => {
    e.dataTransfer.setData('text/x-task', row.dataset.id);
    e.dataTransfer.setData('text/plain', M.task(row.dataset.id)?.title || '');
    e.dataTransfer.effectAllowed = 'move';
    requestAnimationFrame(() => row.classList.add('dragging'));
    document.body.classList.add('dragging-task');
  });
  on(root, 'dragend', '.task', (e, row) => { row.classList.remove('dragging'); document.body.classList.remove('dragging-task'); });
}
