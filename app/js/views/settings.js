// Settings: appearance, productivity defaults, notifications, calendars & sync, data.
import { store, blankState } from '../store.js';
import * as M from '../model.js';
import { esc, fmt, download, pickFile, today, paint } from '../util.js';
import { icon } from '../icons.js';
import { toast, confirmDialog, menu } from '../ui.js';
import { eventsToICS, icsToEvents } from '../ics.js';
import { syncAll, startAutoSync, feedCheckedAt } from '../feeds.js';
import { subscribeDialog } from './calendar.js';
import { enableNotifications } from '../reminders.js';
import { stripDemo } from '../seed.js';
import { resetDashboard } from './dashboard.js';
import { msCardHTML, bindMsCard, onMsClick } from './mssettings.js';
import { cloudCardHTML, bindCloudCard, onCloudClick } from './cloudsettings.js';
import { onSyncState } from '../mssync.js';
import { onGSyncState } from '../gsync.js';
import { onCloud, cloudConfig, cloud, deviceLink } from '../cloud.js';

let root, view;
const refresh = () => { if (root?.isConnected) view?.update({ source: 'ms-state' }); };
onSyncState(refresh);
onGSyncState(refresh);
let lastCloud = '';
onCloud(c => { const sig = c.status + c.error; if (sig !== lastCloud) { lastCloud = sig; refresh(); } });
const ACCENTS = ['#7c5cff', '#4c8dff', '#06b6d4', '#14b8a6', '#22c55e', '#f59e0b', '#f97316', '#f43f5e', '#ec4899', '#a855f7'];

export const SHORTCUTS = [
  ['Ctrl K', 'Command palette / search'], ['N', 'New task'], ['E', 'New event'], ['J', 'New diary entry'], ['P', 'Plan my day'], ['/', 'Focus the quick-add box'],
  ['1 – 8', 'Dashboard, My Day, Calendar, Timeline, Focus, Habits, Notes, Diary'], ['Esc', 'Close panel / dialog'], ['?', 'Show shortcuts'],
  ['T / ← / →', 'Calendar: today / previous / next'], ['D W X M Y A', 'Calendar: day, week, work week, month, year, agenda'], ['F', 'Calendar: fit all 24 hours'], ['Space', 'Focus: start / pause'],
];

