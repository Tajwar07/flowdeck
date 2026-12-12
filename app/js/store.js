// Central state: one JSON document, saved to the local server (data/db.json)
// and mirrored to localStorage so nothing is lost if the server is closed.

const LS_KEY = 'flowdeck:db';
const PREFS_KEY = 'flowdeck:prefs';
const HDR = { 'X-Flowdeck': '1' };

export const DEFAULT_SETTINGS = {
  userName: '',
  theme: 'dark', accent: '#7c5cff', motion: 'full', timeFormat: 'auto', weekStart: 1,
  dayStart: 8, dayEnd: 18,
  autoMyDay: true, newOnTop: false, confetti: true, sounds: true, notifications: false,
  feedInterval: 30, showTasksInCalendar: true, calView: 'week', ganttZoom: 'week', ganttGroup: 'list', ganttDone: false,
  defaultCalendar: 'personal', showDiaryInCalendar: true, urgencyGlow: true,
  focus: { mode: 'pomodoro', work: 25, short: 5, long: 15, longEvery: 4, flowRatio: 5, autoBreak: true, autoFocus: false, noise: '', noiseVol: 0.35, dailyGoal: 120 },
  listPrefs: {},
};

export const DASH_WIDGETS = ['hero', 'ring', 'stats', 'agenda', 'gantt', 'matrix', 'chart', 'deadlines', 'habits', 'insights', 'scratch'];

/** Microsoft 365 sync bookkeeping (see mssync.js). No secrets live here. */
export function blankMs() {
  return {
    enabled: false, clientId: '', tenant: 'common', account: null, needsReauth: false,
    remote: { calendars: [], lists: [], at: null },
    lists: {},                       // To Do list id → { delta, expand }
    index: { events: {}, tasks: {} },  // Microsoft id → { local, cal|list, title }: finds local deletions
    ops: [],                         // queued series deletions
    held: null, allowDeletes: false, // big deletions wait for you to confirm
    lastSync: null, lastPull: null, error: null, log: [],
  };
}

/** Google Calendar sync bookkeeping (see gsync.js). */
export function blankG() {
  return {
    enabled: false, remote: { calendars: [], at: null },
    index: {},          // "calendarId|eventId" → { local, cal, id, title }: finds local deletions
    ops: [],            // queued series deletions
    held: null, allowDeletes: false,
    lastSync: null, lastPull: null, error: null, log: [],
    rem: { on: false, cal: null, map: {} }, // task reminders mirrored to a Google calendar (taskId → { id, at, title })
  };
}

export function blankState() {
  return {
    version: 2, // 2: diary, head tasks (parentId), urgency curves
    meta: { createdAt: Date.now(), updatedAt: Date.now(), demo: false, onboarded: false },
    settings: structuredClone(DEFAULT_SETTINGS),
    lists: [{ id: 'inbox', name: 'Tasks', icon: '📥', color: '#7c5cff', system: true, order: 0 }],
    tasks: [],
    events: [],
    calendars: [
      { id: 'personal', name: 'My calendar', color: '#7c5cff', type: 'local', visible: true },
      { id: 'blocks', name: 'Time blocks', color: '#2ed3a0', type: 'local', visible: true },
    ],
    feeds: {},
    habits: [],
    notes: [],
    diary: [],
    sessions: [],
    focus: { phase: 'focus', running: false, startedAt: null, elapsed: 0, taskId: null, cycle: 0, flowBreak: 0 },
    dashboard: { order: DASH_WIDGETS.slice(), hidden: [] },
    scratch: '',
    ms: blankMs(),
    g: blankG(),
  };
}

export function migrate(d) {
  const b = blankState();
  if (!d || typeof d !== 'object') return b;
  const s = { ...b, ...d };
  s.version = Math.max(b.version, +d.version || 0);
  s.meta = { ...b.meta, ...(d.meta || {}) };
  s.settings = { ...b.settings, ...(d.settings || {}) };
  s.settings.focus = { ...b.settings.focus, ...(d.settings?.focus || {}) };
  s.settings.listPrefs ||= {};
  s.focus = { ...b.focus, ...(d.focus || {}) };
  s.dashboard = { ...b.dashboard, ...(d.dashboard || {}) };
  for (const w of DASH_WIDGETS) if (!s.dashboard.order.includes(w)) s.dashboard.order.push(w);
  s.dashboard.order = s.dashboard.order.filter(w => DASH_WIDGETS.includes(w));
  for (const k of ['lists', 'tasks', 'events', 'calendars', 'habits', 'notes', 'diary', 'sessions']) if (!Array.isArray(s[k])) s[k] = b[k];
  for (const e of s.diary) { e.tags ||= []; e.time ??= null; e.end ??= null; }
  if (!s.lists.some(l => l.id === 'inbox')) s.lists.unshift(b.lists[0]);
  for (const c of b.calendars) if (!s.calendars.some(x => x.id === c.id)) s.calendars.push(c);
  for (const t of s.tasks) {
    t.steps ||= []; t.tags ||= []; t.dependsOn ||= [];
    t.priority ??= 0; t.status ||= 'todo'; t.tracked ||= 0; t.title ??= ''; t.parentId ??= null;
  }
  for (const hb of s.habits) hb.log ||= {};
  s.feeds ||= {};
  const bm = blankMs();
  s.ms = { ...bm, ...(d.ms || {}) };
  s.ms.remote = { ...bm.remote, ...(s.ms.remote || {}) };
  s.ms.index = { events: {}, tasks: {}, ...(s.ms.index || {}) };
  s.ms.lists ||= {}; s.ms.ops ||= []; s.ms.log ||= [];
  const bg = blankG();
  s.g = { ...bg, ...(d.g || {}) };
  s.g.remote = { ...bg.remote, ...(s.g.remote || {}) };
  s.g.index ||= {}; s.g.ops ||= []; s.g.log ||= [];
  s.g.rem = { ...bg.rem, ...(s.g.rem || {}) };
  s.g.rem.map ||= {};
  return s;
}

