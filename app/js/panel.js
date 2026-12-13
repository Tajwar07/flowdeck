// Task detail panel (slides in from the right, available on every page).
import { store } from './store.js';
import * as M from './model.js';
import { $, h, esc, on, today, fmt, fmtDur, clock, relDay, relDayLower, uid, pop, motionOK, dstr, paint } from './util.js';
import { icon } from './icons.js';
import { menu, pushLayer } from './ui.js';
import { completeWithFx, deleteWithUndo, timeBlock, focusOn } from './taskrow.js';
import { mountUrgencyEditor } from './urgencyeditor.js';
import { openTaskEditor, headOptions } from './taskeditor.js';

let openId = null;
let liveUrg = null; // urgency curve while it's being dragged (saved on release)
let el = null;
let popLayer = null;

export const panelTaskId = () => openId;

function ensure() {
  if (el) return el;
  el = h('<aside class="panel" aria-label="Task details"><div class="panel-inner"></div></aside>');
  $('#panel-host').append(el);
  bind();
  return el;
}

export function openTask(id) {
  ensure();
  const switching = openId && openId !== id;
  openId = id;
  if (switching && motionOK()) {
    const inner = el.querySelector('.panel-inner');
    inner.animate([{ opacity: 0.2, transform: 'translateX(14px)' }, { opacity: 1, transform: 'none' }], { duration: 260, easing: 'cubic-bezier(.22,1,.36,1)' });
  }
  const inner = el.querySelector('.panel-inner');
  if (!el.classList.contains('open') && motionOK()) {
    inner.classList.add('anim');
    clearTimeout(inner._animT);
    inner._animT = setTimeout(() => inner.classList.remove('anim'), 700);
  }
  render(true);
  if (!el.classList.contains('open')) {
    requestAnimationFrame(() => el.classList.add('open'));
    popLayer = pushLayer(closeTask);
  }
  document.body.classList.add('panel-open');
  document.dispatchEvent(new CustomEvent('panel:change'));
}

export function closeTask() {
  if (!el || !openId) return;
  el.classList.remove('open');
  openId = null;
  popLayer?.();
  popLayer = null;
  document.body.classList.remove('panel-open');
  document.dispatchEvent(new CustomEvent('panel:change'));
}

export function panelUpdate(meta = {}) {
  if (!openId) return;
  const t = M.task(openId);
  if (!t) { closeTask(); return; }
  if (meta.source === 'panel-text') return;
  const ae = document.activeElement;
  if (ae && el.contains(ae) && ae.matches('textarea, input[type="text"], input:not([type])')) return;
  render();
}

export function panelTick() {
  if (!openId || !el) return;
  const t = M.task(openId);
  const live = el.querySelector('[data-live="tracked"]');
  if (t && live && t.timerStartedAt) live.textContent = clock(M.tracked(t));
}

const toLocalInput = ms => { const d = new Date(ms); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };

