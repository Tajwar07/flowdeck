// Shared task row rendering + behaviour (used by lists, board, matrix, dashboard).
import { store } from './store.js';
import * as M from './model.js';
import { on, esc, today, relDay, relDayLower, fmtTimeStr, fmtDur, clock, addDaysStr, pop, motionOK, fmtTime, dstr } from './util.js';
import { icon } from './icons.js';
import { toast, menu, confetti, confirmDialog } from './ui.js';
import { chime } from './audio.js';
import { openTask, panelTaskId } from './panel.js';
import { urgencyRGB, URGENCY_LEVELS } from './urgency.js';

/** Urgency glow attributes for an element showing task t (empty when off or calm). */
export function urgencyAttrs(t) {
  if (!store.state.settings.urgencyGlow || M.isDone(t)) return { attr: '', style: '' };
  const u = M.urgency(t);
  if (u.value < 0.02 && !u.overdue) return { attr: '', style: '' };
  const v = Math.round(u.value * 50) / 50; // 2% steps: rows don't redraw every second
  return { attr: `data-urg="${u.level}"`, style: `--urg:${v};--urg-c:${urgencyRGB(v, u.overdue)};` };
}

/** Re-apply urgency glow to visible tasks (urgency changes as time passes). */
export function refreshUrgency(root = document) {
  for (const el of root.querySelectorAll('.task[data-id], [data-urg-task]')) {
    const t = M.task(el.dataset.id || el.dataset.urgTask);
    if (!t) continue;
    const on = store.state.settings.urgencyGlow && !M.isDone(t);
    const u = on ? M.urgency(t) : null;
    if (!u || (u.value < 0.02 && !u.overdue)) { el.removeAttribute('data-urg'); el.style.removeProperty('--urg'); continue; }
    const v = Math.round(u.value * 50) / 50;
    el.dataset.urg = u.level;
    el.style.setProperty('--urg', v);
    el.style.setProperty('--urg-c', urgencyRGB(v, u.overdue));
    const chip = el.querySelector('.urg-chip b');
    if (chip) chip.textContent = u.overdue ? 'Overdue' : Math.round(u.value * 100) + '%';
  }
}

