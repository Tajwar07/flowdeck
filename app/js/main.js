// App shell: boot, theme, router, sidebar, top bar, shortcuts and the 1-second ticker.
import { store } from './store.js';
import * as M from './model.js';
import { $, $$, esc, hexToRgb, setTimeFormat, motionOK, today, clock } from './util.js';
import { icon, LOGO } from './icons.js';
import { toast, modal, menu, confetti, promptDialog, swatchesHTML, bindSwatches } from './ui.js';
import { seedDemo, stripDemo } from './seed.js';
import { openTask, panelUpdate, panelTick } from './panel.js';
import { openTaskEditor } from './taskeditor.js';
import { openDiaryEditor } from './diaryeditor.js';
import { refreshUrgency } from './taskrow.js';
import { openPalette, registerActions } from './palette.js';
import { openPlanner } from './planner.js';
import { openEventEditor } from './eventeditor.js';
import { checkReminders } from './reminders.js';
import { startAutoSync, syncAll } from './feeds.js';
import { startMsSync, syncNow as msSyncNow, onSyncState, isSyncing } from './mssync.js';
import { resumeConnect, ago } from './views/mssettings.js';
import { startCloud, cloud, cloudConfig, cloudSync, onCloud } from './cloud.js';
import { startGSync, gSyncNow, onGSyncState, isGSyncing } from './gsync.js';
import { handleDeviceLink } from './views/cloudsettings.js';
import { needsPhoneLink, pasteLinkDialog } from './phonelink.js';
import * as F from './focus-engine.js';
import dashboard from './views/dashboard.js';
import tasks, { iconPicker } from './views/tasks.js';
import calendar, { gotoDate, showCalView } from './views/calendar.js';
import timeline from './views/timeline.js';
import focus from './views/focus.js';
import habits from './views/habits.js';
import notes, { openNote } from './views/notes.js';
import diary from './views/diary.js';
import settings, { exportBackup, SHORTCUTS } from './views/settings.js';

const ROUTES = { dashboard, tasks, calendar, timeline, focus, habits, notes, diary, settings };
let current = null, currentKey = '', navToken = 0, themeSig = '', lastDay = today(), ticks = 0;

/* ---------------------------------------------------------------- theme */
function applyTheme(force = false) {
  const s = store.state.settings;
  const theme = s.theme === 'auto' ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : s.theme;
  const sig = [theme, s.motion, s.accent, s.timeFormat].join('|');
  if (sig === themeSig && !force) return;
  themeSig = sig;
  const html = document.documentElement;
  html.dataset.theme = theme;
  html.dataset.motion = s.motion === 'reduced' ? 'reduced' : 'full';
  html.style.setProperty('--accent', s.accent);
  html.style.setProperty('--accent-rgb', hexToRgb(s.accent).join(','));
  setTimeFormat(s.timeFormat);
  $('meta[name="theme-color"]').content = theme === 'light' ? '#f3f4f9' : '#090b12';
  const tb = $('[data-act="theme"]');
  if (tb) tb.innerHTML = icon(theme === 'dark' ? 'sun' : 'moon', 18);
}

