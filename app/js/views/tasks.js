// Tasks page: smart lists + custom lists, in List / Board / Matrix layouts.
import { store } from '../store.js';
import * as M from '../model.js';
import { $, $$, esc, patchList, today, fmt, relDay, diffDays, pdate, addDays, dstr, motionOK, paint } from '../util.js';
import { icon } from '../icons.js';
import { menu, promptDialog, confirmDialog, toast, popover } from '../ui.js';
import { taskRowHTML, bindTasks } from '../taskrow.js';
import { quickAddHTML, attachQuickAdd } from '../quickadd.js';
import { openTask } from '../panel.js';
import { openPlanner } from '../planner.js';

let root, key, collapsedDone = true;

const EMPTY = {
  myday: ['sun', 'Focus on your day', 'Add tasks above, or let “Plan my day” suggest what matters.'],
  important: ['star', 'Nothing starred', 'Star a task to mark it as important.'],
  planned: ['calendar', 'Nothing planned', 'Tasks with due dates show up here, grouped by when they are due.'],
  all: ['layers', 'No tasks yet', 'Add your first task above.'],
  completed: ['trophy', 'Nothing completed yet', 'Finished tasks are collected here.'],
  list: ['list-checks', 'This list is empty', 'Type a task above and press Enter.'],
};

function meta() {
  if (M.SMART[key]) return { ...M.SMART[key], smart: true };
  const l = M.list(key);
  return l ? { name: l.name, emoji: l.icon, color: l.color, smart: false, system: l.system } : null;
}

function defaults() {
  if (key === 'myday') return { myDay: today() };
  if (key === 'important') return { important: true };
  if (key === 'planned') return { due: today() };
  if (M.SMART[key]) return {};
  return { listId: key };
}

