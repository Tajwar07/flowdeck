// Command palette (Ctrl+K): jump anywhere, search everything, run commands.
import { store } from './store.js';
import * as M from './model.js';
import { esc, relDay, fmt, fmtTime, addDays } from './util.js';
import { icon } from './icons.js';
import { modal, toast } from './ui.js';
import { openTask } from './panel.js';
import { createFromText, openQuickAdd } from './quickadd.js';
import { parseQuick } from './nlp.js';
import { openEventEditor } from './eventeditor.js';
import { openTaskEditor } from './taskeditor.js';
import { openDiaryEditor } from './diaryeditor.js';

let actions = {};
export function registerActions(a) { actions = { ...actions, ...a }; }

function fuzzy(q, s) {
  s = (s || '').toLowerCase();
  if (!q) return 1;
  const i = s.indexOf(q);
  if (i >= 0) return 200 - i - s.length * 0.1;
  let pos = 0, gaps = 0;
  for (const ch of q) { const j = s.indexOf(ch, pos); if (j < 0) return -1; gaps += j - pos; pos = j + 1; }
  return 80 - gaps;
}

function commands() {
  const go = h => () => { location.hash = h; };
  const c = [
    { label: 'Go to Dashboard', icon: 'dashboard', run: go('#/dashboard'), kw: 'home overview' },
    { label: 'Go to My Day', icon: 'sun', run: go('#/tasks/myday'), kw: 'today' },
    { label: 'Go to Calendar', icon: 'calendar', run: go('#/calendar'), kw: 'schedule outlook' },
    { label: 'Go to Timeline (Gantt)', icon: 'gantt', run: go('#/timeline'), kw: 'gantt roadmap' },
    { label: 'Go to Focus timer', icon: 'timer', run: go('#/focus'), kw: 'pomodoro flow' },
    { label: 'Go to Habits', icon: 'flame', run: go('#/habits'), kw: 'streak' },
    { label: 'Go to Notes', icon: 'note', run: go('#/notes'), kw: 'memo' },
    { label: 'Go to Diary', icon: 'book', run: go('#/diary'), kw: 'journal log done today' },
    { label: 'Open Settings', icon: 'settings', run: go('#/settings'), kw: 'preferences sync' },
    { label: 'New task…', icon: 'plus', run: () => openTaskEditor(), hint: 'N', kw: 'add create todo head subtask' },
    { label: 'Quick add a task…', icon: 'plus', run: () => openQuickAdd(), kw: 'add create todo type' },
    { label: 'New event…', icon: 'calendar-plus', run: () => openEventEditor({}), hint: 'E', kw: 'meeting appointment' },
    { label: 'New diary entry…', icon: 'book', run: () => openDiaryEditor(), hint: 'J', kw: 'journal log did done' },
    { label: 'Calendar: year view', icon: 'year-grid', run: () => actions.calView?.('year'), kw: 'year overview important' },
    { label: 'New note', icon: 'note', run: () => actions.newNote?.(), kw: 'memo' },
    { label: 'Plan my day', icon: 'wand', run: () => actions.plan?.(), hint: 'P', kw: 'review schedule' },
    { label: 'Start / pause focus timer', icon: 'play', run: () => actions.focusToggle?.(), kw: 'pomodoro' },
    { label: 'Toggle light / dark theme', icon: 'moon', run: () => actions.toggleTheme?.(), kw: 'appearance' },
    { label: 'Sync subscribed calendars', icon: 'refresh', run: () => actions.syncAll?.(), kw: 'outlook google ics' },
    { label: 'Sync with Microsoft 365', icon: 'cloud-sync', run: () => actions.msSync?.(), kw: 'outlook to do todo microsoft graph two-way' },
    { label: 'Export backup (JSON)', icon: 'download', run: () => actions.exportBackup?.(), kw: 'save' },
    { label: 'Keyboard shortcuts', icon: 'keyboard', run: () => actions.shortcuts?.(), hint: '?', kw: 'help keys' },
  ];
  for (const l of M.sortedLists()) c.push({ label: `Open list: ${l.name}`, emoji: l.icon, run: go('#/tasks/' + l.id), kw: 'list' });
  return c;
}

