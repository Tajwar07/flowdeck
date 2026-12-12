// Focus timer engine: Pomodoro (fixed intervals) or Flowtime (count up, earned break).
import { store } from './store.js';
import { uid } from './util.js';
import { chime } from './audio.js';
import { notify } from './reminders.js';

const F = () => store.state.focus;
const cfg = () => store.state.settings.focus;

export const PHASES = { focus: 'Focus', short: 'Short break', long: 'Long break' };

export function phaseLength(phase = F().phase) {
  const c = cfg();
  if (c.mode === 'flow') return phase === 'focus' ? 0 : F().flowBreak || c.short * 60;
  return (phase === 'focus' ? c.work : phase === 'short' ? c.short : c.long) * 60;
}
export function elapsed() { const f = F(); return f.elapsed + (f.running && f.startedAt ? (Date.now() - f.startedAt) / 1000 : 0); }
export function remaining() { const L = phaseLength(); return L ? Math.max(0, L - elapsed()) : null; }
export const isActive = () => F().running || F().elapsed > 0;
/** 0..1 progress through the current phase (flow focus mode loops every 25 min for the ring). */
export function fraction() {
  const L = phaseLength();
  if (!L) return (elapsed() % 1500) / 1500;
  return Math.min(1, elapsed() / L);
}
/** The number shown on the clock face. */
export const displaySeconds = () => (phaseLength() ? remaining() : elapsed());

export function start() {
  store.update(s => { const f = s.focus; if (f.running) return; f.running = true; f.startedAt = Date.now(); }, { source: 'focus' });
}
export function pause() {
  store.update(s => { const f = s.focus; if (!f.running) return; f.elapsed += (Date.now() - f.startedAt) / 1000; f.running = false; f.startedAt = null; }, { source: 'focus' });
}
export const toggle = () => (F().running ? pause() : start());
export function reset() { store.update(s => Object.assign(s.focus, { running: false, startedAt: null, elapsed: 0 }), { source: 'focus' }); }
export function setPhase(phase) { store.update(s => Object.assign(s.focus, { phase, running: false, startedAt: null, elapsed: 0 }), { source: 'focus' }); }
export function setTask(id) { store.update(s => { s.focus.taskId = id || null; }, { source: 'focus' }); }
export function setMode(mode) {
  store.update(s => { s.settings.focus.mode = mode; Object.assign(s.focus, { phase: 'focus', running: false, startedAt: null, elapsed: 0, flowBreak: 0 }); }, { source: 'focus' });
}

function logSession(secs) {
  const f = F();
  const end = Date.now();
  store.update(s => {
    s.sessions.push({ id: uid(), start: end - secs * 1000, end, minutes: Math.round((secs / 60) * 10) / 10, taskId: f.taskId, type: 'focus' });
    const t = s.tasks.find(x => x.id === f.taskId);
    if (t) { t.tracked = (t.tracked || 0) + secs; if (t.status === 'todo') t.status = 'doing'; }
  }, { source: 'focus' });
}

/** Ends the current phase and moves to the next one. */
export function finish() {
  const f = F(), c = cfg();
  const secs = elapsed();
  const sounds = store.state.settings.sounds;
  if (f.phase === 'focus') {
    if (secs >= 60) logSession(secs);
    const cycle = f.cycle + 1;
    const next = c.mode === 'flow' ? 'short' : cycle % c.longEvery === 0 ? 'long' : 'short';
    const flowBreak = c.mode === 'flow' ? Math.max(60, Math.round(secs / Math.max(1, c.flowRatio))) : 0;
    store.update(s => Object.assign(s.focus, { phase: next, cycle, running: !!c.autoBreak, startedAt: c.autoBreak ? Date.now() : null, elapsed: 0, flowBreak }), { source: 'focus' });
    if (sounds) chime('end');
    notify('Focus session complete', `${Math.round(secs / 60)} minutes of focus. Time for a ${next === 'long' ? 'long ' : ''}break.`, { silent: true });
  } else {
    store.update(s => Object.assign(s.focus, { phase: 'focus', running: !!c.autoFocus, startedAt: c.autoFocus ? Date.now() : null, elapsed: 0, flowBreak: 0 }), { source: 'focus' });
    if (sounds) chime('soft');
    notify('Break is over', 'Ready for the next focus session?', { silent: true });
  }
}

export function tick() {
  const f = F();
  if (!f.running) return;
  const L = phaseLength();
  if (L && elapsed() >= L) finish();
}