function toggleTheme(e) {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  const go = () => { store.update(s => { s.settings.theme = next; }); applyTheme(); };
  if (!document.startViewTransition || !motionOK()) return go();
  const x = e?.clientX ?? innerWidth - 40, y = e?.clientY ?? 30;
  const r = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  const vt = document.startViewTransition(go);
  vt.ready.then(() => document.documentElement.animate(
    { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${r}px at ${x}px ${y}px)`] },
    { duration: 650, easing: 'cubic-bezier(.22,1,.36,1)', pseudoElement: '::view-transition-new(root)' },
  )).catch(() => {});
}

/* --------------------------------------------------------------- router */
function parseHash() {
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  const view = ROUTES[parts[0]] ? parts[0] : 'dashboard';
  return { view, params: parts.slice(1) };
}

function navigate() {
  const { view, params } = parseHash();
  const key = view + '/' + params.join('/');
  if (key === currentKey) return;
  const my = ++navToken;
  const old = $('#view');
  const swap = () => {
    if (my !== navToken) return;
    try { current?.unmount?.(); } catch (e) { console.error(e); }
    const host = $('#view');
    const fresh = host.cloneNode(false); // drops listeners from the previous page
    fresh.className = `view-host v-${view}`;
    host.replaceWith(fresh);
    current = ROUTES[view];
    currentKey = key;
    current.mount(fresh, params);
    if (motionOK()) fresh.classList.add('view-enter');
    renderSidebar();
    document.body.classList.remove('sb-open');
  };
  if (motionOK() && current) { old.classList.add('view-leave'); setTimeout(swap, 130); } else swap();
}

/* -------------------------------------------------------------- sidebar */
function activeKey() { const { view, params } = parseHash(); return view === 'tasks' ? 'tasks/' + (params[0] || 'myday') : view; }

function renderSidebar() {
  const sb = $('#sidebar');
  if (!sb.firstElementChild) {
    sb.innerHTML = `<div class="brand"><a href="#/dashboard" class="logo">${LOGO}</a><span class="brand-name">Flowdeck</span><button class="icon-btn sb-collapse" data-act="collapse" aria-label="Collapse sidebar">${icon('panel-left', 18)}</button></div>
      <nav class="nav"><i class="nav-ind"></i><div class="nav-items"></div></nav>
      <div class="sb-foot"></div>`;
    bindSidebar(sb);
  }
  const act = activeKey();
  const s = store.state;
  const item = (key, label, ic, count = 0, color = 'var(--accent)', extra = '') =>
    `<a class="nav-item ${act === key ? 'active' : ''}" href="#/${key}" data-key="${key}" style="--c:${color}" ${extra}><span class="nav-ic">${ic}</span><span class="nav-label">${esc(label)}</span>${count ? `<span class="nav-count">${count}</span>` : ''}</a>`;
  const habitsLeft = s.habits.filter(hb => !M.habitDoneToday(hb)).length;
  const focusOn = s.focus.running;
  const html = `
    ${item('dashboard', 'Dashboard', icon('dashboard', 18), 0, '#7c5cff')}
    ${['myday', 'important', 'planned', 'all'].map(k => item('tasks/' + k, M.SMART[k].name, icon(M.SMART[k].icon, 18), M.countFor(k), M.SMART[k].color, k === 'myday' || k === 'important' ? `data-drop="${k}"` : '')).join('')}
    <div class="nav-title"><span>Planner</span></div>
    ${item('calendar', 'Calendar', icon('calendar', 18), 0, '#4cc3ff')}
    ${item('diary', 'Diary', icon('book', 18), 0, '#f7b955')}
    ${item('timeline', 'Timeline', icon('gantt', 18), 0, '#9b87ff')}
    ${item('focus', 'Focus', icon('timer', 18), 0, '#ff6b9a', focusOn ? 'data-live="1"' : '')}
    ${item('habits', 'Habits', icon('flame', 18), habitsLeft, '#ff9f43')}
    ${item('notes', 'Notes', icon('note', 18), 0, '#4cc3ff')}
    <div class="nav-title"><span>Lists</span><button class="icon-btn xs" data-act="newlist" aria-label="New list" data-tip="New list">${icon('plus', 14)}</button></div>
    ${M.sortedLists().map(l => item('tasks/' + l.id, l.name, `<span class="emoji">${l.icon}</span>`, M.countFor(l.id), l.color, `data-drop="list:${l.id}" data-list="${l.id}"${l.ms ? ' data-ms="1" title="Synced with Microsoft To Do"' : ''}`)).join('')}
    ${item('tasks/completed', 'Completed', icon('check-circle', 18), 0, '#2ed3a0')}`;
  const box = sb.querySelector('.nav-items');
  if (box._html !== html) { box.innerHTML = html; box._html = html; }
  const foot = `${item('settings', 'Settings', icon('settings', 18), 0, '#94a3b8')}`;
  const fb = sb.querySelector('.sb-foot');
  if (fb._html !== foot) { fb.innerHTML = foot; fb._html = foot; }
  requestAnimationFrame(positionIndicator);
}

function positionIndicator() {
  const sb = $('#sidebar');
  const ind = sb.querySelector('.nav-ind');
  const a = sb.querySelector('.nav .nav-item.active');
  if (!ind) return;
  if (!a) { ind.style.opacity = '0'; return; }
  ind.style.opacity = '1';
  ind.style.transform = `translateY(${a.offsetTop}px)`;
  ind.style.height = a.offsetHeight + 'px';
  ind.style.setProperty('--c', a.style.getPropertyValue('--c'));
}

function bindSidebar(sb) {
  sb.addEventListener('click', async e => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    e.preventDefault();
    if (b.dataset.act === 'collapse') {
      document.body.classList.toggle('sb-collapsed');
      localStorage.setItem('flowdeck:sb', document.body.classList.contains('sb-collapsed') ? '1' : '');
      setTimeout(positionIndicator, 320);
    }
    if (b.dataset.act === 'newlist') newListDialog();
  });
  sb.addEventListener('contextmenu', e => {
    const a = e.target.closest('[data-list]');
    if (!a) return;
    e.preventDefault();
    const l = M.list(a.dataset.list);
    menu({ x: e.clientX, y: e.clientY }, [
      !l.system ? { label: 'Rename', icon: 'edit', fn: async () => { const v = await promptDialog('Rename list', { value: l.name }); if (v) M.updateList(l.id, { name: v }); } } : null,
      { label: 'Change icon', icon: 'sparkles', fn: () => iconPicker(a, l) },
      { label: 'Change colour', icon: 'palette', fn: () => menu({ x: e.clientX, y: e.clientY }, M.COLORS.map(c => ({ label: c, swatch: c, active: l.color === c, fn: () => M.updateList(l.id, { color: c }) }))) },
    ]);
  });
  // drop tasks onto lists / My Day / Important
  sb.addEventListener('dragover', e => {
    const t = e.target.closest('[data-drop]');
    if (!t || !e.dataTransfer.types.includes('text/x-task')) return;
    e.preventDefault();
    $$('.nav-item.drop', sb).forEach(x => x !== t && x.classList.remove('drop'));
    t.classList.add('drop');
  });
  sb.addEventListener('dragleave', e => { const t = e.target.closest('[data-drop]'); if (t && !t.contains(e.relatedTarget)) t.classList.remove('drop'); });
  sb.addEventListener('drop', e => {
    const t = e.target.closest('[data-drop]');
    $$('.nav-item.drop', sb).forEach(x => x.classList.remove('drop'));
    const id = e.dataTransfer.getData('text/x-task');
    if (!t || !id) return;
    e.preventDefault();
    const d = t.dataset.drop;
    const task = M.task(id);
    if (d === 'myday') { M.updateTask(id, { myDay: today() }); toast(`Added “${task.title}” to My Day`, { type: 'success', icon: 'sun' }); }
    else if (d === 'important') { M.updateTask(id, { important: true }); toast('Marked as important', { type: 'success', icon: 'star' }); }
    else if (d.startsWith('list:')) { const l = M.list(d.slice(5)); M.updateTask(id, { listId: l.id }); toast(`Moved to ${l.name}`, { type: 'success', icon: 'folder' }); }
  });
}

function newListDialog() {
  let color = M.COLORS[Math.floor(Math.random() * M.COLORS.length)], emoji = '📋';
  const EM = ['📋', '💼', '🏡', '📚', '🚀', '🎯', '💡', '🛒', '✈️', '💪', '🎨', '🧠', '💰', '🎓', '🌱', '❤️'];
  const m = modal({
    title: 'New list', className: 'modal-sm',
    body: `<label class="lbl">Name</label><input class="input" name="n" autofocus placeholder="e.g. Uni, Groceries, Client X">
      <label class="lbl">Icon</label><div class="emoji-grid sm">${EM.map(x => `<button type="button" data-e="${x}" class="${x === emoji ? 'on' : ''}">${x}</button>`).join('')}</div>
      <label class="lbl">Colour</label>${swatchesHTML(M.COLORS, color)}`,
    footer: `<button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary" data-ok>Create list</button>`,
  });
  m.el.querySelector('.emoji-grid').addEventListener('click', e => { const b = e.target.closest('[data-e]'); if (!b) return; emoji = b.dataset.e; m.el.querySelectorAll('.emoji-grid button').forEach(x => x.classList.toggle('on', x === b)); });
  bindSwatches(m.el.querySelector('.swatches'), c => { color = c; });
  const ok = () => {
    const name = m.el.querySelector('[name="n"]').value.trim();
    if (!name) return m.el.querySelector('[name="n"]').focus();
    const id = M.newList({ name, icon: emoji, color });
    m.close();
    location.hash = '#/tasks/' + id;
  };
  m.el.querySelector('[data-ok]').onclick = ok;
  m.el.querySelector('[name="n"]').addEventListener('keydown', e => { if (e.key === 'Enter') ok(); });
}