export default {
  mount(host, params) {
    root = host;
    key = params[0] || 'myday';
    if (!M.SMART[key] && !M.list(key)) key = 'myday';
    const mt = meta();
    const prefs = M.listPrefs(key);
    const sub = key === 'myday' ? fmt(new Date(), { weekday: 'long', day: 'numeric', month: 'long' }) : '';
    root.innerHTML = `
      <header class="view-head" style="--c:${mt.color}">
        <div class="vh-title">
          <span class="vh-icon">${mt.emoji ? `<span class="emoji">${mt.emoji}</span>` : icon(mt.icon, 22)}</span>
          <div><h1 ${!mt.smart && !mt.system ? 'data-act="rename" title="Double-click to rename"' : ''}>${esc(mt.name)}</h1><p class="vh-sub">${sub ? esc(sub) + ' · ' : ''}<span class="vh-count"></span></p></div>
        </div>
        <div class="vh-actions">
          ${key === 'myday' ? `<button class="btn btn-ghost" data-act="suggest" aria-label="Suggestions">${icon('lightbulb', 16)}<span class="lbl">Suggestions</span></button><button class="btn btn-ghost" data-act="plan" aria-label="Plan my day">${icon('wand', 16)}<span class="lbl">Plan my day</span></button>` : ''}
          <div class="seg" data-role="mode">
            <button data-mode="list" class="${prefs.mode === 'list' ? 'on' : ''}" data-tip="List">${icon('list', 16)}</button>
            <button data-mode="board" class="${prefs.mode === 'board' ? 'on' : ''}" data-tip="Board">${icon('board', 16)}</button>
            <button data-mode="matrix" class="${prefs.mode === 'matrix' ? 'on' : ''}" data-tip="Priority matrix">${icon('grid', 16)}</button>
          </div>
          <button class="btn btn-ghost" data-act="sort">${icon('sort', 16)}<span class="lbl-sort"></span></button>
          <button class="btn btn-ghost" data-act="filter">${icon('filter', 16)}<span class="lbl-filter">Filter</span></button>
          ${!mt.smart ? `<button class="icon-btn" data-act="listmenu" aria-label="List options">${icon('more', 18)}</button>` : ''}
        </div>
      </header>
      ${key !== 'completed' ? quickAddHTML(innerWidth < 600 ? 'Add a task' : undefined) : ''}
      <div class="active-filters"></div>
      <div class="task-body"></div>`;

    if (key !== 'completed') attachQuickAdd($('.qa', root), { getDefaults: defaults, onCreate: id => {
      const el = root.querySelector(`.task[data-id="${id}"]`);
      el?.classList.add('flash');
    } });
    bindTasks(root);
    root.addEventListener('click', onClick);
    root.addEventListener('dblclick', e => { if (e.target.closest('[data-act="rename"]')) rename(); });
    this.update();
  },

  update() {
    if (!root || !root.isConnected) return;
    if (!M.SMART[key] && !M.list(key)) { location.hash = '#/tasks/myday'; return; }
    const prefs = M.listPrefs(key);
    $$('[data-role="mode"] button', root).forEach(b => b.classList.toggle('on', b.dataset.mode === prefs.mode));
    $('.lbl-sort', root).textContent = prefs.sort === 'manual' ? 'Sort' : M.SORT_NAMES[prefs.sort].split(' ')[0];
    $('.lbl-filter', root).textContent = prefs.prio || prefs.tag ? 'Filtered' : 'Filter';
    $('[data-act="filter"]', root).classList.toggle('on', !!(prefs.prio || prefs.tag));
    paint($('.active-filters', root), [
      prefs.prio ? `<button class="chip on" data-act="clear-prio">${icon('flag', 12)} ${M.PRIO[prefs.prio].name}+ ${icon('x', 11)}</button>` : '',
      prefs.tag ? `<button class="chip on" data-act="clear-tag">#${esc(prefs.tag)} ${icon('x', 11)}</button>` : '',
    ].join(''), { animate: true });

    let tasks = M.tasksFor(key);
    if (prefs.prio) tasks = tasks.filter(t => t.priority >= prefs.prio);
    if (prefs.tag) tasks = tasks.filter(t => t.tags.includes(prefs.tag));
    const open = M.sortTasks(tasks.filter(t => !M.isDone(t)), prefs.sort);
    const done = tasks.filter(M.isDone).sort((a, b) => (b.completedAt || 0) - (a.completedAt || 0));
    $('.vh-count', root).textContent = key === 'completed' ? `${done.length} completed` : `${open.length} open${done.length ? ` · ${done.length} done` : ''}`;
    const body = $('.task-body', root);
    const mode = key === 'completed' ? 'list' : prefs.mode;
    if (body.dataset.mode !== mode) { body.innerHTML = ''; body.dataset.mode = mode; }
    if (mode === 'board') return renderBoard(body, open, done);
    if (mode === 'matrix') return renderMatrix(body, open);
    renderList(body, open, done, prefs);
  },

  onKey(e) {
    if (e.key === '/' ) { e.preventDefault(); $('.qa-input', root)?.focus(); return true; }
    return false;
  },
};

/* ----------------------------------------------------------------- list */
function bucket(t) {
  if (!t.due) return ['z', 'No date'];
  const n = diffDays(new Date(), pdate(t.due));
  if (n < 0) return ['a', 'Overdue'];
  if (n === 0) return ['b', 'Today'];
  if (n === 1) return ['c', 'Tomorrow'];
  if (n < 7) return ['d', 'This week'];
  if (n < 14) return ['e', 'Next week'];
  return ['f', 'Later'];
}

/**
 * Put subtasks under their head task (in the current sort order). A subtask
 * whose head task isn't in this view shows on its own, with a "part of" label.
 */
export function nest(list) {
  const inView = new Set(list.map(t => t.id));
  const kids = new Map(), roots = [];
  for (const t of list) {
    if (t.parentId && inView.has(t.parentId) && t.parentId !== t.id) { if (!kids.has(t.parentId)) kids.set(t.parentId, []); kids.get(t.parentId).push(t); }
    else roots.push(t);
  }
  const out = [], seen = new Set();
  const walk = (t, depth) => {
    if (seen.has(t.id)) return;
    seen.add(t.id);
    const ch = kids.get(t.id) || [];
    out.push({ k: t.id, t, depth, hasKids: ch.length > 0 });
    if (!t.collapsed) for (const c of ch) walk(c, Math.min(depth + 1, 6));
  };
  for (const t of roots) walk(t, 0);
  for (const t of list) if (!seen.has(t.id) && !hiddenUnderCollapsed(t, inView)) walk(t, 0); // loops in bad data
  return out;
}
function hiddenUnderCollapsed(t, inView) {
  for (let p = t.parentId && M.task(t.parentId), n = 0; p && n < 20; p = p.parentId && M.task(p.parentId), n++) if (inView.has(p.id) && p.collapsed) return true;
  return false;
}