export default {
  mount(host) {
    root = host;
    view = this;
    root.addEventListener('click', onClick);
    root.addEventListener('change', onChange);
    bindMsCard(root, () => this.update());
    bindCloudCard(root, () => this.update());
    root.addEventListener('input', e => { if (e.target.name === 'userName') store.update(s => { s.settings.userName = e.target.value; }, { source: 'settings-text' }); });
    this.update({ first: true });
  },
  update(meta = {}) {
    if (!root?.isConnected || meta.source === 'settings-text') return;
    const s = store.state.settings;
    const seg = (name, val, opts) => `<div class="seg" data-seg="${name}">${opts.map(([v, l]) => `<button data-v="${v}" class="${String(val) === String(v) ? 'on' : ''}">${l}</button>`).join('')}</div>`;
    const sw = (name, val, label, hint = '') => `<label class="set-row"><div><b>${label}</b>${hint ? `<span>${hint}</span>` : ''}</div><input type="checkbox" class="switch" name="${name}" ${val ? 'checked' : ''}></label>`;
    const cals = store.state.calendars;
    const scroll = root.scrollTop;
    const html = `
    <header class="view-head" style="--c:#94a3b8">
      <div class="vh-title"><span class="vh-icon">${icon('settings', 22)}</span><div><h1>Settings</h1><p class="vh-sub">Make Flowdeck yours.</p></div></div>
    </header>
    <div class="settings ${meta.first ? 'anim' : ''}">
      <section class="card set-card" style="--i:0">
        <h3>${icon('palette', 17)}Appearance</h3>
        <label class="set-row"><div><b>Your name</b><span>Used in the dashboard greeting</span></div><input class="input sm" name="userName" value="${esc(s.userName)}" placeholder="Your first name"></label>
        <div class="set-row"><div><b>Theme</b></div>${seg('theme', s.theme, [['dark', 'Dark'], ['light', 'Light'], ['auto', 'System']])}</div>
        <div class="set-row"><div><b>Accent colour</b></div><div class="accents">${ACCENTS.map(c => `<button class="sw ${s.accent === c ? 'on' : ''}" data-accent="${c}" style="--c:${c}"></button>`).join('')}<label class="sw custom" style="--c:${s.accent}" data-tip="Custom colour"><input type="color" name="accent" value="${s.accent}"></label></div></div>
        <div class="set-row"><div><b>Animations</b><span>Reduced keeps things calm and fast</span></div>${seg('motion', s.motion, [['full', 'Full'], ['reduced', 'Reduced']])}</div>
        <div class="set-row"><div><b>Time format</b></div>${seg('timeFormat', s.timeFormat, [['auto', 'Auto'], ['12', '12-hour'], ['24', '24-hour']])}</div>
        <div class="set-row"><div><b>Week starts on</b></div>${seg('weekStart', s.weekStart, [[1, 'Monday'], [0, 'Sunday']])}</div>
      </section>

      <section class="card set-card" style="--i:1">
        <h3>${icon('zap', 17)}Productivity</h3>
        <div class="set-row"><div><b>Working hours</b><span>Used for free-time, capacity and auto time-blocking</span></div>
          <div class="hours"><select name="dayStart">${Array.from({ length: 24 }, (_, i) => `<option value="${i}" ${s.dayStart === i ? 'selected' : ''}>${String(i).padStart(2, '0')}:00</option>`).join('')}</select><span>to</span>
          <select name="dayEnd">${Array.from({ length: 24 }, (_, i) => i + 1).map(i => `<option value="${i}" ${s.dayEnd === i ? 'selected' : ''}>${String(i).padStart(2, '0')}:00</option>`).join('')}</select></div></div>
        ${sw('autoMyDay', s.autoMyDay, 'Show due & overdue tasks in My Day', 'Like Outlook’s “today” view — nothing due slips through')}
        ${sw('newOnTop', s.newOnTop, 'Add new tasks to the top of lists')}
        ${sw('urgencyGlow', s.urgencyGlow !== false, 'Urgency glow', 'Tasks glow warmer and brighter as their deadline gets closer')}
        ${sw('confetti', s.confetti, 'Celebrations', 'Confetti when you complete tasks and clear your day')}
        ${sw('sounds', s.sounds, 'Sounds', 'Soft chimes for completions, timers and reminders')}
      </section>

      <section class="card set-card" style="--i:2">
        <h3>${icon('bell', 17)}Notifications</h3>
        <div class="set-row"><div><b>Desktop notifications</b><span>${!('Notification' in window) ? 'Not supported in this browser' : Notification.permission === 'granted' && s.notifications ? 'On — reminders and event alerts appear even when the window is in the background' : Notification.permission === 'denied' ? 'Blocked in the browser — allow notifications for localhost in the site settings' : 'Off — reminders only show inside the app'}</span></div>
          ${window.Notification?.permission === 'granted' && s.notifications ? `<button class="btn btn-ghost btn-sm" data-act="notif-off">Turn off</button>` : `<button class="btn btn-primary btn-sm" data-act="notif">${icon('bell', 14)}Enable</button>`}</div>
        <div class="set-row"><div><b>Test it</b><span>Sends a sample reminder</span></div><button class="btn btn-ghost btn-sm" data-act="notif-test">Send test</button></div>
        <p class="muted small">Reminders work while Flowdeck is open (it can stay minimised). See ROADMAP.md for background notifications.</p>
      </section>

      ${cloudCardHTML(3)}

      ${store.noServer ? '' : msCardHTML(3)}

      <section class="card set-card wide" style="--i:4">
        <h3>${icon('calendar', 17)}Calendars &amp; sync</h3>
        <div class="cal-rows">${cals.map(c => {
          const f = store.state.feeds[c.id];
          const n = store.state.events.filter(e => e.calendarId === c.id).length;
          return `<div class="cal-row" style="--c:${c.color}"><i class="dot"></i><div><b>${esc(c.name)}</b><span>${c.type === 'ics' ? `${f?.error ? `<em class="err">${esc(f.error)}</em>` : feedCheckedAt(c.id) ? `${f.events.length} events · synced ${fmt(new Date(feedCheckedAt(c.id)), { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}` : 'Not synced yet'}` : M.syncedLabel(c) ? `${n} events · two-way with ${M.syncedLabel(c)}${c.canEdit === false ? ' (read-only)' : ''}` : `Local · ${n} events`}</span></div>
            ${c.type === 'ics' ? `<span class="badge">Subscribed</span>` : M.syncedLabel(c) ? `<span class="badge ok">${icon('cloud-sync', 12)}${M.syncedLabel(c)}</span>` : '<span class="badge soft">Local</span>'}
            <label class="cb-wrap" data-tip="Visible"><input type="checkbox" class="switch" data-vis="${c.id}" ${c.visible !== false ? 'checked' : ''}></label></div>`;
        }).join('')}</div>
        <div class="btn-row">
          <button class="btn btn-primary" data-act="subscribe">${icon('link', 15)}Subscribe to Outlook / Google</button>
          <button class="btn btn-ghost" data-act="sync">${icon('refresh', 15)}Sync now</button>
          <button class="btn btn-ghost" data-act="import-ics">${icon('upload', 15)}Import .ics file</button>
          <button class="btn btn-ghost" data-act="export-ics">${icon('download', 15)}Export .ics</button>
        </div>
        <div class="set-row"><div><b>Refresh subscriptions every</b></div><select name="feedInterval">${[5, 15, 30, 60, 180].map(n => `<option value="${n}" ${+s.feedInterval === n ? 'selected' : ''}>${n < 60 ? n + ' minutes' : n / 60 + ' hour' + (n > 60 ? 's' : '')}</option>`).join('')}</select></div>
        <div class="callout">${icon('info', 16)}<div><b>Subscriptions are one-way.</b> Calendars added with a link (Outlook “Publish a calendar”, Google “secret iCal address”) only come <i>into</i> Flowdeck and refresh automatically. For two-way sync use <b>Google Calendar</b> in Online sync above${store.noServer ? '' : ' or <b>Microsoft 365</b>'} (or Export .ics).</div></div>
      </section>

      <section class="card set-card wp-card" style="--i:5">
        <h3>${icon('monitor', 17)}Desktop wallpaper</h3>
        <p class="muted small">Put your day on your desktop with <b>Wallpaper Engine</b> (on Steam): the time, what’s next, today’s schedule, the week ahead, and tasks that glow as their deadlines get close.</p>
        <div class="set-row"><div><b>Keep it in sync</b><span>${cloudConfig() ? 'Copy the device link and paste it into the wallpaper’s <b>Device link</b> setting in Wallpaper Engine. It then checks for changes every few minutes.' : 'Set up <b>Online sync</b> first. Until then the wallpaper shows a snapshot from when you download it.'}</span></div>${cloudConfig() ? `<button class="btn btn-ghost btn-sm" data-act="wallpaper-link">${icon('copy', 14)}Copy device link</button>` : '<span class="badge soft">Snapshot</span>'}</div>
        <div class="btn-row">
          <button class="btn btn-primary" data-act="wallpaper">${icon('download', 15)}Download wallpaper</button>
          <button class="btn btn-ghost" data-act="wallpaper-preview">${icon('monitor', 15)}Preview</button>
          <button class="btn btn-ghost" data-act="wallpaper-html">${icon('download', 15)}Just the HTML file</button>
        </div>
        <details class="howto"><summary>${icon('info', 14)}How to install and link it</summary>
          <ol class="steps-ol">
            <li>Unzip <b>flowdeck-wallpaper.zip</b>. You get a folder called <b>flowdeck</b>.</li>
            <li>Move that folder into Wallpaper Engine’s <b>projects\\myprojects</b> folder (replace the old one if it’s there). Usually that’s <code>C:\\Program Files (x86)\\Steam\\steamapps\\common\\wallpaper_engine\\projects\\myprojects</code>.</li>
            <li>Restart Wallpaper Engine and pick <b>Flowdeck</b> from your installed wallpapers.</li>
            <li>Back here, tap <b>Copy device link</b>. In Wallpaper Engine, paste it into <b>Device link</b> at the top of the wallpaper’s settings on the right.</li>
          </ol>
          <p class="muted small">Or: in Wallpaper Engine choose <b>Wallpaper Editor → Create Wallpaper</b> and drag in the HTML file (from “Just the HTML file”), then add a text property named <code>devicelink</code> to paste the link into.</p>
        </details>
        <p class="muted small">The file itself holds no key: the link lives only in Wallpaper Engine on this PC. Still, keep the link to yourself, as it opens your Flowdeck data. If it leaks, use <b>Change my key</b>.</p>
      </section>
      <section class="card set-card" style="--i:6">
        <h3>${icon('database', 17)}Your data</h3>
        <div class="set-row"><div><b>Storage</b><span>${[
          cloudConfig() ? 'Synced online to your Google Drive (folder “Flowdeck”), with a dated backup every day (last 14 kept).' : '',
          store.serverOk ? 'Saved to <code>data/db.json</code> next to the app, with a dated backup every day (last 30 kept).' : '',
          !cloudConfig() && !store.serverOk ? (store.noServer ? 'Kept in this browser only. Set up <b>Online sync</b> above to keep it safe and use it on your phone.' : 'The local server is not running, so data is kept in this browser only. Start Flowdeck with “Start Flowdeck.bat”.') : '',
        ].filter(Boolean).join(' ')}</span></div>${cloudConfig() ? `<span class="badge ${cloud.status === 'idle' ? 'ok' : 'warn'}">Online</span>` : `<span class="badge ${store.serverOk ? 'ok' : 'warn'}">${store.serverOk ? 'On disk' : 'Browser only'}</span>`}</div>
        <div class="btn-row">
          <button class="btn btn-ghost" data-act="export">${icon('download', 15)}Export backup</button>
          <button class="btn btn-ghost" data-act="import">${icon('upload', 15)}Restore backup</button>
          <button class="btn btn-ghost" data-act="dash-reset">${icon('dashboard', 15)}Reset dashboard layout</button>
        </div>
        ${store.state.meta.demo ? `<div class="callout warn">${icon('sparkles', 16)}<div>You are looking at <b>demo data</b>. Clear it when you are ready to start for real — your settings stay.<br><button class="btn btn-primary btn-sm" data-act="clear-demo">Clear demo data</button></div></div>` : ''}
        <div class="danger-zone"><button class="btn btn-ghost danger" data-act="reset">${icon('trash', 15)}Erase everything</button></div>
      </section>

      <section class="card set-card" style="--i:7">
        <h3>${icon('keyboard', 17)}Keyboard shortcuts</h3>
        <div class="kb">${SHORTCUTS.map(([k, d]) => `<div><span>${k.split(' ').map(x => (x.length <= 6 ? `<kbd>${x}</kbd>` : x)).join(' ')}</span><span>${d}</span></div>`).join('')}</div>
      </section>
    </div>`;
    // keep what you're typing or looking at: only repaint when something on the page changed
    if (root.contains(document.activeElement) && document.activeElement.matches('input:not([type=checkbox]), textarea, select') && !meta.first) return;
    if (!paint(root, html, { animate: !!meta.first })) return;
    root.scrollTop = scroll;
  },
};

function onClick(e) {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.ms) { onMsClick(b, () => view?.update()); return; }
  if (b.dataset.cloud) { onCloudClick(b, () => view?.update()); return; }
  const segEl = b.closest('[data-seg]');
  if (segEl) {
    const k = segEl.dataset.seg;
    let v = b.dataset.v;
    if (k === 'weekStart') v = +v;
    store.update(s => { s.settings[k] = v; });
    return;
  }
  if (b.dataset.accent) { store.update(s => { s.settings.accent = b.dataset.accent; }); return; }
  switch (b.dataset.act) {
    case 'notif': enableNotifications().then(p => toast(p === 'granted' ? 'Notifications enabled' : 'Notifications were not allowed', { type: p === 'granted' ? 'success' : 'warn' })); break;
    case 'notif-off': store.update(s => { s.settings.notifications = false; }); break;
    case 'notif-test': import('../reminders.js').then(m => m.notify('Flowdeck reminder', 'This is what reminders look like.')); break;
    case 'subscribe': subscribeDialog(); break;
    case 'sync': syncAll(); break;
    case 'import-ics': importICS(b); break;
    case 'export-ics': {
      const evs = store.state.events.filter(ev => M.calendar(ev.calendarId)?.type === 'local');
      const tasks = store.state.tasks.filter(t => !M.isDone(t) && t.due);
      menu(b, [
        { label: `Events only (${evs.length})`, icon: 'calendar', fn: () => download(`flowdeck-${today()}.ics`, eventsToICS(evs), 'text/calendar') },
        { label: `Events + task due dates (${evs.length + tasks.length})`, icon: 'check-circle', fn: () => download(`flowdeck-${today()}.ics`, eventsToICS(evs, tasks), 'text/calendar') },
      ]);
      break;
    }
    case 'wallpaper-link': {
      const link = deviceLink();
      if (!link) { toast('Set up Online sync first.', { type: 'warn' }); break; }
      navigator.clipboard?.writeText(link)
        .then(() => toast('Device link copied. In Wallpaper Engine, select Flowdeck and paste it into “Device link”.', { type: 'success', icon: 'copy', timeout: 8000 }))
        .catch(() => toast('Couldn’t copy. Use Online sync → Copy device link instead.', { type: 'warn' }));
      break;
    }
    case 'wallpaper': case 'wallpaper-html': case 'wallpaper-preview': {
      const html = b.dataset.act === 'wallpaper-html', prev = b.dataset.act === 'wallpaper-preview';
      b.disabled = true;
      import('../wallpaper.js')
        .then(m => (prev ? m.previewWallpaper() : m.downloadWallpaper(html ? 'html' : 'zip')))
        .then(() => { if (!prev) toast(html ? 'Wallpaper page downloaded' : 'Wallpaper downloaded. Unzip it into Wallpaper Engine’s myprojects folder.', { type: 'success', icon: 'monitor', timeout: 7000 }); })
        .catch(err => toast(`Couldn’t build the wallpaper: ${err.message}`, { type: 'error' }))
        .finally(() => { b.disabled = false; });
      break;
    }
    case 'export': exportBackup(); break;
    case 'import': importBackup(); break;
    case 'dash-reset': resetDashboard(); toast('Dashboard layout reset', { type: 'success' }); break;
    case 'clear-demo': confirmDialog('Remove all demo tasks, events, habits and notes? Your settings stay.', { ok: 'Clear demo data', danger: true }).then(ok => {
      if (!ok) return;
      const snap = store.snapshot();
      const next = stripDemo(store.snapshot());
      store.replace(next);
      toast('Demo data cleared. Fresh start!', { type: 'success', action: { label: 'Undo', fn: () => store.restore(snap) } });
    }); break;
    case 'reset': confirmDialog('This deletes every task, event, habit, note and setting. A backup file will download first.', { title: 'Erase everything?', ok: 'Erase', danger: true }).then(ok => {
      if (!ok) return;
      exportBackup();
      const fresh = blankState();
      fresh.meta.onboarded = true;
      store.replace(fresh);
      toast('Everything erased. A backup was downloaded.', { type: 'success' });
    }); break;
  }
}

function onChange(e) {
  const el = e.target;
  if (el.dataset.vis) { store.update(s => { s.calendars.find(c => c.id === el.dataset.vis).visible = el.checked; }); return; }
  const n = el.name;
  if (!n || n === 'userName') return;
  if (el.type === 'checkbox') store.update(s => { s.settings[n] = el.checked; });
  else if (n === 'accent') store.update(s => { s.settings.accent = el.value; });
  else if (n === 'dayStart' || n === 'dayEnd') {
    store.update(s => { s.settings[n] = +el.value; if (s.settings.dayEnd <= s.settings.dayStart) s.settings.dayEnd = Math.min(24, s.settings.dayStart + 1); });
  } else if (n === 'feedInterval') { store.update(s => { s.settings.feedInterval = +el.value; }); startAutoSync(); }
}

export function exportBackup() {
  download(`flowdeck-backup-${today()}.json`, JSON.stringify(store.state, null, 2));
  toast('Backup downloaded', { type: 'success', icon: 'download' });
}

async function importBackup() {
  const f = await pickFile('.json,application/json');
  if (!f) return;
  let data;
  try { data = JSON.parse(f.text); } catch { toast('That file is not valid JSON.', { type: 'error' }); return; }
  if (!data || !Array.isArray(data.tasks)) { toast('That does not look like a Flowdeck backup.', { type: 'error' }); return; }
  if (!(await confirmDialog(`Replace everything with “${f.name}”? (${data.tasks.length} tasks, ${data.events?.length || 0} events)`, { ok: 'Restore', danger: true }))) return;
  const snap = store.snapshot();
  store.replace(data);
  toast('Backup restored', { type: 'success', action: { label: 'Undo', fn: () => store.restore(snap) } });
}

async function importICS(anchor) {
  const f = await pickFile('.ics,text/calendar');
  if (!f) return;
  let evs;
  try { evs = icsToEvents(f.text); } catch { evs = []; }
  if (!evs.length) { toast('No events found in that file.', { type: 'warn' }); return; }
  const cals = M.localCalendars();
  menu(anchor, [{ header: `Import ${evs.length} events into…` }, ...cals.map(c => ({ label: c.name, swatch: c.color, fn: () => {
    const existing = new Set(store.state.events.map(x => x.uid).filter(Boolean));
    const fresh = evs.filter(x => !existing.has(x.uid));
    store.update(s => { for (const x of fresh) s.events.push({ ...x, id: 'i' + Math.random().toString(36).slice(2, 10), calendarId: c.id }); });
    toast(`Imported ${fresh.length} events${evs.length - fresh.length ? ` (${evs.length - fresh.length} already there)` : ''}`, { type: 'success', icon: 'calendar' });
  } }))]);
}