/* --------------------------------------------------------------- topbar */
function renderTopbar() {
  const tb = $('#topbar');
  tb.innerHTML = `
    <button class="icon-btn sb-toggle" data-act="sidebar" aria-label="Menu">${icon('menu')}</button>
    <button class="search-trigger" data-act="palette">${icon('search', 16)}<span>Search or jump to…</span><kbd>Ctrl K</kbd></button>
    <div class="tb-right">
      <button class="focus-pill" data-act="gofocus" hidden>
        <svg viewBox="0 0 36 36"><circle class="fp-bg" cx="18" cy="18" r="15"/><circle class="fp-fg" cx="18" cy="18" r="15" pathLength="100"/></svg>
        <span class="fp-time"></span><span class="fp-label"></span>
      </button>
      <button class="btn btn-ghost tb-plan" data-act="plan">${icon('wand', 16)}<span>Plan my day</span></button>
      <button class="btn btn-primary tb-new" data-act="newtask">${icon('plus', 16)}<span>New task</span></button>
      <button class="icon-btn ms-ind" data-act="mssync" aria-label="Microsoft 365 sync" hidden>${icon('cloud-sync', 18)}</button>
      <span class="save-dot" data-tip="All changes saved"></span>
      <button class="icon-btn" data-act="theme" aria-label="Toggle theme" data-tip="Toggle theme">${icon('sun', 18)}</button>
    </div>`;
  tb.addEventListener('click', e => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    switch (b.dataset.act) {
      case 'palette': openPalette(); break;
      case 'plan': openPlanner(); break;
      case 'newtask': openTaskEditor(quickDefaults()); break;
      case 'theme': toggleTheme(e); break;
      case 'gofocus': location.hash = '#/focus'; break;
      case 'sidebar': document.body.classList.toggle('sb-open'); break;
      case 'mssync': {
        const ms = store.state.ms, g = store.state.g;
        if (ms.needsReauth || ms.error || ms.held || g.error || g.held || cloud.status === 'error') location.hash = '#/settings';
        else syncEverything();
        break;
      }
    }
  });
  store.onStatus(st => {
    const dot = $('.save-dot');
    dot.className = 'save-dot ' + st;
    dot.dataset.tip = {
      saved: cloudConfig() ? 'All changes synced online' : 'All changes saved to disk',
      saving: 'Saving…',
      local: store.noServer ? 'Saved in this browser (set up Online sync to back it up)' : 'Saved in this browser only (server not running)',
      offline: 'Saved on this device; syncs when you’re back online',
    }[st];
  });
}