function renderList(body, open, done, prefs) {
  if (!body.querySelector('.tl')) body.innerHTML = '<div class="tl"></div><div class="empty-host"></div>';
  const items = [];
  if (key === 'completed') {
    let last = '';
    for (const t of done) {
      const d = dstr(new Date(t.completedAt || Date.now()));
      if (d !== last) { items.push({ k: 'h:' + d, header: relDay(d) }); last = d; }
      items.push({ k: t.id, t });
    }
  } else {
    if (key === 'planned' && prefs.sort === 'due') {
      let last = '';
      for (const t of open) {
        const [, label] = bucket(t);
        if (label !== last) { items.push({ k: 'h:' + label, header: label, over: label === 'Overdue' }); last = label; }
        items.push({ k: t.id, t });
      }
    } else for (const it of nest(open)) items.push(it);
    if (done.length) {
      items.push({ k: 'h:done', header: `Completed`, count: done.length, toggle: true });
      if (!collapsedDone) for (const t of done.slice(0, 150)) items.push({ k: t.id, t });
    }
  }
  const showList = !!M.SMART[key];
  const manual = prefs.sort === 'manual';
  patchList(body.querySelector('.tl'), items, {
    key: it => it.k,
    render: it => it.header
      ? `<div class="group-h ${it.toggle ? 'toggle' : ''} ${it.over ? 'over' : ''} ${it.toggle && !collapsedDone ? 'open' : ''}" ${it.toggle ? 'data-act="toggle-done"' : ''}>${it.toggle ? icon('chev-r', 14) : ''}<span>${esc(it.header)}</span>${it.count ? `<span class="count">${it.count}</span>` : ''}</div>`
      : taskRowHTML(it.t, { showList, draggable: true, depth: it.depth || 0, hasKids: !!it.hasKids, collapsed: !!it.t.collapsed, nested: (it.depth || 0) > 0 }),
  });
  const empty = body.querySelector('.empty-host');
  const e = EMPTY[M.SMART[key] ? key : 'list'];
  paint(empty, !open.length && key !== 'completed' || (key === 'completed' && !done.length)
    ? `<div class="empty"><div class="empty-art">${icon(e[0], 34)}</div><h3>${e[1]}</h3><p>${e[2]}</p>${key === 'myday' ? `<button class="btn btn-primary" data-act="plan">${icon('wand', 16)}Plan my day</button>` : ''}</div>`
    : '', { animate: !empty._html });
  enableReorder(body.querySelector('.tl'), manual && key !== 'completed');
}

let dragId = null;
function enableReorder(container, on) {
  container.dataset.reorder = on ? '1' : '';
  if (container._bound) return;
  container._bound = true;
  container.addEventListener('dragstart', e => { dragId = e.target.closest?.('.task')?.dataset.id || null; });
  container.addEventListener('dragover', e => {
    if (!container.dataset.reorder || !dragId) return;
    const dragging = container.querySelector(`.task[data-id="${dragId}"]`);
    const over = e.target.closest('.task');
    if (!dragging || !over || over === dragging || M.isDone(M.task(over.dataset.id) || {})) return;
    e.preventDefault();
    const r = over.getBoundingClientRect();
    const after = e.clientY > r.top + r.height / 2;
    const ref = after ? over.nextSibling : over;
    if (ref === dragging || dragging.nextSibling === ref) return;
    const rows = [...container.children];
    const first = new Map(rows.map(x => [x, x.getBoundingClientRect().top]));
    container.insertBefore(dragging, ref);
    if (motionOK()) for (const x of rows) { const dy = first.get(x) - x.getBoundingClientRect().top; if (dy && x !== dragging) x.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 220, easing: 'cubic-bezier(.22,1,.36,1)' }); }
  });
  container.addEventListener('drop', e => {
    if (!container.dataset.reorder || !dragId) return;
    e.preventDefault();
    const ids = [...container.querySelectorAll('.task')].map(x => x.dataset.id).filter(id => !M.isDone(M.task(id) || {}));
    dragId = null;
    M.reorder(ids);
  });
  container.addEventListener('dragend', () => { dragId = null; });
}

