// Quick add with live natural-language preview chips.
import { store } from './store.js';
import * as M from './model.js';
import { esc, pop } from './util.js';
import { icon } from './icons.js';
import { modal, toast } from './ui.js';
import { parseQuick } from './nlp.js';
import { openTask } from './panel.js';

export const QA_HINT = 'Add a task — try “Send report fri 3pm !high #work ~1h”';

export function quickAddHTML(placeholder = QA_HINT) {
  return `<div class="qa">
    <div class="qa-box">
      <span class="qa-plus">${icon('plus', 18)}</span>
      <input class="qa-input" placeholder="${esc(placeholder)}" aria-label="Add a task" autocomplete="off">
      <button class="qa-help icon-btn xs" data-tip="Syntax help" type="button">${icon('info', 15)}</button>
      <button class="btn btn-primary btn-sm qa-go" type="button">Add</button>
    </div>
    <div class="qa-chips"></div>
  </div>`;
}

export function chipsHTML(chips) {
  return chips.map((c, i) => `<span class="pchip k-${c.k}" style="--i:${i};${c.prio != null ? `--c:${M.PRIO[c.prio].color}` : ''}">${icon(c.icon, 12)}${esc(c.label)}</span>`).join('');
}

/** Wires a .qa block. getDefaults() returns task fields for the current context. */
export function attachQuickAdd(root, { getDefaults = () => ({}), onCreate } = {}) {
  const input = root.querySelector('.qa-input');
  const chips = root.querySelector('.qa-chips');
  const preview = () => {
    const v = input.value.trim();
    if (!v) { chips.innerHTML = ''; root.classList.remove('has-chips'); return; }
    const r = parseQuick(v, { lists: store.state.lists });
    chips.innerHTML = chipsHTML(r.chips);
    root.classList.toggle('has-chips', r.chips.length > 0);
  };
  const submit = () => {
    const v = input.value.trim();
    if (!v) { input.focus(); return; }
    const id = createFromText(v, getDefaults());
    input.value = '';
    preview();
    pop(root.querySelector('.qa-plus'));
    onCreate?.(id);
  };
  input.addEventListener('input', preview);
  input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
  root.querySelector('.qa-go').addEventListener('click', submit);
  root.querySelector('.qa-help').addEventListener('click', syntaxHelp);
  return { focus: () => input.focus() };
}

export function createFromText(text, defaults = {}) {
  const r = parseQuick(text, { lists: store.state.lists });
  const p = { ...defaults, title: r.title };
  if (r.listId) p.listId = r.listId;
  if (r.priority != null) p.priority = r.priority;
  if (r.important) p.important = true;
  if (r.tags.length) p.tags = r.tags;
  if (r.due) p.due = r.due;
  if (r.dueTime) p.dueTime = r.dueTime;
  if (r.estimate) p.estimate = r.estimate;
  if (r.repeat) { p.repeat = r.repeat; p.repeatInterval = r.repeatInterval; }
  return M.newTask(p);
}

export function openQuickAdd(defaults = {}) {
  const m = modal({
    title: 'New task', className: 'qa-modal',
    body: `${quickAddHTML('What needs doing?')}
      <div class="qa-examples">
        <span class="muted">Examples:</span>
        <button class="chip" data-ex="Pay rent every month !high">Pay rent every month !high</button>
        <button class="chip" data-ex="Draft proposal tomorrow 10am ~2h #work *">Draft proposal tomorrow 10am ~2h #work *</button>
        <button class="chip" data-ex="Call mum sunday 6pm">Call mum sunday 6pm</button>
      </div>
      <label class="qa-open"><input type="checkbox" class="cb" checked> Open details after adding</label>`,
  });
  const qa = m.el.querySelector('.qa');
  const api = attachQuickAdd(qa, {
    getDefaults: () => defaults,
    onCreate: id => {
      const t = M.task(id);
      toast(`Added “${t.title}”`, { type: 'success', icon: 'plus' });
      if (m.el.querySelector('.qa-open input').checked) { m.close(); openTask(id); }
    },
  });
  m.el.querySelectorAll('[data-ex]').forEach(b => b.addEventListener('click', () => {
    const inp = m.el.querySelector('.qa-input');
    inp.value = b.dataset.ex;
    inp.dispatchEvent(new Event('input'));
    inp.focus();
  }));
  setTimeout(() => api.focus(), 40);
}

function syntaxHelp() {
  modal({
    title: 'Quick-add syntax', className: 'modal-sm',
    body: `<table class="syntax">
      <tr><td><code>tomorrow</code> <code>fri</code> <code>next week</code> <code>15 dec</code> <code>in 3 days</code></td><td>Due date</td></tr>
      <tr><td><code>3pm</code> <code>at 9</code> <code>14:30</code> <code>tonight</code> <code>eod</code></td><td>Due time</td></tr>
      <tr><td><code>!urgent</code> <code>!high</code> <code>!med</code> <code>!low</code> or <code>!1</code>–<code>!4</code></td><td>Priority</td></tr>
      <tr><td><code>*</code></td><td>Important (star)</td></tr>
      <tr><td><code>#tag</code></td><td>Tags</td></tr>
      <tr><td><code>@listname</code></td><td>Put it in a list</td></tr>
      <tr><td><code>~30m</code> <code>~2h</code> <code>~1h30m</code></td><td>Time estimate</td></tr>
      <tr><td><code>daily</code> <code>weekdays</code> <code>every monday</code> <code>every 2 weeks</code></td><td>Repeat</td></tr>
    </table>`,
  });
}
