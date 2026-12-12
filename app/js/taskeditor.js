// The New task window: set everything up front, like adding an event. Typing
// "Lodge visa fri 3pm !high" in the title still works: what it understands fills
// in the fields below, unless you've already set them yourself.
import { store } from './store.js';
import * as M from './model.js';
import { esc, today, fmtDur, combine, relDayLower, fmtTimeStr, pop } from './util.js';
import { icon } from './icons.js';
import { modal, toast } from './ui.js';
import { parseQuick } from './nlp.js';
import { chipsHTML } from './quickadd.js';
import { openTask } from './panel.js';
import { mountUrgencyEditor } from './urgencyeditor.js';

const REMIND = [
  { v: '', name: 'No reminder' }, { v: 'due', name: 'At the due time' }, { v: '15', name: '15 minutes before' },
  { v: '60', name: '1 hour before' }, { v: '1440', name: '1 day before' }, { v: 'custom', name: 'Pick a time…' },
];

/** Open tasks as an indented tree, for the "Part of" picker. `exclude` and its subtasks are left out. */
export function headOptions(selected, exclude = null) {
  const open = store.state.tasks.filter(t => (!M.isDone(t) || t.id === selected) && t.id !== exclude);
  const ids = new Set(open.map(t => t.id));
  const out = [];
  const walk = (pid, depth) => {
    for (const t of open.filter(x => (x.parentId && ids.has(x.parentId) ? x.parentId : null) === pid).sort((a, b) => (M.children(b.id).length > 0) - (M.children(a.id).length > 0) || a.title.localeCompare(b.title))) {
      if (out.length > 400 || depth > 6) return;
      if (exclude && t.parentId === exclude) continue;
      out.push(`<option value="${t.id}" ${t.id === selected ? 'selected' : ''}>${'   '.repeat(depth)}${depth ? '↳ ' : ''}${esc(t.title.length > 60 ? t.title.slice(0, 59) + '…' : t.title)}</option>`);
      walk(t.id, depth + 1);
    }
  };
  walk(null, 0);
  return out.join('');
}