const listeners = new Set();
const statusListeners = new Set();
let saveTimer = null;

export const store = {
  state: null,
  rev: 0,
  serverOk: false,
  noServer: false, // hosted as plain files (e.g. GitHub Pages): never try the local server
  status: 'saved',
  diskStatus: 'saved',
  cloudStatus: null, // set by cloud.js when online sync is on
  firstRun: false,

  subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  onStatus(fn) { statusListeners.add(fn); fn(this.status); },

  async load(seed) {
    let server = null, local = null;
    try {
      const r = await fetch('api/data', { headers: HDR, cache: 'no-store' });
      if (r.ok && (r.headers.get('content-type') || '').includes('json')) { server = await r.json(); this.serverOk = true; }
      else if (r.status === 404 || r.status === 405 || r.ok) this.noServer = true; // static host
    } catch { /* opened without the server */ }
    try { local = JSON.parse(localStorage.getItem(LS_KEY) || 'null'); } catch { local = null; }

    let data = server;
    if (local && (!server || (local.meta?.updatedAt || 0) > (server.meta?.updatedAt || 0))) data = local;
    if (!data) { data = blankState(); seed?.(data); this.firstRun = true; }
    this.state = migrate(data);
    if (this.firstRun || data === local) this._queueSave();
    this._prefs();
    return this.state;
  },

  update(fn, meta = {}) {
    fn(this.state);
    this.state.meta.updatedAt = Date.now();
    this.rev++;
    this._emit(meta);
    this._queueSave();
  },

  replace(next, meta = {}) {
    this.state = migrate(next);
    this.state.meta.updatedAt = Date.now();
    this.rev++;
    this._emit({ ...meta, replaced: true });
    this._queueSave();
  },

  snapshot() { return structuredClone(this.state); },
  restore(snap) { this.replace(snap, { source: 'undo' }); },

  /** Tests only: keep everything in memory, never touch the server or localStorage. */
  memoryOnly(state) {
    this.saveNow = async () => {};
    this._queueSave = () => {};
    this.mirror = () => {};
    this._prefs = () => {};
    this.state = migrate(state || blankState());
    this.state.meta.onboarded = true;
    this.rev++;
  },

  _emit(meta) { for (const fn of listeners) { try { fn(meta); } catch (e) { console.error(e); } } },
  _setStatus(s) { this.diskStatus = s; this._status(); },
  setCloudStatus(s) { this.cloudStatus = s; this._status(); },
  _status() {
    // with online sync, the online state is what matters; otherwise the local disk
    const s = this.cloudStatus ? (this.cloudStatus === 'saved' && this.diskStatus === 'saving' && !this.noServer ? 'saving' : this.cloudStatus) : this.diskStatus;
    this.status = s;
    for (const fn of statusListeners) fn(s);
  },

  _queueSave() {
    clearTimeout(saveTimer);
    this._setStatus('saving');
    saveTimer = setTimeout(() => this.saveNow(), 450);
  },

  _prefs() {
    const { theme, accent, motion } = this.state.settings;
    try { localStorage.setItem(PREFS_KEY, JSON.stringify({ theme, accent, motion })); } catch { /* ignore */ }
  },

  mirror() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(this.state)); } catch { /* quota: server copy still works */ }
    this._prefs();
  },

  async saveNow() {
    clearTimeout(saveTimer);
    const body = JSON.stringify(this.state);
    try { localStorage.setItem(LS_KEY, body); } catch { /* ignore */ }
    this._prefs();
    if (this.noServer) { this._setStatus('local'); return; } // kept in this browser (and online, if set up)
    try {
      const r = await fetch('api/data', { method: 'PUT', headers: { ...HDR, 'Content-Type': 'application/json' }, body });
      if (!r.ok) throw new Error('save failed');
      this.serverOk = true;
      this._setStatus('saved');
    } catch {
      this.serverOk = false;
      this._setStatus('local');
    }
  },
};

window.addEventListener('beforeunload', () => { if (store.state) store.mirror(); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && store.state && store.status === 'saving') store.saveNow(); });
