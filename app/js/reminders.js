// Reminders: task reminders + event alerts, shown as desktop notifications and toasts.
import { store } from './store.js';
import * as M from './model.js';
import { countdown, fmtTime } from './util.js';
import { toast } from './ui.js';
import { chime } from './audio.js';

const FIRED_KEY = 'flowdeck:fired';
const fired = new Set(JSON.parse(sessionStorage.getItem(FIRED_KEY) || '[]'));

export async function enableNotifications() {
  if (!('Notification' in window)) return 'unsupported';
  const p = await Notification.requestPermission();
  store.update(s => { s.settings.notifications = p === 'granted'; });
  return p;
}

export function notify(title, body = '', { onClick, silent = false } = {}) {
  const st = store.state.settings;
  if (st.sounds && !silent) chime('soft');
  if (st.notifications && 'Notification' in window && Notification.permission === 'granted') {
    try {
      const n = new Notification(title, { body, icon: '/icon.svg', tag: title + body });
      n.onclick = () => { window.focus(); onClick?.(); n.close(); };
    } catch { /* some browsers block constructor notifications */ }
  }
  toast(body ? `${title} — ${body}` : title, { icon: 'bell', timeout: 8000, action: onClick ? { label: 'Open', fn: onClick } : undefined });
}

export function checkReminders(openTask) {
  const now = Date.now();
  for (const t of store.state.tasks) {
    if (t.reminder && !t.remindedAt && t.reminder <= now && !M.isDone(t)) {
      M.updateTask(t.id, { remindedAt: now }, { source: 'reminder' });
      notify('Reminder', t.title, { onClick: () => openTask(t.id) });
    }
  }
  const insts = M.eventInstances(new Date(now - 5 * 60000), new Date(now + 3 * 3600e3));
  for (const inst of insts) {
    const mins = inst.ev.reminder;
    if (mins == null || mins === '' || inst.allDay) continue;
    const at = inst.start.getTime() - mins * 60000;
    if (at <= now && inst.start.getTime() > now - 5 * 60000 && !fired.has(inst.key)) {
      fired.add(inst.key);
      sessionStorage.setItem(FIRED_KEY, JSON.stringify([...fired].slice(-200)));
      notify(inst.ev.title, `${fmtTime(inst.start)} · ${countdown(inst.start - now)}${inst.ev.location ? ' · ' + inst.ev.location : ''}`, { onClick: () => { location.hash = '#/calendar'; } });
    }
  }
}
