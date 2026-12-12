// Event create/edit dialog and read-only details for subscribed events.
import { store } from './store.js';
import * as M from './model.js';
import { esc, dstr, hm, pdate, combine, fmt, fmtTime, addDays, diffDays, pop } from './util.js';
import { icon } from './icons.js';
import { modal, toast, menu, confirmDialog, swatchesHTML, bindSwatches } from './ui.js';
import { openTask } from './panel.js';

const WD = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const WEEKDAYS5 = ['MO', 'TU', 'WE', 'TH', 'FR'];

function repKind(r) {
  if (!r) return '';
  if (r.freq === 'DAILY' && !r.byday) return 'daily';
  if (r.freq === 'WEEKLY' && r.byday && r.byday.length === 5 && WEEKDAYS5.every(d => r.byday.includes(d))) return 'weekdays';
  if (r.freq === 'WEEKLY' && (!r.byday || r.byday.length === 1)) return 'weekly';
  if (r.freq === 'MONTHLY' && !r.byday) return 'monthly';
  if (r.freq === 'YEARLY') return 'yearly';
  return 'custom';
}

function rangeText(inst) {
  if (inst.allDay) {
    const last = addDays(inst.end, -1);
    return diffDays(inst.start, last) ? `${fmt(inst.start, { weekday: 'short', day: 'numeric', month: 'short' })} – ${fmt(last, { weekday: 'short', day: 'numeric', month: 'short' })}` : `${fmt(inst.start, { weekday: 'long', day: 'numeric', month: 'long' })} · All day`;
  }
  return `${fmt(inst.start, { weekday: 'long', day: 'numeric', month: 'long' })} · ${fmtTime(inst.start)} – ${fmtTime(inst.end)}`;
}