export function openTaskEditor(defaults = {}, { another = false } = {}) {
  const parent = defaults.parentId ? M.task(defaults.parentId) : null;
  const d = {
    title: '', listId: parent?.listId || defaults.listId || store.state.settings.defaultList || 'inbox', parentId: parent?.id || null,
    priority: 0, important: false, myDay: null, due: null, dueTime: null, start: null, repeat: '', estimate: null,
    tags: [], notes: '', when: '', urgency: null, createdAt: Date.now(), remind: '', reminderAt: '', subtasks: [],
    ...defaults,
  };
  if (!M.list(d.listId)) d.listId = 'inbox';
  const touched = new Set(); // fields set by hand: typed shortcuts in the title no longer change them
  let parsed = null;

  const m = modal({
    title: parent ? `New subtask of “${parent.title}”` : 'New task', className: 'te-modal', width: 'min(860px, 100%)',
    body: `<div class="te">
      <div class="te-main">
        <div class="te-title-row" style="--pc:${M.PRIO[d.priority].color}">
          <input class="te-title" name="title" autofocus autocomplete="off" placeholder="What needs doing?" value="${esc(d.title)}">
          <button type="button" class="star ${d.important ? 'on' : ''}" data-te="star" aria-label="Important" data-tip="Important">${icon('star', 20)}</button>
        </div>
        <div class="qa-chips te-chips"></div>
        <p class="te-hint muted small">Tip: type things like <code>fri 3pm</code>, <code>!high</code>, <code>#uni</code> or <code>~1h</code> and they fill in below.</p>

        <div class="te-row2">
          <label class="field"><span>${icon('folder', 12)}List</span><select name="listId">${M.sortedLists().map(x => `<option value="${x.id}" ${x.id === d.listId ? 'selected' : ''}>${esc(x.icon)} ${esc(x.name)}</option>`).join('')}</select></label>
          <label class="field"><span>${icon('layers', 12)}Part of</span><select name="parentId"><option value="">Nothing: a top-level task</option>${headOptions(d.parentId)}</select></label>
        </div>

        <div class="te-sec"><div class="pn-label">Priority</div>
          <div class="prio-pick">${M.PRIO.map(p => `<button type="button" class="${d.priority === p.v ? 'on' : ''}" data-te="prio" data-v="${p.v}" style="--c:${p.color}"><i></i>${p.name}</button>`).join('')}</div></div>

        <div class="te-sec"><div class="pn-label">When</div>
          <div class="te-when">
            <label class="field"><span>${icon('flag', 12)}Due</span><input type="date" name="due" value="${d.due || ''}"></label>
            <label class="field"><span>${icon('clock', 12)}Time</span><div class="te-time"><input type="time" name="dueTime" value="${d.dueTime || ''}"><button type="button" class="chip te-allday ${d.dueTime ? '' : 'on'}" data-te="allday">All day</button></div></label>
            <label class="field"><span>${icon('play', 12)}Start <small class="muted">(optional)</small></span><input type="date" name="start" value="${d.start || ''}"></label>
            <label class="field"><span>${icon('repeat', 12)}Repeat</span><select name="repeat">${M.REPEATS.map(r => `<option value="${r.v}" ${d.repeat === r.v ? 'selected' : ''}>${r.name}</option>`).join('')}</select></label>
            <label class="field"><span>${icon('bell', 12)}Remind me</span><select name="remind">${REMIND.map(r => `<option value="${r.v}">${r.name}</option>`).join('')}</select></label>
            <label class="field te-custom" hidden><span>${icon('bell', 12)}Reminder time</span><input type="datetime-local" name="reminderAt"></label>
          </div>
          <p class="te-cal muted small"></p>
        </div>

        <div class="te-sec"><div class="pn-label">Estimate</div>
          <div class="chips-row">${[15, 30, 60, 120, 240].map(v => `<button type="button" class="chip" data-te="est" data-v="${v}">${fmtDur(v * 60)}</button>`).join('')}
            <label class="num-in"><input type="number" min="0" step="5" name="estimate" placeholder="—"><span>min</span></label></div></div>

        <div class="te-sec"><div class="pn-label">Tags</div>
          <div class="tag-box te-tags"><input name="newtag" placeholder="Add tag + Enter"></div></div>

        <div class="te-sec"><div class="pn-label">Notes</div>
          <textarea class="input" name="notes" rows="3" placeholder="Links, details, context…"></textarea></div>
      </div>

      <div class="te-side">
        <div class="te-sec"><div class="pn-label">${icon('gauge', 13)}Urgency <span class="hint" data-tip="How pressing this task feels over time, from when you add it (or its start date) to when it's due. It sets the glow behind the task. Priority sets where the curve starts.">${icon('info', 13)}</span></div>
          <div class="te-urg"></div></div>
        <div class="te-sec"><div class="pn-label">${icon('subtask', 13)}Subtasks <span class="hint" data-tip="Smaller tasks that make up this one. Each can have its own subtasks, dates and priority.">${icon('info', 13)}</span></div>
          <div class="te-subs"></div>
          <label class="step-add">${icon('plus', 15)}<input name="newsub" placeholder="Add a subtask + Enter"></label></div>
        <button type="button" class="pn-line te-myday" data-te="myday">${icon('sun', 17)}<span>Add to My Day</span></button>
      </div>
    </div>`,
    footer: `<label class="te-more"><input type="checkbox" class="cb" name="another" ${another ? 'checked' : ''}> Add another after this</label><span class="grow"></span>
      <button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary" data-te="save">${icon('plus', 15)}Add task</button>`,
  });
  const el = m.el;
  const $f = n => el.querySelector(`[name="${n}"]`);
  const ug = mountUrgencyEditor(el.querySelector('.te-urg'), {
    getTask: () => ({ ...d, urgency: d.urgency, status: 'todo' }),
    onChange: u => { d.urgency = u; touched.add('urgency'); },
  });

  const syncUI = () => {
    $f('due').value = d.due || '';
    $f('dueTime').value = d.dueTime || '';
    $f('start').value = d.start || '';
    $f('repeat').value = d.repeat || '';
    $f('listId').value = d.listId;
    $f('estimate').value = d.estimate ?? '';
    el.querySelector('.te-allday').classList.toggle('on', !d.dueTime);
    el.querySelectorAll('[data-te="prio"]').forEach(b => b.classList.toggle('on', +b.dataset.v === d.priority));
    el.querySelectorAll('[data-te="est"]').forEach(b => b.classList.toggle('on', +b.dataset.v === d.estimate));
    el.querySelector('.te-title-row').style.setProperty('--pc', M.PRIO[d.priority].color);
    el.querySelector('[data-te="star"]').classList.toggle('on', !!d.important);
    const md = el.querySelector('.te-myday');
    md.classList.toggle('on', d.myDay === today());
    md.querySelector('span').textContent = d.myDay === today() ? 'Added to My Day' : 'Add to My Day';
    el.querySelector('.te-tags').innerHTML = d.tags.map(g => `<span class="tag-chip">#${esc(g)}<button type="button" data-te="tagdel" data-v="${esc(g)}">${icon('x', 11)}</button></span>`).join('') + '<input name="newtag" placeholder="Add tag + Enter">';
    el.querySelector('.te-subs').innerHTML = d.subtasks.map((s, i) => `<div class="step" data-i="${i}"><span class="check sm"></span><input class="step-title" data-sub="${i}" value="${esc(s)}"><button type="button" class="icon-btn xs" data-te="subdel" data-v="${i}" aria-label="Remove">${icon('x', 13)}</button></div>`).join('');
    const day = d.due ? relDayLower(d.due) : '';
    el.querySelector('.te-cal').innerHTML = !d.due ? `${icon('calendar', 12)} No due date, so it won’t show on the calendar.`
      : `${icon('calendar', 12)} Shows on the calendar ${esc(/^(today|tomorrow|yesterday)$/.test(day) ? day : 'on ' + day)}${d.dueTime ? ' at ' + esc(fmtTimeStr(d.dueTime)) : ', all day'}.`;
    ug.refresh();
  };

  const applyParse = () => {
    const v = $f('title').value;
    parsed = v.trim() ? parseQuick(v, { lists: store.state.lists }) : null;
    el.querySelector('.te-chips').innerHTML = parsed ? chipsHTML(parsed.chips) : '';
    if (!parsed) return;
    const set = (k, val) => { if (!touched.has(k) && val != null && val !== '') d[k] = val; };
    set('due', parsed.due); set('dueTime', parsed.dueTime); set('priority', parsed.priority); set('listId', parsed.listId);
    set('estimate', parsed.estimate); set('repeat', parsed.repeat);
    if (parsed.important && !touched.has('important')) d.important = true;
    if (parsed.tags.length && !touched.has('tags')) d.tags = [...new Set([...d.tags, ...parsed.tags])];
    syncUI();
  };

  el.addEventListener('input', e => {
    const n = e.target.name;
    if (n === 'title') applyParse();
    else if (n === 'notes') d.notes = e.target.value;
    else if (e.target.dataset.sub != null) d.subtasks[+e.target.dataset.sub] = e.target.value;
  });
  el.addEventListener('change', e => {
    const n = e.target.name, v = e.target.value;
    if (!n || n === 'title' || n === 'notes' || n === 'newtag' || n === 'newsub' || n === 'another') return;
    touched.add(n);
    if (n === 'due') { d.due = v || null; if (!v) d.dueTime = null; }
    else if (n === 'dueTime') { d.dueTime = v || null; if (v && !d.due) d.due = today(); }
    else if (n === 'start') d.start = v || null;
    else if (n === 'repeat') { d.repeat = v; if (v && !d.due) d.due = today(); }
    else if (n === 'listId') d.listId = v;
    else if (n === 'parentId') { d.parentId = v || null; const p = v && M.task(v); if (p && !touched.has('listId')) d.listId = p.listId; }
    else if (n === 'estimate') d.estimate = v ? Math.max(0, +v) : null;
    else if (n === 'remind') { d.remind = v; el.querySelector('.te-custom').hidden = v !== 'custom'; }
    else if (n === 'reminderAt') d.reminderAt = v;
    syncUI();
  });
  el.addEventListener('keydown', e => {
    const n = e.target.name;
    if (n === 'title' && e.key === 'Enter') { e.preventDefault(); save(); }
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); save(); }
    if (n === 'newtag' && (e.key === 'Enter' || e.key === ',') && e.target.value.trim()) {
      e.preventDefault();
      const tag = e.target.value.trim().replace(/^#/, '').toLowerCase();
      if (!d.tags.includes(tag)) d.tags.push(tag);
      touched.add('tags');
      syncUI();
      el.querySelector('[name="newtag"]').focus();
    }
    if (n === 'newsub' && e.key === 'Enter') {
      e.preventDefault();
      const v = e.target.value.trim();
      if (!v) return;
      d.subtasks.push(v);
      e.target.value = '';
      syncUI();
    }
  });
  el.addEventListener('click', e => {
    const b = e.target.closest('[data-te]');
    if (!b) return;
    const a = b.dataset.te;
    if (a === 'star') { d.important = !d.important; touched.add('important'); pop(b); }
    else if (a === 'prio') { d.priority = +b.dataset.v; touched.add('priority'); }
    else if (a === 'allday') { d.dueTime = null; touched.add('dueTime'); }
    else if (a === 'est') { d.estimate = d.estimate === +b.dataset.v ? null : +b.dataset.v; touched.add('estimate'); }
    else if (a === 'myday') d.myDay = d.myDay === today() ? null : today();
    else if (a === 'tagdel') d.tags = d.tags.filter(g => g !== b.dataset.v);
    else if (a === 'subdel') d.subtasks.splice(+b.dataset.v, 1);
    else if (a === 'save') { save(); return; }
    syncUI();
  });

  function reminderMs() {
    if (!d.remind) return null;
    if (d.remind === 'custom') return d.reminderAt ? new Date(d.reminderAt).getTime() : null;
    if (!d.due) return null;
    const at = combine(d.due, d.dueTime || '09:00').getTime();
    return d.remind === 'due' ? at : at - +d.remind * 60e3;
  }

  function save() {
    const raw = $f('title').value.trim();
    const title = (parsed?.title || raw).trim();
    if (!title) { $f('title').focus(); el.querySelector('.te-title-row').animate?.([{ transform: 'translateX(-6px)' }, { transform: 'translateX(6px)' }, { transform: 'none' }], { duration: 260 }); return; }
    const p = {
      title, listId: d.listId, parentId: d.parentId, priority: d.priority, important: d.important, myDay: d.myDay,
      due: d.due, dueTime: d.due ? d.dueTime : null, start: d.start, repeat: d.repeat, repeatInterval: parsed?.repeatInterval || 1,
      estimate: d.estimate, tags: d.tags, notes: d.notes, reminder: reminderMs(),
    };
    if (d.urgency) p.urgency = d.urgency;
    const id = M.newTask(p);
    const subs = d.subtasks.map(s => s.trim()).filter(Boolean);
    for (const s of subs) M.newTask({ title: s, parentId: id, listId: d.listId });
    toast(`Added “${title}”${subs.length ? ` with ${subs.length} subtask${subs.length > 1 ? 's' : ''}` : ''}`, { type: 'success', icon: 'plus', action: { label: 'Open', fn: () => openTask(id) } });
    m.close();
    if ($f('another').checked) openTaskEditor({ ...defaults, listId: d.listId, parentId: d.parentId }, { another: true });
  }

  syncUI();
  if (d.title) applyParse();
  setTimeout(() => $f('title').focus(), 40);
  return m;
}