/* ---------------------------------------------------------------- board */
function renderBoard(body, open, done) {
  const cols = [
    { k: 'todo', label: 'To do', icon: 'target', color: '#94a3b8', items: open.filter(t => t.status !== 'doing') },
    { k: 'doing', label: 'In progress', icon: 'zap', color: '#4cc3ff', items: open.filter(t => t.status === 'doing') },
    { k: 'done', label: 'Done', icon: 'check-circle', color: '#2ed3a0', items: done.slice(0, 40) },
  ];
  if (!body.querySelector('.board')) {
    body.innerHTML = `<div class="board">${cols.map((c, i) => `<section class="col" data-col="${c.k}" style="--c:${c.color};--i:${i}">
      <header class="col-h">${icon(c.icon, 16)}<span>${c.label}</span><span class="count"></span>${c.k !== 'done' ? `<button class="icon-btn xs" data-act="col-add" data-col="${c.k}" data-tip="Add">${icon('plus', 14)}</button>` : ''}</header>
      <div class="col-body"></div></section>`).join('')}</div>`;
    for (const col of $$('.col', body)) {
      col.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('text/x-task')) { e.preventDefault(); col.classList.add('drop'); } });
      col.addEventListener('dragleave', e => { if (!col.contains(e.relatedTarget)) col.classList.remove('drop'); });
      col.addEventListener('drop', e => {
        col.classList.remove('drop');
        const id = e.dataTransfer.getData('text/x-task');
        if (!id) return;
        e.preventDefault();
        const t = M.task(id);
        if (col.dataset.col === 'done' && !M.isDone(t)) { M.toggleDone(id); toast(`Completed “${t.title}”`, { type: 'success' }); }
        else if (col.dataset.col !== 'done') M.setStatus(id, col.dataset.col);
      });
    }
  }
  for (const c of cols) {
    const col = body.querySelector(`[data-col="${c.k}"]`);
    col.querySelector('.count').textContent = c.items.length;
    patchList(col.querySelector('.col-body'), c.items, { key: t => t.id, render: t => taskRowHTML(t, { card: true, showList: !!M.SMART[key] }) });
  }
}

/* --------------------------------------------------------------- matrix */
const QUADS = [
  { q: 1, title: 'Do first', sub: 'Urgent & important', icon: 'zap', color: '#ff5d6c' },
  { q: 2, title: 'Schedule', sub: 'Important, not urgent', icon: 'calendar', color: '#9b87ff' },
  { q: 3, title: 'Delegate', sub: 'Urgent, not important', icon: 'user', color: '#ffb547' },
  { q: 4, title: 'Eliminate', sub: 'Neither', icon: 'trash', color: '#94a3b8' },
];
function renderMatrix(body, open) {
  if (!body.querySelector('.matrix')) {
    body.innerHTML = `<div class="matrix-axes"><span class="ax-x">← More urgent</span><span class="ax-y">More important ↑</span></div>
      <div class="matrix">${QUADS.map((Q, i) => `<section class="quad" data-q="${Q.q}" style="--c:${Q.color};--i:${i}">
        <header>${icon(Q.icon, 16)}<div><b>${Q.title}</b><span>${Q.sub}</span></div><span class="count"></span></header>
        <div class="quad-body"></div></section>`).join('')}</div>`;
    for (const quad of $$('.quad', body)) {
      quad.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('text/x-task')) { e.preventDefault(); quad.classList.add('drop'); } });
      quad.addEventListener('dragleave', e => { if (!quad.contains(e.relatedTarget)) quad.classList.remove('drop'); });
      quad.addEventListener('drop', e => {
        quad.classList.remove('drop');
        const id = e.dataTransfer.getData('text/x-task');
        if (!id) return;
        e.preventDefault();
        const t = M.task(id);
        const q = +quad.dataset.q;
        const patch = {
          1: { important: true, priority: 4 },
          2: { important: true, priority: t.priority >= 4 ? 3 : Math.max(t.priority, 2) },
          3: { important: false, priority: 4 },
          4: { important: false, priority: Math.min(t.priority, 1) },
        }[q];
        M.updateTask(id, patch);
        if ((q === 2 || q === 4) && M.isUrgent(M.task(id))) toast('Still counts as urgent because it is due within a day.', { icon: 'info' });
      });
    }
  }
  for (const Q of QUADS) {
    const items = open.filter(t => M.quadrant(t) === Q.q).sort((a, b) => M.smartScore(b) - M.smartScore(a));
    const quad = body.querySelector(`[data-q="${Q.q}"]`);
    quad.querySelector('.count').textContent = items.length;
    patchList(quad.querySelector('.quad-body'), items, { key: t => t.id, render: t => taskRowHTML(t, { compact: true, showList: !!M.SMART[key] }) });
  }
}