/** Sync everything that's set up: online data, Google Calendar, Microsoft 365. */
async function syncEverything() {
  if (cloudConfig()) await cloudSync({ force: true });
  if (store.state.g.enabled && cloudConfig()) await gSyncNow({ manual: true });
  if (store.state.ms.enabled) await msSyncNow({ manual: true });
}

function updateMsIndicator() {
  const b = $('.ms-ind');
  if (!b) return;
  const ms = store.state.ms, g = store.state.g, on = !!cloudConfig();
  b.hidden = !ms.enabled && !on;
  if (b.hidden) return;
  const busy = isSyncing() || isGSyncing() || cloud.status === 'syncing';
  const bad = (ms.enabled && ms.needsReauth) || (on && cloud.status === 'error');
  const warn = (ms.enabled && (ms.held || ms.error)) || (on && (cloud.status === 'offline' || g.held || g.error));
  b.className = `icon-btn ms-ind ${bad ? 'bad' : warn ? 'warn' : busy ? 'busy' : 'ok'}`;
  const last = Math.max(on ? cloud.lastSync || 0 : 0, ms.enabled ? ms.lastSync || 0 : 0) || null;
  b.dataset.tip = bad ? (ms.needsReauth ? 'Microsoft 365: sign in again (click)' : 'Online sync failed (click for details)')
    : on && cloud.status === 'offline' ? 'Offline: changes are kept here and sync when you’re back'
    : warn ? 'Synced with problems (click for details)'
    : busy ? 'Syncing…' : `Synced ${ago(last)} (click to sync now)`;
}

