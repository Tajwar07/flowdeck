// Settings → Microsoft 365: connect, choose calendars / To Do lists, see sync activity.
import { store } from '../store.js';
import * as M from '../model.js';
import { esc, fmt } from '../util.js';
import { icon } from '../icons.js';
import { modal, toast, confirmDialog, menu } from '../ui.js';
import { stripDemo } from '../seed.js';
import * as SYNC from '../mssync.js';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
let logOpen = false;

export function ago(ts) {
  if (!ts) return 'never';
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return fmt(new Date(ts), { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}

const redirectUri = () => `http://localhost:${location.port || 80}/auth/callback`;
const outlookSubscriptions = () => store.state.calendars.filter(c => c.type === 'ics' && /outlook\.(office365|office|live)\.com/i.test(c.url || ''));

/* ------------------------------------------------------------------ card */
export function msCardHTML(i) {
  const ms = store.state.ms;
  if (!ms.enabled) {
    return `<section class="card set-card wide ms-card" style="--i:${i}">
      <h3>${icon('cloud-sync', 17)}Microsoft 365 <span class="badge soft">Outlook · To Do</span></h3>
      <div class="ms-intro">
        <div class="ms-points">
          <div><span class="ms-pi" style="--c:#4c8dff">${icon('calendar', 16)}</span><p><b>Your Outlook calendar, both ways</b><span>Add, move or delete an event here and it changes in Outlook on every device, and the other way round.</span></p></div>
          <div><span class="ms-pi" style="--c:#2ed3a0">${icon('check-circle', 16)}</span><p><b>Microsoft To Do lists</b><span>Tasks, steps, due dates, reminders, repeats and stars stay in step, including To Do on your phone.</span></p></div>
          <div><span class="ms-pi" style="--c:#ffb547">${icon('eye-off', 16)}</span><p><b>Private by design</b><span>Uses your own free app registration. The sign-in stays on this PC, encrypted for your Windows account.</span></p></div>
        </div>
        <div class="ms-cta">
          <button class="btn btn-primary" data-ms="setup">${icon('link', 15)}Set up Microsoft 365 sync</button>
          <span class="muted small">About 5 minutes, once.</span>
        </div>
      </div>
    </section>`;
  }
  const syncing = SYNC.isSyncing();
  const acct = ms.account || {};
  const initials = (acct.name || acct.username || '?').split(/[\s@.]+/).filter(Boolean).slice(0, 2).map(x => x[0].toUpperCase()).join('');
  const remoteCals = ms.remote.calendars || [], remoteLists = ms.remote.lists || [];
  const linkedCal = id => store.state.calendars.find(c => c.type === 'outlook' && c.msId === id);
  const linkedList = id => store.state.lists.find(l => l.ms?.id === id);
  const unlinkedLocal = M.sortedLists().filter(l => !l.ms);
  const state = syncing ? `<span class="ms-state busy">${icon('refresh', 13, 'spin')}Syncing…</span>`
    : ms.needsReauth ? `<span class="ms-state bad">${icon('cloud-off', 13)}Signed out</span>`
    : ms.error ? `<span class="ms-state warn">${icon('alert', 13)}Synced with problems · ${ago(ms.lastSync)}</span>`
    : `<span class="ms-state ok">${icon('check', 13)}Synced ${ago(ms.lastSync)}</span>`;
  const subs = outlookSubscriptions();
  return `<section class="card set-card wide ms-card on" style="--i:${i}">
    <div class="ms-head">
      <span class="ms-avatar">${esc(initials || 'M')}</span>
      <div class="ms-who"><b>${esc(acct.name || 'Microsoft 365')}</b><span>${esc(acct.username || '')}</span></div>
      <span class="grow"></span>
      ${state}
      <button class="btn btn-ghost btn-sm" data-ms="sync" ${syncing || ms.needsReauth ? 'disabled' : ''}>${icon('refresh', 14)}Sync now</button>
      <button class="icon-btn sm" data-ms="more" aria-label="More">${icon('more', 16)}</button>
    </div>
    ${ms.needsReauth ? `<div class="callout warn">${icon('cloud-off', 16)}<div><b>Sign in again to keep syncing.</b> ${esc(ms.error || 'Your Microsoft sign-in expired.')} Nothing is lost; changes wait here until you reconnect.<br><button class="btn btn-primary btn-sm" data-ms="reconnect">Reconnect</button></div></div>`
      : ms.error ? `<div class="callout warn">${icon('alert', 16)}<div>${esc(ms.error)}</div></div>` : ''}
    ${ms.held ? `<div class="callout danger ms-held">${icon('trash', 16)}<div><b>Delete ${ms.held.count} items in Microsoft 365 too?</b> They were removed in Flowdeck${ms.held.titles?.length ? ` (for example ${ms.held.titles.slice(0, 3).map(t => `“${esc(t)}”`).join(', ')})` : ''}. Big deletions wait for your OK.
      <div class="btn-row"><button class="btn btn-danger btn-sm" data-ms="held-yes">Delete them in Outlook / To Do</button><button class="btn btn-ghost btn-sm" data-ms="held-no">Keep them there (bring them back)</button></div></div></div>` : ''}
    <div class="ms-cols">
      <div class="ms-col">
        <h4>${icon('calendar', 15)}Outlook calendars</h4>
        ${remoteCals.length ? remoteCals.map(rc => {
          const on = linkedCal(rc.id);
          return `<label class="ms-row ${on ? 'on' : ''}" style="--c:${esc(on?.color || rc.color || '#4c8dff')}">
            <i class="dot"></i><span class="ms-name">${esc(rc.name)}</span>
            ${rc.isDefault ? '<span class="badge soft">Main</span>' : ''}${rc.canEdit ? '' : '<span class="badge">Read-only</span>'}
            <input type="checkbox" class="switch" data-mscal="${esc(rc.id)}" ${on ? 'checked' : ''}></label>`;
        }).join('') : '<p class="muted small">Loading your calendars…</p>'}
        <div class="ms-default"><span>New events go to</span><select name="defaultCalendar">${M.localCalendars().map(c => `<option value="${esc(c.id)}" ${M.defaultCalendarId() === c.id ? 'selected' : ''}>${esc(c.name)}${c.type === 'outlook' ? ' (Outlook)' : ''}</option>`).join('')}</select></div>
      </div>
      <div class="ms-col">
        <h4>${icon('check-circle', 15)}To Do lists</h4>
        ${remoteLists.length ? remoteLists.map(rl => {
          const on = linkedList(rl.id);
          const pair = on ? `↔ ${esc(on.icon || '')} ${esc(on.name)}` : SYNC.listTarget(rl) ? `will pair with ${esc(SYNC.listTarget(rl).name)}` : 'new list here';
          return `<label class="ms-row ${on ? 'on' : ''}" style="--c:${esc(on?.color || '#2ed3a0')}">
            <i class="dot"></i><span class="ms-name">${esc(rl.name)}<small>${pair}</small></span>${rl.shared ? '<span class="badge soft">Shared</span>' : ''}
            <input type="checkbox" class="switch" data-mslist="${esc(rl.id)}" ${on ? 'checked' : ''}></label>`;
        }).join('') : '<p class="muted small">Loading your lists…</p>'}
        ${unlinkedLocal.length ? `<div class="ms-add"><select data-ms-add>${unlinkedLocal.map(l => `<option value="${esc(l.id)}">${esc(l.icon || '')} ${esc(l.name)}</option>`).join('')}</select><button class="btn btn-ghost btn-sm" data-ms="add-list">${icon('plus', 14)}Add to To Do</button></div>` : ''}
      </div>
    </div>
    ${subs.length && store.state.calendars.some(c => c.type === 'outlook') ? `<div class="callout">${icon('info', 16)}<div>You still subscribe to an Outlook calendar link (${subs.map(c => `“${esc(c.name)}”`).join(', ')}). Now that Outlook syncs both ways, remove it so events don’t show twice.<br><button class="btn btn-ghost btn-sm" data-ms="drop-subs">Remove the subscription</button></div></div>` : ''}
    <details class="ms-log" ${logOpen ? 'open' : ''}><summary>${icon('list', 14)}Sync activity <span class="muted small">${ms.log.length ? `· last: ${esc(ms.log[0].msg).slice(0, 70)}` : ''}</span></summary>
      <div class="ms-log-list">${ms.log.length ? ms.log.slice(0, 30).map(x => `<div class="ms-log-row k-${x.kind}"><time>${ago(x.t)}</time><span>${esc(x.msg)}</span></div>`).join('') : '<p class="muted small">Nothing yet.</p>'}</div>
      <p class="muted small">Flowdeck syncs every 5 minutes, when you come back to the window, and a few seconds after you change something. Calendar events from ${SYNC.WINDOW_PAST} days ago to ${SYNC.WINDOW_FUTURE} days ahead are kept in step.</p>
    </details>
  </section>`;
}

/* ---------------------------------------------------------------- events */
export function bindMsCard(root, rerender) {
  root.addEventListener('toggle', e => { if (e.target.matches?.('.ms-log')) logOpen = e.target.open; }, true);
  root.addEventListener('change', async e => {
    const el = e.target;
    if (el.dataset.mscal) {
      const id = el.dataset.mscal;
      if (el.checked) { SYNC.enableCalendar(id); SYNC.syncNow({ manual: true }); return; }
      const c = store.state.calendars.find(x => x.type === 'outlook' && x.msId === id);
      if (!c) return;
      if (await confirmDialog(`Stop syncing “${c.name}”? Its events leave Flowdeck but stay in Outlook.`, { ok: 'Stop syncing' })) SYNC.disableCalendar(c.id);
      else rerender();
      return;
    }
    if (el.dataset.mslist) {
      const id = el.dataset.mslist;
      const r = store.state.ms.remote.lists.find(x => x.id === id);
      if (el.checked) {
        const target = r && SYNC.listTarget(r);
        const n = target ? store.state.tasks.filter(t => t.listId === target.id && !t.ms && !M.isDone(t)).length : 0;
        if (n && !(await confirmDialog(`“${target.name}” has ${n} open task${n > 1 ? 's' : ''} that will be added to the To Do list “${r.name}”, and its To Do tasks will appear here.`, { title: 'Sync this list?', ok: 'Sync list' }))) { rerender(); return; }
        SYNC.enableList(id);
        SYNC.syncNow({ manual: true });
        return;
      }
      const l = store.state.lists.find(x => x.ms?.id === id);
      if (l && (await confirmDialog(`Stop syncing “${l.name}”? Its tasks stay in both places but no longer update each other.`, { ok: 'Stop syncing' }))) SYNC.disableList(l.id);
      else rerender();
      return;
    }
    if (el.name === 'defaultCalendar') store.update(s => { s.settings.defaultCalendar = el.value; });
  });
}

export async function onMsClick(b, rerender) {
  switch (b.dataset.ms) {
    case 'setup': case 'reconnect': return setupDialog();
    case 'sync': {
      const ctx = await SYNC.syncNow({ manual: true });
      if (ctx && !store.state.ms.error) toast(ctx.summary ? `Synced · ${ctx.summary}` : 'Everything is up to date', { type: 'success', icon: 'cloud-sync' });
      else if (store.state.ms.error) toast(store.state.ms.error, { type: 'warn', timeout: 8000 });
      return;
    }
    case 'more': return menu(b, [
      { label: 'Setup guide', icon: 'info', fn: setupDialog },
      { label: 'Copy redirect URI', icon: 'copy', fn: () => navigator.clipboard?.writeText(redirectUri()).then(() => toast('Copied', { type: 'success' })) },
      '-',
      { label: 'Disconnect…', icon: 'cloud-off', danger: true, fn: async () => {
        if (!(await confirmDialog('Sign out of Microsoft 365 and stop syncing? Your tasks stay in Flowdeck. Outlook calendars leave Flowdeck but stay in Outlook.', { title: 'Disconnect?', ok: 'Disconnect', danger: true }))) return;
        await SYNC.disconnect();
        toast('Disconnected from Microsoft 365', { type: 'success' });
      } },
    ], { align: 'end' });
    case 'held-yes': return SYNC.resolveHeld(true);
    case 'held-no': return SYNC.resolveHeld(false);
    case 'add-list': {
      const sel = b.parentElement.querySelector('[data-ms-add]');
      const l = store.state.lists.find(x => x.id === sel?.value);
      if (!l) return;
      b.disabled = true;
      try { await SYNC.createRemoteList(l.id); toast(`“${l.name}” now syncs with To Do`, { type: 'success', icon: 'cloud-sync' }); }
      catch (err) { toast(`Couldn't create the To Do list: ${err.message}`, { type: 'error', timeout: 8000 }); rerender(); }
      return;
    }
    case 'drop-subs': {
      const ids = new Set(outlookSubscriptions().map(c => c.id));
      store.update(s => { s.calendars = s.calendars.filter(c => !ids.has(c.id)); for (const id of ids) delete s.feeds[id]; });
      toast('Subscription removed', { type: 'success' });
    }
  }
}

/* ----------------------------------------------------------- setup flow */
export async function setupDialog() {
  if (store.state.meta.demo) {
    const ok = await confirmDialog('You are looking at demo data. Clear it first so demo tasks and events don’t end up in your Outlook and To Do. Your settings stay.', { title: 'Clear demo data?', ok: 'Clear demo data & continue' });
    if (!ok) return;
    store.replace(stripDemo(store.snapshot()));
  }
  const ms = store.state.ms;
  let cancelled = false;
  const onMsg = e => {
    if (e.data?.flowdeck !== 'ms-auth' || e.data.ok) return;
    cancelled = true;
    showForm();
    toast('Sign-in didn’t complete. The Microsoft window shows why.', { type: 'warn', timeout: 8000 });
  };
  window.addEventListener('message', onMsg);
  const m = modal({
    title: 'Connect Microsoft 365', className: 'modal-lg ms-setup',
    onClose: () => { cancelled = true; window.removeEventListener('message', onMsg); },
    body: `
      <p class="muted">Flowdeck talks to Outlook and To Do through an app registration that belongs to you. Microsoft makes this free; it takes about 5 minutes, once.</p>
      <ol class="ms-steps">
        <li><b>Open App registrations</b> in the Microsoft Entra admin center and sign in.
          <a class="btn btn-ghost btn-sm" href="https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade" target="_blank" rel="noopener noreferrer">${icon('external', 14)}Open App registrations</a></li>
        <li>Click <b>New registration</b>. Name it <code>Flowdeck</code>. Under <b>Supported account types</b> pick the option that includes <b>personal Microsoft accounts</b> (“Accounts in any organizational directory and personal Microsoft accounts”).</li>
        <li>Under <b>Redirect URI</b>, choose <b>Public client/native (mobile &amp; desktop)</b> and paste:
          <span class="copyline"><code>${esc(redirectUri())}</code><button class="btn btn-ghost btn-sm" data-copy="${esc(redirectUri())}">${icon('copy', 14)}Copy</button></span> Then click <b>Register</b>.</li>
        <li>Open <b>Authentication</b>. Under <b>Advanced settings</b>, set <b>Allow public client flows</b> to <b>Yes</b> and click <b>Save</b>.</li>
        <li>Open <b>API permissions</b> → <b>Add a permission</b> → <b>Microsoft Graph</b> → <b>Delegated permissions</b>. Tick <code>Calendars.ReadWrite</code> and <code>Tasks.ReadWrite</code>, then <b>Add permissions</b>.</li>
        <li>Open <b>Overview</b>, copy the <b>Application (client) ID</b> and paste it here:</li>
      </ol>
      <div class="ms-form">
        <label class="field"><span>Application (client) ID</span><input name="cid" class="input mono" autofocus spellcheck="false" placeholder="00000000-0000-0000-0000-000000000000" value="${esc(ms.clientId || '')}"></label>
        <label class="field"><span>Directory (tenant)</span><input name="tenant" class="input mono" spellcheck="false" value="${esc(ms.tenant || 'common')}"></label>
        <p class="muted small ms-hint">Keep <code>common</code> if you picked the option above. If your registration only allows accounts from one organization, paste that Directory (tenant) ID instead.</p>
      </div>
      <div class="callout">${icon('info', 16)}<div><b>University or work account?</b> Your organization may need an IT admin to approve these permissions, or may not let you register apps at all. If so, Flowdeck shows Microsoft’s reason after sign-in.
        <br><b>Portal asks for a directory or subscription?</b> That can happen with personal accounts. A free Azure account gives you one; app registrations cost nothing.</div></div>
      <div class="ms-wait" hidden><span class="ms-spinner"></span><div><b>Finish signing in in the Microsoft window…</b><span class="muted">Flowdeck connects as soon as you’re done.</span></div></div>`,
    footer: `<span class="grow"></span><button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary" data-act="go">${icon('link', 15)}Connect</button>`,
  });
  m.el.addEventListener('click', e => {
    const c = e.target.closest('[data-copy]');
    if (c) navigator.clipboard?.writeText(c.dataset.copy).then(() => toast('Copied', { type: 'success' }));
  });
  let popup = null;
  const form = () => m.el.querySelectorAll('.ms-steps, .ms-form, .callout, .modal-body > p');
  const showForm = () => { form().forEach(x => { x.hidden = false; }); m.el.querySelector('.ms-wait').hidden = true; m.el.querySelector('[data-act="go"]').hidden = false; };
  const showWait = () => { form().forEach(x => { x.hidden = true; }); m.el.querySelector('.ms-wait').hidden = false; m.el.querySelector('[data-act="go"]').hidden = true; };

  m.el.querySelector('[data-act="go"]').onclick = async () => {
    const cid = m.el.querySelector('[name="cid"]').value.trim();
    const tenant = m.el.querySelector('[name="tenant"]').value.trim() || 'common';
    if (!GUID.test(cid)) { toast('The Application (client) ID looks like 1a2b3c4d-1234-… (36 characters). Copy it from the Overview page.', { type: 'warn', timeout: 7000 }); return; }
    let url;
    try { url = await SYNC.beginConnect(cid, tenant); } catch (err) { toast(err.message, { type: 'error', timeout: 8000 }); return; }
    popup = window.open(url, 'flowdeck-ms', 'width=520,height=720');
    if (!popup) { location.href = url; return; } // pop-ups blocked: do it in this window
    cancelled = false;
    showWait();
    const st = await SYNC.waitForConnection(() => cancelled);
    if (!st || cancelled) return;
    m.close();
    toast(`Connected as ${st.account?.username || 'your Microsoft account'} · syncing now`, { type: 'success', icon: 'cloud-sync', timeout: 6000 });
    const ctx = await SYNC.finishConnect(st);
    if (store.state.ms.error) toast(store.state.ms.error, { type: 'warn', timeout: 9000 });
    else if (ctx?.summary) toast(`First sync done · ${ctx.summary}`, { type: 'success', icon: 'cloud-sync' });
  };
}

/** After a full-window sign-in (pop-ups blocked), finish connecting when the app reloads. */
export async function resumeConnect() {
  const ms = store.state.ms;
  if (!ms.clientId || (ms.enabled && !ms.needsReauth)) return;
  const { msStatus } = await import('../msgraph.js');
  const st = await msStatus().catch(() => null);
  if (!st?.connected) return;
  toast(`Connected as ${st.account?.username || 'your Microsoft account'} · syncing now`, { type: 'success', icon: 'cloud-sync' });
  await SYNC.finishConnect(st);
}