/* -------------------------------------------------------------- actions */
function onClick(e) {
  const b = e.target.closest('[data-act], [data-mode]');
  if (!b || b.closest('.task')) return;
  if (b.dataset.mode) { M.setListPrefs(key, { mode: b.dataset.mode }); return; }
  const prefs = M.listPrefs(key);
  switch (b.dataset.act) {
    case 'toggle-done': collapsedDone = !collapsedDone; renderAgain(); break;
    case 'plan': openPlanner(); break;
    case 'suggest': suggestionsPopover(b); break;
    case 'sort':
      menu(b, Object.entries(M.SORT_NAMES).map(([k, v]) => ({ label: v, active: prefs.sort === k, icon: { manual: 'grip', smart: 'brain', due: 'calendar', priority: 'flag', created: 'clock', alpha: 'list' }[k], fn: () => M.setListPrefs(key, { sort: k }) })), { align: 'end' });
      break;
    case 'filter': {
      const tags = [...new Set(M.tasksFor(key).flatMap(t => t.tags))].sort();
      menu(b, [
        { header: 'Minimum priority' },
        ...[0, 1, 2, 3, 4].map(v => ({ label: v ? M.PRIO[v].name + (v < 4 ? ' and above' : '') : 'Any priority', swatch: v ? M.PRIO[v].color : undefined, active: (prefs.prio || 0) === v, fn: () => M.setListPrefs(key, { prio: v }) })),
        tags.length ? '-' : null, tags.length ? { header: 'Tag' } : null,
        ...(tags.length ? [{ label: 'Any tag', active: !prefs.tag, fn: () => M.setListPrefs(key, { tag: '' }) }, ...tags.map(g => ({ label: '#' + g, active: prefs.tag === g, fn: () => M.setListPrefs(key, { tag: g }) }))] : []),
      ], { align: 'end' });
      break;
    }
    case 'clear-prio': M.setListPrefs(key, { prio: 0 }); break;
    case 'clear-tag': M.setListPrefs(key, { tag: '' }); break;
    case 'rename': break;
    case 'col-add': {
      const status = b.dataset.col;
      promptDialog('New task', { placeholder: 'Task title', ok: 'Add' }).then(v => { if (v) { const id = M.newTask({ ...defaults(), title: v, status }); toast('Task added', { type: 'success' }); return id; } });
      break;
    }
    case 'listmenu': listMenu(b); break;
  }
}

function renderAgain() {
  const prefs = M.listPrefs(key);
  let tasks = M.tasksFor(key);
  if (prefs.prio) tasks = tasks.filter(t => t.priority >= prefs.prio);
  if (prefs.tag) tasks = tasks.filter(t => t.tags.includes(prefs.tag));
  const open = M.sortTasks(tasks.filter(t => !M.isDone(t)), prefs.sort);
  const done = tasks.filter(M.isDone).sort((a, b) => (b.completedAt || 0) - (a.completedAt || 0));
  renderList($('.task-body', root), open, done, prefs);
}

