// Urgency: how pressing a task is right now, from 0 (calm) to 1 (due now).
// Each task has a curve that runs from when it was listed (or its start date)
// to its due time; where "now" falls on that curve is its urgency. Windows can
// be weeks, hours or minutes. Priority sets where the curve starts.
// Pure functions with no imports: the Wallpaper Engine wallpaper inlines this file.

export const URGENCY_CURVES = {
  late: { name: 'Builds late', cx: 0.8, cy: 0.12, hint: 'Calm at first, then ramps up near the deadline' },
  steady: { name: 'Steady', cx: 0.5, cy: 0.5, hint: 'Builds evenly from start to deadline' },
  early: { name: 'Early push', cx: 0.15, cy: 0.88, hint: 'Pressing right from the start' },
  last: { name: 'Last minute', cx: 0.97, cy: 0.02, hint: 'Barely matters until just before it’s due' },
};
export const DEFAULT_CURVE = 'late';
/** Where urgency starts, by priority (None, Low, Medium, High, Urgent). */
export const PRIORITY_FLOOR = [0, 0.05, 0.15, 0.3, 0.5];
export const URGENCY_LEVELS = { calm: 'Calm', rising: 'Building', high: 'Pressing', critical: 'Critical', overdue: 'Overdue' };

const clamp01 = v => Math.min(1, Math.max(0, +v || 0));
function localDate(ds) { const p = String(ds).split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]); }

/** Due moment in ms: the due time, or the end of the due day for all-day tasks. */
export function dueAt(t) {
  if (!t || !t.due) return null;
  const d = localDate(t.due);
  if (t.dueTime) { const hm = t.dueTime.split(':').map(Number); d.setHours(hm[0], hm[1], 0, 0); } else d.setHours(23, 59, 0, 0);
  return d.getTime();
}

/** The curve a task uses: { cx, cy } control point (0..1) and the starting level. */
export function urgencyCurve(t) {
  const u = (t && t.urgency) || {};
  const preset = URGENCY_CURVES[u.curve] || (u.curve === 'custom' ? null : URGENCY_CURVES[DEFAULT_CURVE]);
  return {
    curve: preset ? (URGENCY_CURVES[u.curve] ? u.curve : DEFAULT_CURVE) : 'custom',
    cx: clamp01(preset ? preset.cx : u.cx != null ? u.cx : 0.8),
    cy: clamp01(preset ? preset.cy : u.cy != null ? u.cy : 0.12),
    floor: clamp01(u.floor != null ? u.floor : PRIORITY_FLOOR[(t && t.priority) || 0] || 0),
  };
}

/**
 * Height of the curve at x (both 0..1): a quadratic Bézier from (0, floor)
 * through the control point to (1, 1). Monotonic, so it never "calms down".
 */
export function curveAt(x, c) {
  x = clamp01(x);
  const cx = c.cx, a = 1 - 2 * cx;
  let s;
  if (Math.abs(a) < 1e-6) s = cx > 0 ? x / (2 * cx) : x;
  else s = (-cx + Math.sqrt(Math.max(0, cx * cx + a * x))) / a;
  s = clamp01(s);
  const py = c.floor + c.cy * (1 - c.floor);
  return clamp01((1 - s) * (1 - s) * c.floor + 2 * (1 - s) * s * py + s * s);
}

/** The window the curve spans, in ms: { from, to } or null without a due date. */
export function urgencyWindow(t) {
  const to = dueAt(t);
  if (to == null) return null;
  let from = t.start ? localDate(t.start).getTime() : (t.createdAt || to - 864e5);
  if (from >= to) from = to - 36e5; // listed after it was due: treat the last hour as the window
  return { from, to };
}

/** Urgency right now: { value 0..1, level, overdue, x (0..1 along the window), from, to, curve }. */
export function urgencyAt(t, now = Date.now()) {
  const curve = urgencyCurve(t);
  if (!t || t.status === 'done') return { value: 0, level: 'calm', overdue: false, done: true, x: null, from: null, to: null, curve };
  const win = urgencyWindow(t);
  if (!win) return { value: curve.floor, level: levelOf(curve.floor, false), overdue: false, x: null, from: null, to: null, curve };
  if (now >= win.to) return { value: 1, level: 'overdue', overdue: true, x: 1, from: win.from, to: win.to, curve };
  const x = Math.max(0, (now - win.from) / (win.to - win.from));
  const value = curveAt(x, curve);
  return { value, level: levelOf(value, false), overdue: false, x, from: win.from, to: win.to, curve };
}

export function levelOf(v, overdue) {
  if (overdue) return 'overdue';
  return v >= 0.85 ? 'critical' : v >= 0.6 ? 'high' : v >= 0.3 ? 'rising' : 'calm';
}

/** Glow colour as "r, g, b": teal when calm, through amber, to red when due. */
export function urgencyRGB(v, overdue) {
  if (overdue) return '255, 77, 109';
  const hue = 168 - 168 * clamp01(v); // 168 teal → 0 red
  const s = 0.86, l = 0.58;
  const k = n => (n + hue / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = n => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0), f(8), f(4)].map(x => Math.round(x * 255)).join(', ');
}

/** A short human label for a span of time: minutes, hours or days. */
export function spanLabel(ms) {
  const m = Math.round(Math.abs(ms) / 60e3);
  if (m < 120) return `${m} min`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h`;
  return `${Math.round(h / 24)} days`;
}