function render(fresh = false) {
  const t = M.task(openId);
  if (!t) return;
  const inner = el.querySelector('.panel-inner');
  const scroll = inner.scrollTop;
  const done = M.isDone(t);
  const running = !!t.timerStartedAt;
  const trk = M.tracked(t);
  const pct = t.estimate ? Math.min(100, Math.round((trk / 60 / t.estimate) * 100)) : 0;
  const over = t.estimate && trk / 60 > t.estimate;
  const prog = M.progress(t);
  const l = M.list(t.listId);
  const deps = t.dependsOn.map(M.task).filter(Boolean);
  const depOptions = store.state.tasks.filter(x => x.id !== t.id && !t.dependsOn.includes(x.id) && !M.isDone(x)).slice(0, 200);
  const stOpt = (v, label) => `<button class="${t.status === v ? 'on' : ''}" data-act="status" data-v="${v}">${label}</button>`;
  const kids = M.children(t.id).sort((a, b) => M.isDone(a) - M.isDone(b) || (a.order ?? 0) - (b.order ?? 0));
  const sub = M.subtaskCount(t);
  const anc = M.ancestors(t);

  const html = `
  <div class="pn-top">
    <div class="pn-crumb" style="--c:${l?.color || 'var(--accent)'}"><i class="dot"></i>${esc(l?.icon || '')} ${esc(l?.name || 'Tasks')}${anc.map(a => `<span class="pn-crumb-sep">›</span><button class="pn-crumb-t" data-act="open-task" data-v="${a.id}">${esc(a.title)}</button>`).join('')}</div>
    <div class="pn-top-actions">
      <button class="icon-btn" data-act="more" aria-label="More">${icon('more', 18)}</button>
      <button class="icon-btn" data-act="close" aria-label="Close" data-tip="Close (Esc)">${icon('x', 18)}</button>
    </div>
  </div>

  <div class="pn-title-row" style="--pc:${M.PRIO[t.priority].color}">
    <button class="check big ${done ? 'on' : ''}" data-act="toggle" aria-label="Complete">${icon('check', 15)}</button>
    <textarea class="pn-title ${done ? 'done' : ''}" data-field="title" rows="1" spellcheck="true" aria-label="Title">${esc(t.title)}</textarea>
    <button class="star ${t.important ? 'on' : ''}" data-act="star" aria-label="Important">${icon('star', 20)}</button>
  </div>

  <div class="pn-steps">
    ${t.steps.map(s => `<div class="step ${s.done ? 'done' : ''}" data-step="${s.id}">
      <button class="check sm ${s.done ? 'on' : ''}" data-act="step-toggle">${icon('check', 11)}</button>
      <input class="step-title" data-field="step-title" value="${esc(s.title)}">
      <button class="icon-btn xs" data-act="step-del" aria-label="Delete step">${icon('x', 13)}</button></div>`).join('')}
    <label class="step-add">${icon('plus', 15)}<input data-field="newstep" placeholder="${t.steps.length ? 'Next step' : 'Add step'}"></label>
  </div>

  <div class="pn-section pn-subs">
    <div class="pn-label">${icon('subtask', 13)}Subtasks ${sub ? `<b>${sub.done}/${sub.total}</b>` : ''}<span class="hint" data-tip="Smaller tasks that make up this one. Each is a full task with its own dates, and can have subtasks too. Steps (above) are a quick checklist instead.">${icon('info', 13)}</span></div>
    ${kids.map(c => { const cs = M.subtaskCount(c); return `<div class="pn-sub ${M.isDone(c) ? 'done' : ''}" style="--pc:${M.PRIO[c.priority].color}">
      <button class="check sm ${M.isDone(c) ? 'on' : ''}" data-act="sub-toggle" data-v="${c.id}" aria-label="Complete">${icon('check', 11)}</button>
      <button class="pn-sub-t" data-act="open-task" data-v="${c.id}">${esc(c.title)}</button>
      ${cs ? `<small class="pn-sub-n">${icon('layers', 11)}${cs.done}/${cs.total}</small>` : ''}
      ${c.due ? `<small class="pn-sub-d ${M.isOverdue(c) ? 'over' : ''}">${esc(relDay(c.due))}</small>` : ''}</div>`; }).join('')}
    <div class="pn-sub-add"><label class="step-add">${icon('plus', 15)}<input data-field="newsub" placeholder="Add a subtask + Enter"></label>
      <button class="icon-btn xs" data-act="sub-more" data-tip="Add a subtask with all the options">${icon('more', 14)}</button></div>
  </div>

  <button class="pn-line ${t.myDay === today() ? 'on' : ''}" data-act="myday">${icon('sun', 17)}<span>${t.myDay === today() ? 'Added to My Day' : 'Add to My Day'}</span>${t.myDay === today() ? `<i class="x">${icon('x', 14)}</i>` : ''}</button>

  <div class="pn-section">
    <div class="pn-label">Priority</div>
    <div class="prio-pick">${M.PRIO.map(p => `<button class="${t.priority === p.v ? 'on' : ''}" data-act="prio" data-v="${p.v}" style="--c:${p.color}"><i></i>${p.name}</button>`).join('')}</div>
  </div>

  <div class="pn-section">
    <div class="pn-label">Status</div>
    <div class="seg seg-full">${stOpt('todo', 'To do')}${stOpt('doing', 'In progress')}${stOpt('done', 'Done')}</div>
  </div>

  <div class="pn-grid">
    <label class="field"><span>${icon('play', 12)}Start</span><input type="date" data-field="start" value="${t.start || ''}"></label>
    <label class="field"><span>${icon('flag', 12)}Due</span><input type="date" data-field="due" value="${t.due || ''}"></label>
    <label class="field"><span>${icon('clock', 12)}Due time</span><input type="time" data-field="dueTime" value="${t.dueTime || ''}"></label>
    <label class="field"><span>${icon('bell', 12)}Remind me</span><input type="datetime-local" data-field="reminder" value="${t.reminder ? toLocalInput(t.reminder) : ''}"></label>
    <label class="field"><span>${icon('repeat', 12)}Repeat</span><select data-field="repeat">${M.REPEATS.map(r => `<option value="${r.v}" ${t.repeat === r.v ? 'selected' : ''}>${r.name}</option>`).join('')}</select></label>
    <label class="field"><span>${icon('folder', 12)}List</span><select data-field="listId">${M.sortedLists().map(x => `<option value="${x.id}" ${x.id === t.listId ? 'selected' : ''}>${esc(x.icon)} ${esc(x.name)}</option>`).join('')}</select></label>
    <label class="field pn-wide"><span>${icon('layers', 12)}Part of</span><select data-field="parentId"><option value="">None (top-level task)</option>${headOptions(t.parentId, t.id)}</select></label>
  </div>

  <div class="pn-section">
    <div class="pn-label">${icon('gauge', 13)}Urgency <span class="hint" data-tip="How pressing this task is over time, from when it was added (or its start date) to when it's due. It sets the glow behind the task; priority sets where the curve starts.">${icon('info', 13)}</span></div>
    <div class="pn-urg"></div>
  </div>

  <div class="pn-section pn-time">
    <div class="pn-label">Time</div>
    <div class="pt-row">
      <div class="pt-est">
        <span class="muted">Estimate</span>
        <div class="chips-row">${[15, 30, 60, 120, 240].map(m => `<button class="chip ${t.estimate === m ? 'on' : ''}" data-act="est" data-v="${m}">${fmtDur(m * 60)}</button>`).join('')}
          <label class="num-in"><input type="number" min="0" step="5" data-field="estimate" value="${t.estimate ?? ''}" placeholder="—"><span>min</span></label></div>
      </div>
    </div>
    <div class="pt-track ${running ? 'running' : ''}">
      <div><span class="muted">Tracked</span><b data-live="tracked">${clock(trk)}</b></div>
      <div class="pt-btns">
        <button class="btn btn-sm ${running ? 'btn-danger' : 'btn-primary'}" data-act="timer">${icon(running ? 'pause' : 'play', 13)}${running ? 'Stop' : 'Start timer'}</button>
        ${t.tracked ? `<button class="btn btn-sm btn-ghost" data-act="resettime">Reset</button>` : ''}
      </div>
    </div>
    ${t.estimate ? `<div class="pt-bar ${over ? 'over' : ''}"><i style="width:${pct}%"></i></div><div class="pt-note">${fmtDur(trk)} of ${fmtDur(t.estimate * 60)} · ${over ? 'over estimate' : pct + '%'}</div>` : ''}
  </div>

  <div class="pn-section">
    <div class="pn-label">Progress <b data-live="prog">${prog}%</b>${sub ? '<span class="muted"> · from subtasks</span>' : t.steps.length ? '<span class="muted"> · from steps</span>' : ''}</div>
    <input type="range" class="range" min="0" max="100" step="5" value="${prog}" data-field="progress" ${sub || t.steps.length || done ? 'disabled' : ''} style="--v:${prog}%">
  </div>

  <div class="pn-section">
    <div class="pn-label">Tags</div>
    <div class="tag-box">${t.tags.map(g => `<span class="tag-chip">#${esc(g)}<button data-act="tag-del" data-v="${esc(g)}">${icon('x', 11)}</button></span>`).join('')}
      <input data-field="newtag" placeholder="Add tag + Enter"></div>
  </div>

  <div class="pn-section">
    <div class="pn-label">Depends on <span class="hint" data-tip="Shown as arrows on the Timeline. A task is 'blocked' until these are done.">${icon('info', 13)}</span></div>
    ${deps.map(d => `<div class="dep ${M.isDone(d) ? 'done' : ''}"><span class="dot" style="--c:${M.listColor(d)}"></span><span class="dep-t" data-act="open-dep" data-v="${d.id}">${esc(d.title)}</span><button class="icon-btn xs" data-act="dep-del" data-v="${d.id}">${icon('x', 12)}</button></div>`).join('')}
    <select data-field="adddep" class="select-sm"><option value="">+ Add a task this depends on…</option>${depOptions.map(o => `<option value="${o.id}">${esc(o.title)}</option>`).join('')}</select>
  </div>

  <div class="pn-section">
    <div class="pn-label">When &amp; where <span class="hint" data-tip="An if-then plan: 'After standup, at my desk, I will…'. Research on implementation intentions shows these make follow-through more likely.">${icon('info', 13)}</span></div>
    <input class="input" data-field="when" value="${esc(t.when || '')}" placeholder="e.g. After lunch, at my desk, phone in drawer">
  </div>

  <div class="pn-section">
    <div class="pn-label">Notes</div>
    <textarea class="input notes" data-field="notes" rows="5" placeholder="Add notes, links, context…">${esc(t.notes || '')}</textarea>
  </div>

  <div class="pn-actions">
    <button class="btn btn-ghost" data-act="focus">${icon('timer', 15)}Focus session</button>
    <button class="btn btn-ghost" data-act="block">${icon('calendar-plus', 15)}Time-block</button>
  </div>

  <div class="pn-foot">
    <span>${done && t.completedAt ? 'Completed ' + relDayLower(dstr(new Date(t.completedAt))) : 'Created ' + fmt(new Date(t.createdAt), { day: 'numeric', month: 'short' })}</span>
    <button class="icon-btn danger" data-act="delete" data-tip="Delete task">${icon('trash', 17)}</button>
  </div>`;
  // repaint only when something shown changed (no flicker while syncing or ticking)
  if (!paint(inner, html, { animate: fresh })) return;
  inner.scrollTop = scroll;
  autosize(inner.querySelector('.pn-title'));
  liveUrg = null;
  const id = t.id;
  mountUrgencyEditor(inner.querySelector('.pn-urg'), {
    getTask: () => ({ ...M.task(id), ...(liveUrg ? { urgency: liveUrg } : {}) }),
    onChange: (u, { live } = {}) => { if (live) liveUrg = u; else { liveUrg = null; M.updateTask(id, { urgency: u }); } },
  });
}

function autosize(ta) { if (!ta) return; ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; }

function bind() {
  on(el, 'click', '[data-act]', (e, b) => {
    const id = openId;
    const t = M.task(id);
    if (!t) return;
    const act = b.dataset.act, v = b.dataset.v;
    switch (act) {
      case 'close': closeTask(); break;
      case 'toggle': completeWithFx(id, null, b); break;
      case 'star': pop(b); M.updateTask(id, { important: !t.important }); break;
      case 'myday': M.updateTask(id, { myDay: t.myDay === today() ? null : today() }); break;
      case 'prio': M.updateTask(id, { priority: +v }); break;
      case 'status': M.setStatus(id, v); break;
      case 'est': M.updateTask(id, { estimate: t.estimate === +v ? null : +v }); break;
      case 'timer': M.toggleTimer(id); break;
      case 'resettime': M.updateTask(id, { tracked: 0, timerStartedAt: null }); break;
      case 'step-toggle': {
        const sid = b.closest('[data-step]').dataset.step;
        M.updateTask(id, { steps: t.steps.map(s => (s.id === sid ? { ...s, done: !s.done } : s)) });
        break;
      }
      case 'step-del': {
        const sid = b.closest('[data-step]').dataset.step;
        M.updateTask(id, { steps: t.steps.filter(s => s.id !== sid) });
        break;
      }
      case 'tag-del': M.updateTask(id, { tags: t.tags.filter(g => g !== v) }); break;
      case 'dep-del': M.updateTask(id, { dependsOn: t.dependsOn.filter(x => x !== v) }); break;
      case 'open-dep': case 'open-task': openTask(v); break;
      case 'sub-toggle': completeWithFx(v, null, b); break;
      case 'sub-more': openTaskEditor({ parentId: id }); break;
      case 'focus': focusOn(id); break;
      case 'block': timeBlock(id); break;
      case 'delete': closeTask(); deleteWithUndo(id); break;
      case 'more':
        menu(b, [
          { label: 'Duplicate task', icon: 'copy', fn: () => { const n = M.duplicateTask(id); if (n) openTask(n); } },
          { label: 'Copy as text', icon: 'note', fn: () => navigator.clipboard?.writeText(`${t.title}${t.due ? ' (due ' + relDay(t.due) + ')' : ''}${t.steps.length ? '\n' + t.steps.map(s => `${s.done ? '[x]' : '[ ]'} ${s.title}`).join('\n') : ''}${t.notes ? '\n\n' + t.notes : ''}`) },
          '-',
          { label: 'Delete task', icon: 'trash', danger: true, fn: () => { closeTask(); deleteWithUndo(id); } },
        ], { align: 'end' });
        break;
    }
  });

  const TEXT = new Set(['title', 'notes', 'when']);
  on(el, 'input', '[data-field]', (e, f) => {
    const k = f.dataset.field;
    if (TEXT.has(k)) {
      const v = k === 'title' ? f.value.replace(/\n/g, ' ') : f.value;
      M.updateTask(openId, { [k]: v }, { source: 'panel-text' });
      if (k === 'title') autosize(f);
    } else if (k === 'progress') {
      f.style.setProperty('--v', f.value + '%');
      el.querySelector('[data-live="prog"]').textContent = f.value + '%';
      M.updateTask(openId, { progress: +f.value }, { source: 'panel-text' });
    }
  });

  on(el, 'keydown', '[data-field]', (e, f) => {
    const k = f.dataset.field;
    const t = M.task(openId);
    if (!t) return;
    if (k === 'title' && e.key === 'Enter') { e.preventDefault(); f.blur(); }
    if (k === 'newstep' && e.key === 'Enter' && f.value.trim()) {
      M.updateTask(openId, { steps: [...t.steps, { id: uid(), title: f.value.trim(), done: false }] });
      f.value = '';
      requestAnimationFrame(() => el.querySelector('[data-field="newstep"]')?.focus());
    }
    if (k === 'newsub' && e.key === 'Enter' && f.value.trim()) {
      M.newTask({ title: f.value.trim(), parentId: openId, listId: t.listId });
      f.value = '';
      requestAnimationFrame(() => el.querySelector('[data-field="newsub"]')?.focus());
    }
    if (k === 'newtag' && (e.key === 'Enter' || e.key === ',') && f.value.trim()) {
      e.preventDefault();
      const tag = f.value.trim().replace(/^#/, '').toLowerCase();
      if (!t.tags.includes(tag)) M.updateTask(openId, { tags: [...t.tags, tag] });
      f.value = '';
      requestAnimationFrame(() => el.querySelector('[data-field="newtag"]')?.focus());
    }
    if (k === 'step-title' && e.key === 'Enter') f.blur();
  });

  on(el, 'change', '[data-field]', (e, f) => {
    const k = f.dataset.field;
    const t = M.task(openId);
    if (!t) return;
    const v = f.value;
    switch (k) {
      case 'start': M.updateTask(openId, { start: v || null }); break;
      case 'due': M.updateTask(openId, v ? { due: v } : { due: null, dueTime: null }); break;
      case 'dueTime': M.updateTask(openId, { dueTime: v || null, due: t.due || (v ? today() : null) }); break;
      case 'reminder': M.updateTask(openId, { reminder: v ? new Date(v).getTime() : null, remindedAt: null }); break;
      case 'repeat': M.updateTask(openId, { repeat: v, due: t.due || (v ? today() : null) }); break;
      case 'listId': M.updateTask(openId, { listId: v }); break;
      case 'parentId': {
        const p = v ? M.task(v) : null;
        M.updateTask(openId, p && p.listId !== t.listId ? { parentId: v, listId: p.listId } : { parentId: v || null });
        break;
      }
      case 'estimate': M.updateTask(openId, { estimate: v ? Math.max(0, +v) : null }); break;
      case 'adddep': if (v) M.updateTask(openId, { dependsOn: [...t.dependsOn, v] }); break;
      case 'step-title': {
        const sid = f.closest('[data-step]').dataset.step;
        M.updateTask(openId, { steps: t.steps.map(s => (s.id === sid ? { ...s, title: v } : s)) }, { source: 'panel-text' });
        break;
      }
      case 'title': case 'notes': case 'when': render(); break;
    }
  });
}
