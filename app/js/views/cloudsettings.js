// Settings → Online sync: set up the Google Apps Script, link devices,
// and choose Google calendars for two-way sync.
import { store } from '../store.js';
import * as M from '../model.js';
import { esc } from '../util.js';
import { icon } from '../icons.js';
import { modal, toast, confirmDialog, menu } from '../ui.js';
import { stripDemo } from '../seed.js';
import { cloud, cloudConfig, connectCloud, disconnectCloud, cloudSync, deviceLink, newKey, updateKey, SCRIPT_URL_RE } from '../cloud.js';
import * as G from '../gsync.js';
import { ago } from './mssettings.js';
import { addPhoneDialog, installGuide, isIOS, isStandalone, parseDeviceLink } from '../phonelink.js';

const PENDING = 'flowdeck:pendingkey';
const ROTATE = 'flowdeck:rotatekey'; // a new key made by "Change my key", until this device switches to it
let logOpen = false;
const isLocalHost = () => /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);

/* ------------------------------------------------------------------ card */
export function cloudCardHTML(i) {
  const cfg = cloudConfig();
  if (!cfg) {
    return `<section class="card set-card wide ms-card cloud-card" style="--i:${i}">
      <h3>${icon('cloud', 17)}Online sync <span class="badge soft">Google Drive · Google Calendar</span></h3>
      <div class="ms-intro">
        <div class="ms-points">
          <div><span class="ms-pi" style="--c:#4c8dff">${icon('layers', 16)}</span><p><b>Your phone too</b><span>The same tasks, events, habits and notes on every device. Works offline and catches up when you’re back.</span></p></div>
          <div><span class="ms-pi" style="--c:#2ed3a0">${icon('calendar', 16)}</span><p><b>Google Calendar, both ways</b><span>Events you add or move here show up in Google Calendar, and the other way round.</span></p></div>
          <div><span class="ms-pi" style="--c:#ffb547">${icon('eye-off', 16)}</span><p><b>Yours alone</b><span>A small script in your own Google account. Your data is a file in your Google Drive, with daily backups.</span></p></div>
        </div>
        <div class="ms-cta">
          <button class="btn btn-primary" data-cloud="setup">${icon('cloud', 15)}Set up online sync</button>
          <button class="btn-link small" data-cloud="link">Already set up on another device?</button>
        </div>
      </div>
    </section>`;
  }
  const g = store.state.g;
  const busy = cloud.status === 'syncing' || G.isGSyncing();
  const err = cloud.status === 'error' || cloud.status === 'offline';
  const state = busy ? `<span class="ms-state busy">${icon('refresh', 13, 'spin')}Syncing…</span>`
    : cloud.status === 'offline' ? `<span class="ms-state warn">${icon('cloud-off', 13)}Offline · changes kept here</span>`
    : err ? `<span class="ms-state bad">${icon('alert', 13)}Not synced</span>`
    : `<span class="ms-state ok">${icon('check', 13)}Synced ${ago(cloud.lastSync)}</span>`;
  const email = cfg.email || cloud.email || '';
  const linked = id => store.state.calendars.find(c => c.type === 'google' && c.gId === id);
  return `<section class="card set-card wide ms-card cloud-card on" style="--i:${i}">
    <div class="ms-head">
      <span class="ms-avatar gg">${icon('cloud', 20)}</span>
      <div class="ms-who"><b>Online sync</b><span>${esc(email || 'Your Google account')}</span></div>
      <span class="grow"></span>
      ${state}
      <button class="btn btn-ghost btn-sm" data-cloud="sync" ${busy ? 'disabled' : ''}>${icon('refresh', 14)}Sync now</button>
      <button class="icon-btn sm" data-cloud="more" aria-label="More">${icon('more', 16)}</button>
    </div>
    ${cloud.errorCode === 'bad_key' ? `<div class="callout warn">${icon('alert', 16)}<div><b>This device’s key no longer works.</b> It was probably changed on another device. Your changes are kept here; enter the new key (or open a new device link) and everything syncs again.
        <div class="btn-row"><button class="btn btn-primary btn-sm" data-cloud="rekey">${icon('edit', 14)}Enter the new key</button></div></div></div>`
      : err && cloud.status !== 'offline' ? `<div class="callout warn">${icon('alert', 16)}<div>${esc(cloud.error || 'Online sync failed.')}</div></div>` : ''}
    <div class="ms-cols">
      <div class="ms-col">
        <h4>${icon('calendar', 15)}Google Calendar</h4>
        ${!g.enabled ? `<p class="muted small">Sync your Google calendars both ways. Your Outlook link (Settings → Calendars) keeps working alongside.</p>
          <button class="btn btn-primary btn-sm" data-cloud="g-on">${icon('calendar-plus', 14)}Turn on Google Calendar sync</button>`
        : `${g.held ? `<div class="callout danger ms-held">${icon('trash', 16)}<div><b>Delete ${g.held.count} events in Google Calendar too?</b> They were removed in Flowdeck${g.held.titles?.length ? ` (for example ${g.held.titles.slice(0, 3).map(t => `“${esc(t)}”`).join(', ')})` : ''}.
            <div class="btn-row"><button class="btn btn-danger btn-sm" data-cloud="held-yes">Delete them in Google</button><button class="btn btn-ghost btn-sm" data-cloud="held-no">Keep them (bring them back)</button></div></div></div>` : ''}
          ${g.error ? `<div class="callout warn">${icon('alert', 16)}<div>${esc(g.error)}</div></div>` : ''}
          ${(g.remote.calendars || []).length ? g.remote.calendars.filter(rc => rc.id !== g.rem?.cal).map(rc => {
            const on = linked(rc.id);
            return `<label class="ms-row ${on ? 'on' : ''}" style="--c:${esc(on?.color || rc.color || '#2ed3a0')}">
              <i class="dot"></i><span class="ms-name">${esc(rc.name)}</span>
              ${rc.primary ? '<span class="badge soft">Main</span>' : ''}${rc.canEdit ? '' : '<span class="badge">Read-only</span>'}
              <input type="checkbox" class="switch" data-gcal="${esc(rc.id)}" ${on ? 'checked' : ''}></label>`;
          }).join('') : '<p class="muted small">Loading your calendars…</p>'}
          <div class="ms-default"><span>New events go to</span><select name="defaultCalendar">${M.localCalendars().map(c => `<option value="${esc(c.id)}" ${M.defaultCalendarId() === c.id ? 'selected' : ''}>${esc(c.name)}${M.syncedLabel(c) ? ` (${M.syncedLabel(c)})` : ''}</option>`).join('')}</select></div>
          <label class="ms-row rem-row ${g.rem?.on ? 'on' : ''}" style="--c:#ffb547"><i class="dot"></i><span class="ms-name">Task reminders on your phone</span><input type="checkbox" class="switch" data-grem ${g.rem?.on ? 'checked' : ''}></label>
          <p class="muted small">Tasks with a reminder also go to a Google calendar called “${G.REMINDER_CAL}”, so the <b>Google Calendar app</b> on your iPhone notifies you, even when Flowdeck is closed.${g.rem?.on ? ` ${Object.keys(g.rem.map || {}).length} scheduled.` : ''}</p>`}
      </div>
      <div class="ms-col">
        <h4>${icon('layers', 15)}Your other devices</h4>
        <p class="muted small">${isIOS() ? 'Open this device link on another device and it joins automatically.' : '<b>iPhone:</b> tap <b>Add your iPhone</b> and scan the code with the iPhone’s Camera. Other computers: open the device link.'} It contains your private key, so only send it to yourself.</p>
        ${isLocalHost() ? `<label class="field"><span>Your Flowdeck web address</span><input class="input" name="publicUrl" placeholder="https://yourname.github.io/flowdeck/" value="${esc(store.state.settings.publicUrl || '')}"></label>` : ''}
        <div class="btn-row">${isIOS() ? '' : `<button class="btn btn-primary btn-sm" data-cloud="add-phone">${icon('qr-code', 14)}Add your iPhone</button>`}<button class="btn btn-ghost btn-sm" data-cloud="copy-link">${icon('copy', 14)}Copy device link</button><button class="btn btn-ghost btn-sm" data-cloud="rotate">${icon('refresh', 14)}Change my key</button></div>
        <p class="muted small">Sent a link to the wrong place? <b>Change my key</b> makes every old link stop working.</p>
      </div>
    </div>
    <details class="ms-log" ${logOpen ? 'open' : ''}><summary>${icon('list', 14)}Sync activity <span class="muted small">${g.log.length ? `· last: ${esc(g.log[0].msg).slice(0, 70)}` : ''}</span></summary>
      <div class="ms-log-list">${g.log.length ? g.log.slice(0, 30).map(x => `<div class="ms-log-row k-${x.kind}"><time>${ago(x.t)}</time><span>${esc(x.msg)}</span></div>`).join('') : '<p class="muted small">Nothing yet.</p>'}</div>
      <p class="muted small">Your data syncs a couple of seconds after each change and when you come back to Flowdeck. Google Calendar syncs every 5 minutes and after you change an event, for ${G.WINDOW_PAST} days back to ${G.WINDOW_FUTURE} days ahead.</p>
    </details>
  </section>`;
}