export function openPalette() {
  const m = modal({
    title: null, className: 'palette',
    body: `<div class="pal-input">${icon('search', 18)}<input autofocus placeholder="Search tasks, events, notes… or type a command (start with >)" aria-label="Search"><kbd>Esc</kbd></div>
      <div class="pal-list" role="listbox"></div>
      <div class="pal-foot"><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>↵</kbd> open</span><span><kbd>&gt;</kbd> commands only</span><span class="grow"></span><span>Type a task and press <kbd>Ctrl ↵</kbd> to add it</span></div>`,
  });
  const input = m.el.querySelector('input');
  const listEl = m.el.querySelector('.pal-list');
  let items = [], sel = 0;

  const build = () => {
    const raw = input.value;
    const cmdOnly = raw.startsWith('>');
    const q = raw.replace(/^>/, '').trim().toLowerCase();
    const out = [];
    const cmds = commands().map(c => ({ ...c, score: Math.max(fuzzy(q, c.label), fuzzy(q, c.kw) - 20), section: 'Commands' })).filter(c => c.score > 0);
    if (!cmdOnly) {
      const s = store.state;
      const tasks = s.tasks.map(t => ({ t, score: Math.max(fuzzy(q, t.title), fuzzy(q, t.notes) - 40, fuzzy(q, t.tags.join(' ')) - 20) - (M.isDone(t) ? 30 : 0) }))
        .filter(x => x.score > 0).sort((a, b) => b.score - a.score || (b.t.updatedAt || 0) - (a.t.updatedAt || 0)).slice(0, q ? 8 : 5);
      for (const { t, score } of tasks) out.push({ section: q ? 'Tasks' : 'Recent tasks', label: t.title, sub: [M.list(t.listId)?.name, t.due && relDay(t.due)].filter(Boolean).join(' · '), icon: M.isDone(t) ? 'check-circle' : 'circle', done: M.isDone(t), color: M.PRIO[t.priority].color, score, run: () => openTask(t.id) });
      if (q) {
        const from = addDays(new Date(), -30), to = addDays(new Date(), 120);
        const evs = M.eventInstances(from, to).map(i => ({ i, score: fuzzy(q, i.ev.title) })).filter(x => x.score > 60);
        const seen = new Set();
        for (const { i, score } of evs) {
          if (seen.has(i.ev.id) || seen.size >= 5) continue;
          seen.add(i.ev.id);
          out.push({ section: 'Events', label: i.ev.title, sub: fmt(i.start, { weekday: 'short', day: 'numeric', month: 'short' }) + (i.allDay ? '' : ' · ' + fmtTime(i.start)), icon: 'calendar', color: M.eventColor(i), score, run: () => { actions.gotoDate?.(i.start); } });
        }
        for (const n of s.notes) {
          const sc = Math.max(fuzzy(q, n.title), fuzzy(q, n.body) - 30);
          if (sc > 0) out.push({ section: 'Notes', label: n.title || 'Untitled note', sub: (n.body || '').slice(0, 60), icon: 'note', score: sc, run: () => actions.openNote?.(n.id) });
        }
      }
    }
    const res = [...out.filter(x => x.section !== 'Commands'), ...cmds.sort((a, b) => b.score - a.score).slice(0, q ? 6 : 9)];
    if (q && !cmdOnly) {
      const p = parseQuick(raw.trim(), { lists: store.state.lists });
      res.push({ section: 'Create', label: `Add task “${p.title}”`, sub: p.chips.map(c => c.label).join(' · ') || 'Press Ctrl + Enter from anywhere in the list', icon: 'plus', run: () => { const id = createFromText(raw.trim()); toast(`Added “${M.task(id).title}”`, { type: 'success' }); }, create: true });
    }
    items = res;
    sel = Math.min(sel, Math.max(0, items.length - 1));
    let last = '';
    listEl.innerHTML = items.length ? items.map((it, i) => {
      const head = it.section !== last ? `<div class="pal-sec">${esc(it.section)}</div>` : '';
      last = it.section;
      return `${head}<button class="pal-item ${i === sel ? 'sel' : ''} ${it.done ? 'done' : ''}" data-i="${i}" style="--i:${Math.min(i, 10)}">
        <span class="pal-ic" ${it.color ? `style="color:${it.color}"` : ''}>${it.emoji ? `<span>${it.emoji}</span>` : icon(it.icon === 'circle' ? 'target' : it.icon, 16)}</span>
        <span class="pal-txt"><span class="pal-l">${esc(it.label)}</span>${it.sub ? `<span class="pal-s">${esc(it.sub)}</span>` : ''}</span>
        ${it.hint ? `<kbd>${esc(it.hint)}</kbd>` : ''}${i === sel ? `<span class="pal-go">${icon('arrow', 14)}</span>` : ''}</button>`;
    }).join('') : `<div class="pal-empty">${icon('search', 22)}<p>Nothing found</p></div>`;
  };
  const run = i => { const it = items[i]; if (!it) return; m.close(); setTimeout(() => it.run(), 10); };
  const setSel = i => {
    sel = (i + items.length) % items.length;
    listEl.querySelectorAll('.pal-item').forEach((b, k) => b.classList.toggle('sel', k === sel));
    listEl.querySelector('.pal-item.sel')?.scrollIntoView({ block: 'nearest' });
  };
  input.addEventListener('input', () => { sel = 0; build(); });
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setSel(sel + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel(sel - 1); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) { const c = items.findIndex(x => x.create); if (c >= 0) run(c); }
      else run(sel);
    }
  });
  listEl.addEventListener('click', e => { const b = e.target.closest('.pal-item'); if (b) run(+b.dataset.i); });
  listEl.addEventListener('mousemove', e => { const b = e.target.closest('.pal-item'); if (b && +b.dataset.i !== sel) setSel(+b.dataset.i); });
  build();
  setTimeout(() => input.focus(), 30);
}