export function taskRowHTML(t, { showList = false, card = false, draggable = true, compact = false, depth = 0, hasKids = false, collapsed = false, nested = false } = {}) {
  const done = M.isDone(t), od = M.isOverdue(t), running = !!t.timerStartedAt, blocked = M.isBlocked(t);
  const meta = [];
  if (t.parentId && !nested) {
    const p = M.task(t.parentId);
    if (p) meta.push(`<span class="tm tm-parent" title="Part of ${esc(p.title)}">${icon('subtask', 12)}${esc(p.title.length > 28 ? p.title.slice(0, 27) + '…' : p.title)}</span>`);
  }
  const sub = M.subtaskCount(t);
  if (sub) meta.push(`<span class="tm tm-sub ${sub.done === sub.total ? 'all' : ''}" title="Subtasks done">${icon('layers', 12)}${sub.done}/${sub.total}</span>`);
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
  const ua = urgencyAttrs(t);
  if (ua.attr && !compact) {
    const u = M.urgency(t);
    if (u.overdue || u.value >= 0.3) meta.push(`<span class="tm urg-chip" title="Urgency: ${URGENCY_LEVELS[u.level]}">${icon('gauge', 12)}<b>${u.overdue ? 'Overdue' : Math.round(u.value * 100) + '%'}</b></span>`);
  }
  const prog = M.progress(t);
  return `<div class="task ${card ? 'card-task' : ''} ${done ? 'done' : ''} ${od ? 'overdue' : ''} ${running ? 'running' : ''} ${t.status === 'doing' && !done ? 'doing' : ''} ${panelTaskId() === t.id ? 'selected' : ''} ${depth ? 'sub' : ''}"
      data-id="${t.id}" draggable="${draggable}" ${ua.attr} style="--pc:${M.PRIO[t.priority]?.color || 'var(--p0)'};--lc:${M.listColor(t)};--depth:${depth};${ua.style}">
    ${hasKids ? `<button class="fold ${collapsed ? '' : 'open'}" data-act="fold" aria-label="${collapsed ? 'Show subtasks' : 'Hide subtasks'}">${icon('chev-r', 14)}</button>` : depth ? '<span class="fold-sp"></span>' : ''}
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
export async function completeWithFx(id, row, btn) {
  const t = M.task(id);
  if (!t) return;
  if (M.isDone(t)) { M.toggleDone(id); return; }
  const openSubs = M.descendants(id).filter(x => !M.isDone(x));
  if (openSubs.length && !(await confirmDialog(`“${t.title}” still has ${openSubs.length} open subtask${openSubs.length > 1 ? 's' : ''}. Complete ${openSubs.length > 1 ? 'them' : 'it'} too?`, { title: 'Complete the whole task?', ok: 'Complete all' }))) return;
  const st = store.state.settings;
  row?.classList.add('completing');
  if (btn && st.confetti) { const r = btn.getBoundingClientRect(); confetti(r.left + r.width / 2, r.top + r.height / 2, { count: openSubs.length ? 60 : 28, spread: 0.55 }); }
  if (st.sounds) chime('done');
  const snap = store.snapshot();
  setTimeout(() => {
    const res = openSubs.length ? (M.completeTree(id), {}) : M.toggleDone(id);
    toast(`Completed “${t.title}”${openSubs.length ? ` and ${openSubs.length} subtask${openSubs.length > 1 ? 's' : ''}` : ''}`, { type: 'success', action: { label: 'Undo', fn: () => store.restore(snap) } });
    if (res.next) toast(`Next one scheduled for ${relDayLower(res.next.due)}`, { icon: 'repeat' });
    const parent = t.parentId ? M.task(t.parentId) : null;
    if (parent && !M.isDone(parent) && M.children(parent.id).every(M.isDone)) {
      toast(`All subtasks of “${parent.title}” are done`, { type: 'success', icon: 'trophy', timeout: 7000, action: { label: 'Complete it', fn: () => completeWithFx(parent.id) } });
    }
    const my = M.tasksFor('myday');
    if (my.length >= 2 && my.every(M.isDone) && celebratedOn !== today()) {
      celebratedOn = today();
      if (st.confetti) confetti(innerWidth / 2, innerHeight / 3, { count: 180, spread: 1.4 });
      toast('My Day is clear. Brilliant work! 🎉', { type: 'success', icon: 'trophy', timeout: 6000 });
    }
  }, motionOK() ? 360 : 0);
}

export async function deleteWithUndo(id) {
  const t = M.task(id);
  if (!t) return;
  const n = M.descendants(id).length;
  if (n && !(await confirmDialog(`Delete “${t.title}” and its ${n} subtask${n > 1 ? 's' : ''}?`, { title: 'Delete head task?', ok: 'Delete all', danger: true }))) return;
  const snap = store.snapshot();
  M.deleteTask(id);
  toast(`Deleted “${t.title}”${n ? ` and ${n} subtask${n > 1 ? 's' : ''}` : ''}`, { action: { label: 'Undo', fn: () => store.restore(snap) } });
}

/** Pick a head task to place `id` under (or make it top-level). */
export function moveUnderMenu(id, at) {
  const t = M.task(id);
  if (!t) return;
  const options = store.state.tasks.filter(x => !M.isDone(x) && M.canParent(id, x.id) && x.id !== t.parentId)
    .sort((a, b) => (M.children(b.id).length - M.children(a.id).length) || a.title.localeCompare(b.title)).slice(0, 30);
  menu(at, [
    { header: 'Make it a subtask of…' },
    t.parentId ? { label: 'Nothing (top-level task)', icon: 'x', fn: () => M.updateTask(id, { parentId: null }) } : null,
    ...options.map(x => ({ label: (M.ancestors(x).length ? '↳ ' : '') + x.title, icon: M.children(x.id).length ? 'layers' : 'check-circle', fn: () => M.updateTask(id, { parentId: x.id }) })),
  ]);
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
    { label: 'Add a subtask…', icon: 'subtask', fn: () => import('./taskeditor.js').then(m => m.openTaskEditor({ parentId: id })) },
    { label: t.parentId ? 'Move to another head task…' : 'Make it a subtask of…', icon: 'layers', fn: () => moveUnderMenu(id, at) },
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
      else if (act === 'fold') M.updateTask(id, { collapsed: !M.task(id)?.collapsed }, { source: 'fold' });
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