/* ---------------------------------------------------------------- events */
export function bindCloudCard(root, rerender) {
  root.addEventListener('toggle', e => { if (e.target.matches?.('.cloud-card .ms-log')) logOpen = e.target.open; }, true);
  root.addEventListener('change', async e => {
    const el = e.target;
    if (el.name === 'publicUrl') { store.update(s => { s.settings.publicUrl = el.value.trim(); }); return; }
    if (el.dataset.grem != null) {
      G.setTaskReminders(el.checked).then(() => {
        const g = store.state.g;
        if (el.checked && g.rem.cal && !g.error) toast(`Task reminders are on. ${Object.keys(g.rem.map).length} scheduled in “${G.REMINDER_CAL}”.`, { type: 'success', icon: 'bell', timeout: 7000 });
        else if (g.error) toast(g.error, { type: 'warn', timeout: 8000 });
      });
      return;
    }
    if (!el.dataset.gcal) return;
    const id = el.dataset.gcal;
    if (el.checked) { G.enableCalendar(id); G.gSyncNow({ manual: true }); return; }
    const c = store.state.calendars.find(x => x.type === 'google' && x.gId === id);
    if (c && (await confirmDialog(`Stop syncing “${c.name}”? Its events leave Flowdeck but stay in Google Calendar.`, { ok: 'Stop syncing' }))) G.disableCalendar(c.id);
    else rerender();
  });
}