const safeUrl = u => (/^https:\/\//i.test(u || '') ? u : '');
/** Sync details of an Outlook or Google event (null for local events). */
const syncInfo = ev => ev?.ms || ev?.g || null;
const serviceName = ev => (ev?.ms ? 'Outlook' : ev?.g ? 'Google Calendar' : '');
/** "Join meeting" / "Open in Outlook / Google Calendar" buttons for synced events. */
function outlookLinks(ev) {
  const info = syncInfo(ev);
  const join = safeUrl(info?.join), web = safeUrl(info?.web);
  return `${join ? `<a class="btn btn-primary btn-sm" href="${esc(join)}" target="_blank" rel="noopener noreferrer">${icon('video', 15)}Join meeting</a>` : ''}${web ? `<a class="btn btn-ghost btn-sm" href="${esc(web)}" target="_blank" rel="noopener noreferrer">${icon('external', 14)}Open in ${serviceName(ev)}</a>` : ''}`;
}

export function showEventDetails(inst) {
  const ev = inst.ev, cal = M.calendar(ev.calendarId);
  const badge = cal?.type === 'ics' ? 'Subscribed · read-only' : syncInfo(ev) ? `${M.syncedLabel(cal)} · ${syncInfo(ev).organizer ? 'invitation' : 'read-only'}` : 'Local';
  const links = outlookLinks(ev);
  const m = modal({
    title: null, className: 'ev-details',
    body: `<div class="evd-head" style="--c:${M.eventColor(inst)}"><i></i><div><h3>${esc(ev.title)}</h3><p>${esc(rangeText(inst))}</p></div></div>
      ${ev.location ? `<p class="evd-row">${icon('pin', 15)}${esc(ev.location)}</p>` : ''}
      <p class="evd-row">${icon('calendar', 15)}${esc(cal?.name || 'Calendar')} <span class="badge">${badge}</span></p>
      ${syncInfo(ev)?.organizer ? `<p class="evd-row">${icon('user', 15)}Organised by ${esc(syncInfo(ev).organizer)} · only they can change it</p>` : ''}
      ${ev.rrule || syncInfo(ev)?.master ? `<p class="evd-row">${icon('repeat', 15)}${ev.rrule ? `Repeats ${esc(ev.rrule.freq.toLowerCase())}` : 'Part of a repeating series'}</p>` : ''}
      ${links ? `<div class="evd-links">${links}</div>` : ''}
      ${ev.notes ? `<div class="evd-notes">${esc(ev.notes).replace(/\n/g, '<br>')}</div>` : ''}`,
    footer: `${cal?.type !== 'ics' ? `<button class="btn btn-ghost" data-act="star" data-tip="Important events are highlighted in the Year view">${icon('star', 15)}${ev.important ? 'Important' : 'Mark important'}</button>` : ''}<span class="grow"></span>
      <button class="btn btn-ghost" data-act="task">${icon('plus', 15)}Create task from this</button><button class="btn btn-primary" data-close>Close</button>`,
  });
  m.el.querySelector('[data-act="star"]')?.addEventListener('click', () => {
    M.saveEvent({ ...ev, important: !ev.important }); // a local flag: never sent to Outlook or Google
    m.close();
    toast(ev.important ? 'No longer marked important' : 'Marked important', { icon: 'star' });
  });
  m.el.querySelector('[data-act="task"]').onclick = () => {
    const id = M.newTask({ title: ev.title, due: dstr(inst.start), dueTime: inst.allDay ? null : hm(inst.start), notes: ev.notes || '' });
    m.close();
    openTask(id);
  };
}

/**
 * openEventEditor({ inst })                 edit an existing (local) event instance
 * openEventEditor({ start, end, allDay })   create
 */
export function openEventEditor({ inst, start, end, allDay = false, calendarId, title = '', taskId = null } = {}) {
  if (inst?.ev.readonly) return showEventDetails(inst);
  const ev = inst ? inst.ev : null;
  const isNew = !ev;
  const now = new Date();
  let s, e;
  if (ev) {
    // edit the series using the original first occurrence's times
    s = ev.allDay ? pdate(ev.start) : new Date(ev.start);
    e = ev.allDay ? pdate(ev.end || ev.start) : new Date(ev.end);
  } else {
    s = start || new Date(Math.ceil(now.getTime() / 18e5) * 18e5);
    e = end || new Date(s.getTime() + 3600e3);
    if (allDay) e = start && end ? addDays(end, -1) : s;
  }
  const ad = ev ? !!ev.allDay : allDay;
  const kind = repKind(ev?.rrule);
  const occurrence = !!syncInfo(ev)?.master; // one occurrence of a repeating Outlook / Google series
  const cals = M.localCalendars();
  const links = ev ? outlookLinks(ev) : '';
  const color = ev?.color || '';
  const rem = ev?.reminder ?? (isNew ? 10 : '');
  const linked = ev?.taskId ? M.task(ev.taskId) : (taskId ? M.task(taskId) : null);
  const dayName = fmt(s, { weekday: 'long' });

  const m = modal({
    title: isNew ? 'New event' : 'Edit event', className: 'ev-modal',
    body: `
      <div class="ev-title-row"><input class="input ev-title" name="title" autofocus placeholder="Add a title" value="${esc(ev?.title ?? title)}">
        <button type="button" class="star ${ev?.important ? 'on' : ''}" data-act="star" aria-label="Important" data-tip="Important: highlighted in the Year view">${icon('star', 20)}</button></div>
      ${links ? `<div class="evd-links">${links}</div>` : ''}
      <div class="ev-form">
        <label class="field"><span>Calendar</span><select name="cal">${cals.map(c => `<option value="${c.id}" ${(ev?.calendarId || calendarId || M.defaultCalendarId()) === c.id ? 'selected' : ''}>${esc(c.name)}${M.syncedLabel(c) ? ` (${M.syncedLabel(c)})` : ''}</option>`).join('')}</select></label>
        <label class="field sw-field"><span>All day</span><input type="checkbox" class="switch" name="allDay" ${ad ? 'checked' : ''}></label>
        <label class="field"><span>Starts</span><div class="dt"><input type="date" name="sd" value="${dstr(s)}"><input type="time" name="st" value="${hm(s)}" class="t"></div></label>
        <label class="field"><span>Ends</span><div class="dt"><input type="date" name="ed" value="${dstr(e)}"><input type="time" name="et" value="${hm(e)}" class="t"></div></label>
        <label class="field" ${occurrence ? `data-tip="This is one occurrence of a repeating ${serviceName(ev)} series. Change the series there."` : ''}><span>Repeat</span><select name="rep" ${occurrence ? 'disabled' : ''}>
          ${occurrence ? `<option value="" selected>Part of a ${serviceName(ev)} series</option>` : ''}
          <option value="" ${kind === '' && !occurrence ? 'selected' : ''}>Does not repeat</option>
          <option value="daily" ${kind === 'daily' ? 'selected' : ''}>Every day</option>
          <option value="weekdays" ${kind === 'weekdays' ? 'selected' : ''}>Every weekday (Mon–Fri)</option>
          <option value="weekly" ${kind === 'weekly' ? 'selected' : ''}>Weekly on ${dayName}</option>
          <option value="monthly" ${kind === 'monthly' ? 'selected' : ''}>Monthly on day ${s.getDate()}</option>
          <option value="yearly" ${kind === 'yearly' ? 'selected' : ''}>Every year</option>
          ${kind === 'custom' ? '<option value="custom" selected>Custom (kept from import)</option>' : ''}
        </select></label>
        <label class="field until"><span>Until</span><input type="date" name="until" value="${ev?.rrule?.until || ''}"></label>
        <label class="field"><span>Reminder</span><select name="rem">
          ${[['', 'None'], [0, 'At start'], [5, '5 min before'], [10, '10 min before'], [15, '15 min before'], [30, '30 min before'], [60, '1 hour before'], [1440, '1 day before']].map(([v, l]) => `<option value="${v}" ${String(rem) === String(v) ? 'selected' : ''}>${l}</option>`).join('')}
        </select></label>
        <label class="field"><span>Location</span><input name="loc" value="${esc(ev?.location || '')}" placeholder="Room, address or link"></label>
        <div class="field full"><span>Colour</span>${swatchesHTML(['', ...M.COLORS], color)}</div>
        <label class="field full"><span>Notes</span><textarea name="notes" rows="3" class="input" placeholder="Agenda, links…">${esc(ev?.notes || '')}</textarea></label>
        ${linked ? `<div class="field full linked">${icon('link', 14)}Linked task: <button class="btn-link" data-act="open-task">${esc(linked.title)}</button></div>` : ''}
      </div>`,
    footer: `${!isNew ? `<button class="btn btn-ghost danger" data-act="delete">${icon('trash', 15)}Delete</button>` : ''}<span class="grow"></span>
      <button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary" data-act="save">${isNew ? 'Create' : 'Save'} <kbd>Ctrl ↵</kbd></button>`,
  });
  const f = n => m.el.querySelector(`[name="${n}"]`);
  let pickedColor = color;
  let important = !!ev?.important;
  m.el.querySelector('.ev-title-row [data-act="star"]').addEventListener('click', e2 => { important = !important; e2.currentTarget.classList.toggle('on', important); pop(e2.currentTarget); });
  const sync = () => {
    m.el.querySelectorAll('.t').forEach(x => { x.style.display = f('allDay').checked ? 'none' : ''; });
    m.el.querySelector('.until').style.display = f('rep').value ? '' : 'none';
  };
  sync();
  f('allDay').addEventListener('change', sync);
  f('rep').addEventListener('change', sync);
  bindSwatches(m.el.querySelector('.swatches'), c => { pickedColor = c; });
  m.el.querySelector('.swatches .sw[data-color=""]')?.setAttribute('title', 'Calendar colour');
  // keep the end after the start when the start moves
  let lastStart = combine(f('sd').value, f('st').value);
  const onStart = () => {
    const ns = combine(f('sd').value, f('st').value);
    const ne = combine(f('ed').value, f('et').value);
    const delta = ns - lastStart;
    const moved = new Date(ne.getTime() + delta);
    f('ed').value = dstr(moved); f('et').value = hm(moved);
    lastStart = ns;
  };
  f('sd').addEventListener('change', onStart);
  f('st').addEventListener('change', onStart);
  m.el.querySelector('[data-act="open-task"]')?.addEventListener('click', () => { m.close(); openTask(linked.id); });

  const save = () => {
    if (m.closed) return;
    const isAll = f('allDay').checked;
    const out = {
      ...(ev || {}), title: f('title').value.trim() || '(No title)', calendarId: f('cal').value, allDay: isAll,
      location: f('loc').value.trim(), notes: f('notes').value, color: pickedColor || undefined,
      reminder: f('rem').value === '' ? null : +f('rem').value,
    };
    if (!isNew) out.id = ev.id;
    if (taskId && isNew) out.taskId = taskId;
    if (important) out.important = true; else delete out.important;
    if (isAll) {
      out.start = f('sd').value;
      out.end = f('ed').value < f('sd').value ? f('sd').value : f('ed').value;
    } else {
      const st = combine(f('sd').value, f('st').value), en = combine(f('ed').value, f('et').value);
      if (en <= st) { toast('The event has to end after it starts.', { type: 'warn' }); return; }
      out.start = st.toISOString(); out.end = en.toISOString();
    }
    const rep = f('rep').value;
    const sd = pdate(f('sd').value);
    if (!rep) { delete out.rrule; delete out.exdates; }
    else if (rep !== 'custom') {
      out.rrule = {
        daily: { freq: 'DAILY', interval: 1 }, weekdays: { freq: 'WEEKLY', interval: 1, byday: WEEKDAYS5 },
        weekly: { freq: 'WEEKLY', interval: 1, byday: [WD[sd.getDay()]] }, monthly: { freq: 'MONTHLY', interval: 1 }, yearly: { freq: 'YEARLY', interval: 1 },
      }[rep];
    }
    if (out.rrule) { if (f('until').value) out.rrule = { ...out.rrule, until: f('until').value }; else { out.rrule = { ...out.rrule }; delete out.rrule.until; } }
    M.saveEvent(out);
    m.close();
    toast(isNew ? 'Event created' : 'Event saved', { type: 'success', icon: 'calendar' });
  };
  m.el.querySelector('[data-act="save"]').onclick = save;
  m.box.addEventListener('keydown', e2 => {
    if (e2.key !== 'Enter') return;
    if (e2.ctrlKey || e2.metaKey || e2.target === f('title')) { e2.preventDefault(); save(); }
  });

  m.el.querySelector('[data-act="delete"]')?.addEventListener('click', async e2 => {
    const snap = store.snapshot();
    const undo = { label: 'Undo', fn: () => store.restore(snap) };
    if (occurrence) {
      menu(e2.currentTarget, [
        { label: 'Delete this occurrence', icon: 'calendar', fn: () => { M.deleteEvent(ev.id); m.close(); toast('Occurrence deleted', { action: undo }); } },
        { label: 'Delete the whole series', icon: 'trash', danger: true, fn: () => { if (ev.g) M.deleteGoogleSeries(ev.g.cal, ev.g.master); else M.deleteOutlookSeries(ev.ms.master); m.close(); toast(`Series deleted (in ${serviceName(ev)} too)`, { action: undo }); } },
      ]);
      return;
    }
    if (ev.rrule && inst) {
      menu(e2.currentTarget, [
        { label: 'Delete this occurrence', icon: 'calendar', fn: () => { M.skipOccurrence(ev.id, dstr(inst.start)); m.close(); toast('Occurrence deleted', { action: undo }); } },
        { label: 'Delete the whole series', icon: 'trash', danger: true, fn: () => { M.deleteEvent(ev.id); m.close(); toast('Series deleted', { action: undo }); } },
      ]);
      return;
    }
    if (await confirmDialog(`Delete “${ev.title}”?`, { ok: 'Delete', danger: true })) {
      M.deleteEvent(ev.id);
      m.close();
      toast('Event deleted', { action: undo });
    }
  });
}