async function rename() {
  const l = M.list(key);
  if (!l || l.system) return;
  const v = await promptDialog('Rename list', { value: l.name });
  if (v) M.updateList(key, { name: v });
}

function listMenu(anchor) {
  const l = M.list(key);
  if (!l) return;
  menu(anchor, [
    !l.system ? { label: 'Rename list', icon: 'edit', fn: rename } : null,
    { label: 'Change icon', icon: 'sparkles', fn: () => iconPicker(anchor, l) },
    { label: 'Change colour', icon: 'palette', fn: () => menu(anchor, M.COLORS.map(c => ({ label: c, swatch: c, active: l.color === c, fn: () => M.updateList(l.id, { color: c }) })), { align: 'end' }) },
    '-',
    { label: 'Clear completed tasks', icon: 'check-circle', fn: async () => {
      const n = M.tasksFor(key).filter(M.isDone).length;
      if (!n) { toast('No completed tasks in this list'); return; }
      if (await confirmDialog(`Delete ${n} completed task${n > 1 ? 's' : ''} from “${l.name}”?`, { ok: 'Delete', danger: true })) {
        const snap = store.snapshot();
        store.update(s => { s.tasks = s.tasks.filter(t => !(t.listId === key && M.isDone(t))); });
        toast(`Cleared ${n} tasks`, { action: { label: 'Undo', fn: () => store.restore(snap) } });
      }
    } },
    !l.system ? '-' : null,
    !l.system ? { label: 'Delete list', icon: 'trash', danger: true, fn: async () => {
      const n = M.tasksFor(key).length;
      if (await confirmDialog(`Delete “${l.name}”${n ? ` and its ${n} task${n > 1 ? 's' : ''}` : ''}?`, { ok: 'Delete list', danger: true })) {
        const snap = store.snapshot();
        M.deleteList(key);
        location.hash = '#/tasks/myday';
        toast(`Deleted “${l.name}”`, { action: { label: 'Undo', fn: () => store.restore(snap) } });
      }
    } } : null,
  ], { align: 'end' });
}

export const EMOJIS = ['📥', '💼', '🏡', '📚', '🚀', '🎯', '💡', '🛒', '✈️', '💪', '🎨', '🧠', '💰', '🧾', '🎓', '🏃', '🍳', '🎮', '🎵', '🌱', '❤️', '⭐', '🔧', '📅', '📝', '🔥', '🐾', '🏆'];
export function iconPicker(anchor, l) {
  popover(anchor, `<div class="emoji-grid">${EMOJIS.map(e => `<button data-e="${e}" class="${l.icon === e ? 'on' : ''}">${e}</button>`).join('')}</div>`, {
    align: 'end',
    onMount: (el, close) => el.addEventListener('click', e => { const b = e.target.closest('[data-e]'); if (b) { M.updateList(l.id, { icon: b.dataset.e }); close(); } }),
  });
}

function suggestionsPopover(anchor) {
  const sug = M.suggestions();
  popover(anchor, `<div class="sug">
      <div class="sug-h">${icon('lightbulb', 16)}<b>Suggestions for today</b></div>
      ${sug.length ? sug.map(t => `<div class="sug-row" data-id="${t.id}"><span class="pdot" style="--c:${M.PRIO[t.priority].color}"></span><div><b>${esc(t.title)}</b><span>${[M.list(t.listId)?.name, t.due && 'due ' + relDay(t.due).toLowerCase(), t.status === 'doing' && 'in progress'].filter(Boolean).join(' · ')}</span></div><button class="icon-btn xs" data-add="${t.id}" data-tip="Add to My Day">${icon('plus', 15)}</button></div>`).join('') : '<p class="muted">No suggestions right now — nice.</p>'}
    </div>`, {
    align: 'end', className: 'sug-pop',
    onMount: el => el.addEventListener('click', e => {
      const add = e.target.closest('[data-add]');
      if (add) { M.updateTask(add.dataset.add, { myDay: today() }); add.closest('.sug-row').classList.add('added'); add.innerHTML = icon('check', 15); return; }
      const row = e.target.closest('.sug-row');
      if (row) openTask(row.dataset.id);
    }),
  });
}