function updateFocusPill() {
  const pill = $('.focus-pill');
  if (!pill) return;
  const active = F.isActive();
  pill.hidden = !active || currentKey.startsWith('focus');
  if (pill.hidden) return;
  const f = store.state.focus;
  pill.classList.toggle('paused', !f.running);
  pill.dataset.phase = f.phase;
  pill.querySelector('.fp-time').textContent = clock(F.displaySeconds());
  pill.querySelector('.fp-label').textContent = f.running ? F.PHASES[f.phase] : 'Paused';
  pill.querySelector('.fp-fg').style.strokeDasharray = `${F.fraction() * 100} 100`;
}

function quickDefaults() {
  const { view, params } = parseHash();
  if (view !== 'tasks') return {};
  const k = params[0] || 'myday';
  if (k === 'myday') return { myDay: today() };
  if (k === 'important') return { important: true };
  if (M.list(k)) return { listId: k };
  return {};
}

/* ------------------------------------------------------------ shortcuts */
function shortcutsDialog() {
  modal({ title: 'Keyboard shortcuts', className: 'modal-sm', body: `<div class="kb">${SHORTCUTS.map(([k, d]) => `<div><span>${k.split(' ').map(x => (x.length <= 6 ? `<kbd>${x}</kbd>` : x)).join(' ')}</span><span>${d}</span></div>`).join('')}</div>` });
}

const NUM_ROUTES = ['#/dashboard', '#/tasks/myday', '#/calendar', '#/timeline', '#/focus', '#/habits', '#/notes', '#/diary'];
document.addEventListener('keydown', e => {
  if (e.defaultPrevented) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); return; }
  if (e.target.closest?.('input, textarea, select, [contenteditable="true"]') || e.ctrlKey || e.metaKey || e.altKey) return;
  if (document.querySelector('#layer .overlay:not(.out), .menu, .popover')) return;
  if (current?.onKey?.(e)) return;
  const k = e.key;
  if (k === 'n' || k === 'N') { e.preventDefault(); openTaskEditor(quickDefaults()); }
  else if (k === 'e' || k === 'E') { e.preventDefault(); openEventEditor({}); }
  else if (k === 'j' || k === 'J') { e.preventDefault(); openDiaryEditor(); }
  else if (k === 'p' || k === 'P') { e.preventDefault(); openPlanner(); }
  else if (k === '?') shortcutsDialog();
  else if (/^[1-8]$/.test(k)) location.hash = NUM_ROUTES[+k - 1];
});