function linkFor() {
  const link = deviceLink();
  if (!link || !isLocalHost()) return link;
  const pub = (store.state.settings.publicUrl || '').trim();
  if (!/^https:\/\//.test(pub)) return null;
  return pub.replace(/#.*$/, '').replace(/\/?$/, '/') + link.slice(link.indexOf('#'));
}

export async function onCloudClick(b, rerender) {
  switch (b.dataset.cloud) {
    case 'setup': return setupDialog();
    case 'link': return linkDialog();
    case 'sync': {
      await cloudSync({ force: true });
      if (store.state.g.enabled) await G.gSyncNow({ manual: true });
      if (cloud.status === 'idle' && !store.state.g.error) toast('Everything is synced', { type: 'success', icon: 'cloud' });
      else toast(cloud.error || store.state.g.error || 'Sync didn’t finish', { type: 'warn', timeout: 8000 });
      return;
    }
    case 'g-on': {
      if (store.state.meta.demo && !(await clearDemoFirst())) return;
      b.disabled = true;
      try {
        await G.enableGoogle();
        const ctx = await G.gSyncNow({ manual: true });
        toast(ctx?.summary ? `Google Calendar connected · ${ctx.summary}` : 'Google Calendar connected', { type: 'success', icon: 'calendar' });
      } catch (err) { toast(`Couldn’t reach Google Calendar: ${err.message}`, { type: 'error', timeout: 9000 }); }
      rerender();
      return;
    }
    case 'held-yes': return G.resolveHeld(true);
    case 'held-no': return G.resolveHeld(false);
    case 'rotate': return rotateDialog();
    case 'rekey': {
      // the key was changed on this device but not switched yet? try that first
      const pending = localStorage.getItem(ROTATE);
      if (pending) {
        try { await updateKey(pending); localStorage.removeItem(ROTATE); toast('Switched to your new key. Syncing again.', { type: 'success', icon: 'cloud' }); rerender(); return; }
        catch { /* not deployed yet, or changed elsewhere: ask */ }
      }
      return keyDialog(rerender);
    }
    case 'add-phone': return addPhoneDialog({
      getLink: linkFor,
      needsAddress: isLocalHost(),
      onAddress: v => store.update(s => { s.settings.publicUrl = v; }, { source: 'settings-text' }),
    });
    case 'copy-link': {
      const link = linkFor();
      if (!link) { toast('Enter your Flowdeck web address first (the GitHub Pages link).', { type: 'warn' }); return; }
      await navigator.clipboard?.writeText(link);
      toast('Device link copied. Send it to yourself and open it on your phone.', { type: 'success', icon: 'copy', timeout: 6000 });
      return;
    }
    case 'more': return menu(b, [
      { label: 'Change my key…', icon: 'refresh', fn: () => rotateDialog() },
      { label: 'Show the script again', icon: 'edit', fn: () => setupDialog({ again: true }) },
      { label: 'Copy device link', icon: 'copy', fn: () => onCloudClick({ dataset: { cloud: 'copy-link' } }, rerender) },
      store.state.g.enabled ? { label: 'Turn off Google Calendar sync…', icon: 'cloud-off', fn: async () => {
        if (await confirmDialog('Stop syncing Google Calendar on all your devices? Google calendars leave Flowdeck but stay in Google.', { ok: 'Turn off' })) G.disableGoogle();
      } } : null,
      '-',
      { label: 'Disconnect this device…', icon: 'cloud-off', danger: true, fn: async () => {
        if (!(await confirmDialog('Stop online sync on this device? Your data stays here and online; other devices keep syncing.', { title: 'Disconnect this device?', ok: 'Disconnect', danger: true }))) return;
        G.stopGSync();
        disconnectCloud();
        toast('This device no longer syncs online', { type: 'success' });
        rerender();
      } },
    ], { align: 'end' });
  }
}

async function clearDemoFirst() {
  const ok = await confirmDialog('You are looking at demo data. Clear it first so demo tasks and events don’t end up online or in Google Calendar. Your settings stay.', { title: 'Clear demo data?', ok: 'Clear demo data & continue' });
  if (ok) store.replace(stripDemo(store.snapshot()));
  return ok;
}

/* ----------------------------------------------------------- setup flow */
async function fetchText(path) {
  const r = await fetch(path, { cache: 'no-store' });
  if (!r.ok) throw new Error(`Couldn’t load ${path}`);
  return r.text();
}
const scriptWithKey = async key => (await fetchText('backend/Code.gs')).replace("'PASTE-YOUR-KEY-HERE'", `'${key}'`);

/* ---------------------------------------------------------- change key */
/** Make a new key, have the user put it in their script, then switch this device over. */
export async function rotateDialog() {
  const cfg = cloudConfig();
  if (!cfg) return;
  let key = localStorage.getItem(ROTATE);
  if (!key || key === cfg.key) { key = newKey(); localStorage.setItem(ROTATE, key); }
  let script;
  try { script = await scriptWithKey(key); } catch (err) { toast(err.message, { type: 'error' }); return; }
  const m = modal({
    title: 'Change your key', className: 'modal-lg ms-setup',
    body: `
      <p class="muted">A new key makes every old device link stop working, so anyone who got hold of one is cut off. It takes about 2 minutes, and your data stays exactly as it is.</p>
      <ol class="ms-steps">
        <li>Open your <b>Flowdeck</b> project in Apps Script.
          <a class="btn btn-ghost btn-sm" href="https://script.google.com/home" target="_blank" rel="noopener noreferrer">${icon('external', 14)}Open Apps Script</a></li>
        <li>Open <b>Code.gs</b>, select everything and paste the updated script. It has your new key inside. Press <kbd>Ctrl S</kbd> to save.
          <span class="copyline"><button class="btn btn-primary btn-sm" data-copy>${icon('copy', 14)}Copy updated script</button></span></li>
        <li>Click <b>Deploy</b> → <b>Manage deployments</b> → the pencil (<b>Edit</b>) → under <b>Version</b> pick <b>New version</b> → <b>Deploy</b>. Your web address stays the same.</li>
        <li>Come back here and click <b>Switch to the new key</b>.</li>
      </ol>
      <div class="callout warn">${icon('alert', 16)}<div>Your other devices stop syncing until they get the new key. They keep their changes and show <b>Enter the new key</b>; or send yourself a new device link afterwards.</div></div>
      <details class="ms-log"><summary>${icon('info', 14)}Need to cut access off right now?</summary>
        <p class="muted small">In Apps Script choose <b>Deploy → Manage deployments → Archive</b>. Nothing can reach your data until you deploy again. A new deployment gets a new web address, so you’d connect your devices again from Settings.</p></details>
      <div class="ms-wait" hidden><span class="ms-spinner"></span><div><b>Checking your script…</b><span class="muted">Trying the new key.</span></div></div>`,
    footer: `<span class="grow"></span><button class="btn btn-ghost" data-close>Not now</button><button class="btn btn-primary" data-act="go">${icon('check', 15)}Switch to the new key</button>`,
  });
  m.el.querySelector('[data-copy]').onclick = () => navigator.clipboard?.writeText(script).then(() => toast('Updated script copied (with your new key)', { type: 'success' }));
  m.el.querySelector('[data-act="go"]').onclick = async () => {
    const wait = m.el.querySelector('.ms-wait'), go = m.el.querySelector('[data-act="go"]');
    const parts = [...m.el.querySelectorAll('.modal-body > :not(.ms-wait)')];
    parts.forEach(x => { x.hidden = true; }); wait.hidden = false; go.disabled = true;
    try {
      await updateKey(key);
      localStorage.removeItem(ROTATE);
      m.close();
      toast('Key changed. Old device links no longer work.', { type: 'success', icon: 'check', timeout: 9000, action: { label: 'Copy new device link', fn: () => onCloudClick({ dataset: { cloud: 'copy-link' } }, () => {}) } });
    } catch (err) {
      parts.forEach(x => { x.hidden = false; }); wait.hidden = true; go.disabled = false;
      toast(err.message, { type: 'warn', timeout: 10000 });
    }
  };
}

/** On another device: type in (or paste) the new key. */
function keyDialog(rerender) {
  const m = modal({
    title: 'Enter your new key', className: 'ms-setup',
    body: `<p class="muted">Your key was changed on another device. On that device, open Settings → Online sync → <b>Copy device link</b> and open the link here. Or paste the key: the other device shows it under “Show the script again”.</p>
      <div class="ms-form one"><label class="field"><span>New key</span><input name="key" class="input mono" autofocus spellcheck="false" autocomplete="off"></label></div>`,
    footer: `<span class="grow"></span><button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary" data-act="go">${icon('check', 15)}Use this key</button>`,
  });
  m.el.querySelector('[data-act="go"]').onclick = async () => {
    const key = m.el.querySelector('[name="key"]').value.trim();
    if (!key) return;
    try { await updateKey(key); m.close(); toast('Syncing again with your new key', { type: 'success', icon: 'cloud' }); rerender(); }
    catch (err) { toast(err.code === 'bad_key' ? 'That key doesn’t match your script. Copy it again from your other device.' : err.message, { type: 'warn', timeout: 9000 }); }
  };
}

export async function setupDialog({ again = false } = {}) {
  if (!again && store.state.meta.demo && !(await clearDemoFirst())) return;
  const cfg = cloudConfig();
  const key = again && cfg ? cfg.key : (localStorage.getItem(PENDING) || newKey());
  if (!again) localStorage.setItem(PENDING, key);
  let tz = 'Etc/UTC';
  try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || tz; } catch { /* keep UTC */ }
  let script = '', manifest = '';
  try {
    script = (await fetchText('backend/Code.gs')).replace("'PASTE-YOUR-KEY-HERE'", `'${key}'`);
    manifest = (await fetchText('backend/appsscript.json')).replace('"Etc/UTC"', JSON.stringify(tz));
  } catch (err) { toast(err.message, { type: 'error' }); return; }

  const m = modal({
    title: again ? 'Your Google script' : 'Set up online sync', className: 'modal-lg ms-setup',
    body: `
      <p class="muted">${again ? 'Paste these again if you need to update or recreate the script. Your key stays the same.' : 'Flowdeck keeps your data in your own Google account through a small script. It’s free and takes about 10 minutes, once.'}</p>
      <ol class="ms-steps">
        <li>Open Google Apps Script with your <b>personal</b> Google account (not your university one) and create a project.
          <a class="btn btn-ghost btn-sm" href="https://script.google.com/home/projects/create" target="_blank" rel="noopener noreferrer">${icon('external', 14)}New Apps Script project</a></li>
        <li>Click <b>Untitled project</b> at the top and name it <code>Flowdeck</code>.</li>
        <li>Click the gear (<b>Project Settings</b>) on the left and tick <b>Show “appsscript.json” manifest file in editor</b>.</li>
        <li>Back in the <b>Editor</b> (the <code>&lt;&gt;</code> icon), open <b>appsscript.json</b>, select everything and paste this:
          <span class="copyline"><button class="btn btn-ghost btn-sm" data-copy="manifest">${icon('copy', 14)}Copy settings file</button></span></li>
        <li>Open <b>Code.gs</b>, select everything and paste the script (your private key is already inside). Press <kbd>Ctrl S</kbd> to save.
          <span class="copyline"><button class="btn btn-primary btn-sm" data-copy="script">${icon('copy', 14)}Copy script</button></span></li>
        <li>Click <b>Deploy</b> → <b>New deployment</b> → the gear next to “Select type” → <b>Web app</b>. Set <b>Execute as: Me</b> and <b>Who has access: Anyone</b>, then <b>Deploy</b>.</li>
        <li>Click <b>Authorize access</b> and pick your account. Google says the app isn’t verified, because it’s your own script: click <b>Advanced</b> → <b>Go to Flowdeck (unsafe)</b> → <b>Allow</b>.</li>
        <li>Copy the <b>Web app</b> address (it ends in <code>/exec</code>) and paste it here:</li>
      </ol>
      <div class="ms-form">
        <label class="field"><span>Web app address</span><input name="url" class="input mono" autofocus spellcheck="false" placeholder="https://script.google.com/macros/s/…/exec" value="${esc(cfg?.url || '')}"></label>
        <label class="field"><span>Your private key</span><input name="key" class="input mono" readonly value="${esc(key)}"></label>
        <p class="muted small ms-hint">Keep the key private: with the address and the key, anyone could read your Flowdeck data and calendar. Flowdeck only stores it on your devices.</p>
      </div>
      <div class="ms-wait" hidden><span class="ms-spinner"></span><div><b>Connecting to your script…</b><span class="muted">The first time can take a few seconds.</span></div></div>`,
    footer: `<span class="grow"></span><button class="btn btn-ghost" data-close>${again ? 'Close' : 'Cancel'}</button>${again ? '' : `<button class="btn btn-primary" data-act="go">${icon('cloud', 15)}Connect</button>`}`,
  });
  m.el.addEventListener('click', e => {
    const c = e.target.closest('[data-copy]');
    if (!c) return;
    navigator.clipboard?.writeText(c.dataset.copy === 'script' ? script : manifest).then(() => toast(c.dataset.copy === 'script' ? 'Script copied (with your key)' : 'Settings file copied', { type: 'success' }));
  });
  m.el.querySelector('[data-act="go"]')?.addEventListener('click', async () => {
    const url = m.el.querySelector('[name="url"]').value.trim();
    if (!SCRIPT_URL_RE.test(url)) { toast(url.endsWith('/dev') ? 'That’s the test address. Use the Web app address ending in /exec.' : 'Paste the Web app address from Apps Script. It looks like https://script.google.com/macros/s/…/exec', { type: 'warn', timeout: 8000 }); return; }
    await connect(m, url, key);
  });
}

function linkDialog() {
  const m = modal({
    title: 'Join from another device', className: 'ms-setup',
    body: `<p class="muted">The easiest way is the <b>device link</b>: on the device that’s already set up, open Settings → Online sync → <b>Copy device link</b> (or <b>Add your iPhone</b> for a QR code). Paste the whole link below, or the address and key:</p>
      <div class="ms-form one">
        <label class="field"><span>Device link, or Web app address</span><input name="url" class="input mono" autofocus spellcheck="false" placeholder="https://…#/link?u=… or https://script.google.com/macros/s/…/exec"></label>
        <label class="field"><span>Private key</span><input name="key" class="input mono" spellcheck="false"></label>
      </div>
      <div class="ms-wait" hidden><span class="ms-spinner"></span><div><b>Connecting…</b><span class="muted">Bringing in your data.</span></div></div>`,
    footer: `<span class="grow"></span><button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary" data-act="go">${icon('cloud', 15)}Connect</button>`,
  });
  m.el.querySelector('[data-act="go"]').onclick = () => {
    const u = m.el.querySelector('[name="url"]').value, p = parseDeviceLink(u); // a whole device link works too
    connect(m, p ? p.url : u, p ? p.key : m.el.querySelector('[name="key"]').value);
  };
}

async function connect(m, url, key) {
  const wait = m.el.querySelector('.ms-wait'), go = m.el.querySelector('[data-act="go"]');
  const body = [...m.el.querySelectorAll('.modal-body > :not(.ms-wait)')];
  body.forEach(x => { x.hidden = true; }); wait.hidden = false; if (go) go.disabled = true;
  try {
    const ping = await connectCloud(url, key);
    localStorage.removeItem(PENDING);
    m.close();
    toast(`Online sync is on${ping.email ? ` (${ping.email})` : ''}. Your data is in Google Drive → Flowdeck.`, { type: 'success', icon: 'cloud', timeout: 7000 });
    if (store.state.g.enabled) G.startGSync();
  } catch (err) {
    body.forEach(x => { x.hidden = false; }); wait.hidden = true; if (go) go.disabled = false;
    toast(err.message, { type: 'error', timeout: 10000 });
  }
}

/** Handle a device link (#/link?u=…&k=…) opened on this device. */
export async function handleDeviceLink() {
  const h = location.hash;
  if (!h.startsWith('#/link?')) return false;
  const q = new URLSearchParams(h.slice(h.indexOf('?') + 1));
  const url = q.get('u') || '', key = q.get('k') || '';
  history.replaceState(null, '', location.pathname + location.search + '#/dashboard');
  if (!url || !key) return false;
  if (cloudConfig()?.url === url && cloudConfig()?.key === key) { toast('This device is already linked', { type: 'success' }); return true; }
  if (cloudConfig()?.url === url) { // same script, new key (it was changed on another device)
    try { await updateKey(key); toast('Updated to your new key. Syncing again.', { type: 'success', icon: 'cloud' }); return true; }
    catch (err) { toast(`Couldn’t use that link: ${err.message}`, { type: 'error', timeout: 10000 }); return false; }
  }
  // iPhone Safari: the Home Screen app won't see Safari's storage, so guide the install instead
  if (isIOS() && !isStandalone()) { installGuide({ url, key }); return true; }
  const ok = await confirmDialog('Link this device to your Flowdeck online data? Your tasks, events and settings from your other devices will appear here.', { title: 'Link this device?', ok: 'Link device' });
  if (!ok) return false;
  try {
    const ping = await connectCloud(url, key);
    toast(`Linked${ping.email ? ` to ${ping.email}` : ''}. Everything is here now.`, { type: 'success', icon: 'cloud', timeout: 6000 });
    if (store.state.g.enabled) G.startGSync();
    return true;
  } catch (err) {
    toast(`Couldn’t link: ${err.message}`, { type: 'error', timeout: 10000 });
    return false;
  }
}