/* ---------------------------------------------------------- onboarding */
function welcome() {
  let accent = store.state.settings.accent;
  const ACC = ['#7c5cff', '#4c8dff', '#06b6d4', '#22c55e', '#f59e0b', '#f43f5e', '#ec4899'];
  const m = modal({
    title: null, className: 'welcome',
    onClose: () => { if (!store.state.meta.onboarded) store.update(s => { s.meta.onboarded = true; }); },
    body: `<div class="wl">
      <div class="wl-logo">${LOGO}</div>
      <h2>Welcome to <span class="grad">Flowdeck</span></h2>
      <p class="muted">Tasks, calendar, timeline, focus timer, habits and notes — in one calm place that runs on your own computer.</p>
      <label class="lbl">What should we call you?</label>
      <input class="input" name="name" autofocus placeholder="Your first name">
      <label class="lbl">Pick a look</label>
      <div class="wl-row"><div class="seg" data-wl="theme"><button data-v="dark" class="on">${icon('moon', 15)}Dark</button><button data-v="light">${icon('sun', 15)}Light</button></div>
        <div class="accents">${ACC.map(c => `<button class="sw ${c === accent ? 'on' : ''}" data-accent="${c}" style="--c:${c}"></button>`).join('')}</div></div>
      <div class="wl-choice">
        <label class="radio-card"><input type="radio" name="start" value="demo" checked><span><b>${icon('sparkles', 15)}Explore with demo data</b><small>See every feature filled in. Clear it any time in Settings.</small></span></label>
        <label class="radio-card"><input type="radio" name="start" value="empty"><span><b>${icon('target', 15)}Start empty</b><small>A clean slate, ready for your real work.</small></span></label>
      </div>
      <button class="btn btn-primary btn-lg wl-go">Let’s go ${icon('arrow', 16)}</button>
    </div>`,
  });
  m.el.addEventListener('click', e => {
    const th = e.target.closest('[data-wl="theme"] button');
    if (th) {
      m.el.querySelectorAll('[data-wl="theme"] button').forEach(x => x.classList.toggle('on', x === th));
      store.update(s => { s.settings.theme = th.dataset.v; });
      applyTheme();
    }
    const ac = e.target.closest('[data-accent]');
    if (ac) {
      accent = ac.dataset.accent;
      m.el.querySelectorAll('[data-accent]').forEach(x => x.classList.toggle('on', x === ac));
      store.update(s => { s.settings.accent = accent; });
      applyTheme();
    }
    if (e.target.closest('.wl-go')) {
      const name = m.el.querySelector('[name="name"]').value.trim();
      const empty = m.el.querySelector('[name="start"]:checked').value === 'empty';
      if (empty) { const next = stripDemo(store.snapshot()); next.meta.onboarded = true; next.settings.userName = name; store.replace(next); }
      else store.update(s => { s.settings.userName = name; s.meta.onboarded = true; });
      m.close();
      confetti(innerWidth / 2, innerHeight / 3, { count: 160, spread: 1.3 });
      toast(name ? `Let’s make today count, ${name}.` : 'Let’s make today count.', { type: 'success', icon: 'sparkles' });
    }
  });
  m.el.querySelector('[name="name"]').addEventListener('keydown', e => { if (e.key === 'Enter') m.el.querySelector('.wl-go').click(); });
}

/* ------------------------------------------------------------------ boot */
async function boot() {
  if (localStorage.getItem('flowdeck:sb')) document.body.classList.add('sb-collapsed');
  if (localStorage.getItem('flowdeck:fake-notch')) document.documentElement.classList.add('fake-notch'); // testing: pretend to be an iPhone with a notch
  await store.load(seedDemo);
  applyTheme(true);
  renderTopbar();
  applyTheme(true);
  navigate();
  window.addEventListener('hashchange', navigate);
  window.addEventListener('resize', () => requestAnimationFrame(positionIndicator));
  matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => applyTheme(true));

  let pending = null;
  store.subscribe(meta => {
    if (!pending) {
      pending = { sources: new Set(), replaced: false };
      requestAnimationFrame(() => {
        const p = pending; pending = null;
        const srcs = [...p.sources];
        const merged = { source: srcs.length === 1 ? srcs[0] : srcs.every(x => x === 'panel-text') ? 'panel-text' : 'mixed', replaced: p.replaced };
        applyTheme();
        renderSidebar();
        try { current?.update?.(merged); } catch (e) { console.error(e); }
        panelUpdate(merged);
        updateFocusPill();
        updateMsIndicator();
      });
    }
    pending.sources.add(meta.source || 'app');
    if (meta.replaced) pending.replaced = true;
  });
  document.addEventListener('panel:change', () => { try { current?.update?.({ source: 'panel' }); } catch (e) { console.error(e); } });

  setInterval(() => {
    F.tick();
    updateFocusPill();
    $$('[data-live-task]').forEach(el => { const t = M.task(el.dataset.liveTask); if (t) el.textContent = clock(M.tracked(t)); });
    panelTick();
    try { current?.tick?.(); } catch (e) { console.error(e); }
    if (today() !== lastDay) { lastDay = today(); renderSidebar(); current?.update?.({ source: 'midnight' }); }
    if (++ticks % 30 === 0) refreshUrgency(); // urgency builds as time passes: brighten the glow
  }, 1000);
  setInterval(() => checkReminders(openTask), 20000);
  setTimeout(() => checkReminders(openTask), 2500);
  startAutoSync();
  onSyncState(updateMsIndicator);
  onGSyncState(updateMsIndicator);
  let lastCloudSig = '';
  onCloud(c => { const sig = c.status + c.lastSync; if (sig !== lastCloudSig) { lastCloudSig = sig; updateMsIndicator(); } });
  updateMsIndicator();
  startCloud();
  startGSync();
  if (!store.noServer) {
    startMsSync();
    setTimeout(() => resumeConnect().catch(err => console.warn('[ms-sync]', err)), 1500);
  }

  registerActions({
    plan: openPlanner, focusToggle: F.toggle, toggleTheme: () => toggleTheme(), syncAll: () => syncAll(), exportBackup,
    msSync: () => (cloudConfig() || store.state.ms.enabled ? syncEverything() : (location.hash = '#/settings')),
    shortcuts: shortcutsDialog, gotoDate, calView: showCalView,
    newNote: () => { location.hash = '#/notes'; setTimeout(() => openNote(), 200); },
    openNote: id => { location.hash = '#/notes'; setTimeout(() => openNote(id), 200); },
  });

  const boot = $('#boot');
  boot.classList.add('done');
  setTimeout(() => boot.remove(), 700);
  const linked = location.hash.startsWith('#/link?') ? await handleDeviceLink() : false;
  const phone = !linked && needsPhoneLink(); // a new iPhone Home Screen app: ask for the link first
  if (phone) setTimeout(() => pasteLinkDialog({ onSkip: () => { if (!store.state.meta.onboarded) welcome(); } }), 450);
  else if (!linked && !store.state.meta.onboarded) setTimeout(welcome, 450);
  if (!store.serverOk && !cloudConfig() && !linked && !phone) {
    const msg = store.noServer
      ? 'Your data is saved in this browser. Set up Online sync in Settings to keep it safe and use Flowdeck on your phone too.'
      : 'Running without the local server: data is saved in this browser only. Start the app with “Start Flowdeck.bat” for disk saving and calendar sync.';
    if (!store.noServer || localStorage.getItem('flowdeck:hint-online') !== today()) {
      localStorage.setItem('flowdeck:hint-online', today());
      setTimeout(() => toast(msg, { type: store.noServer ? 'info' : 'warn', timeout: 10000, action: store.noServer ? { label: 'Set up', fn: () => { location.hash = '#/settings'; } } : undefined }), 1200);
    }
  }
  window.flowdeck = { store, M }; // handy for debugging in DevTools
  // Offline support when hosted online (https); never on the local dev server
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
}

boot().catch(err => {
  console.error(err);
  $('#boot')?.remove();
  document.body.insertAdjacentHTML('beforeend', `<div class="fatal"><h2>Flowdeck could not start</h2><pre>${esc(err.stack || err.message)}</pre></div>`);
});
