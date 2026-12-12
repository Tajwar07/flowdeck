// The urgency graph: shows how a task's urgency builds from when it was listed
// to when it's due, with a draggable curve and a marker for "now". Used in the
// New task window and the task panel.
import { esc, fmt, fmtTime, clamp } from './util.js';
import { icon } from './icons.js';
import { URGENCY_CURVES, URGENCY_LEVELS, urgencyAt, urgencyCurve, curveAt, urgencyRGB, spanLabel } from './urgency.js';

const W = 320, H = 150, X0 = 34, X1 = 310, Y0 = 12, Y1 = 118;
const px = x => X0 + x * (X1 - X0);
const py = y => Y1 - y * (Y1 - Y0);

/** When the curve first reaches `level` (ms), or null. */
function crossing(c, level, from, to) {
  if (curveAt(1, c) < level) return null;
  let a = 0, b = 1;
  for (let i = 0; i < 30; i++) { const m = (a + b) / 2; if (curveAt(m, c) >= level) b = m; else a = m; }
  return from + b * (to - from);
}

function when(ms, span) {
  const d = new Date(ms);
  if (span < 36 * 36e5 && new Date().toDateString() === d.toDateString()) return fmtTime(d);
  if (span < 36 * 36e5) return fmt(d, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  return fmt(d, { weekday: 'short', day: 'numeric', month: 'short' });
}

/** Tick labels for the x axis, in minutes, hours or days depending on the window. */
function ticks(from, to) {
  const span = to - from, out = [];
  for (let i = 0; i <= 4; i++) {
    const ms = from + (span * i) / 4, d = new Date(ms);
    let label;
    if (span <= 3 * 36e5) label = i === 0 ? '0' : `${Math.round((span * i) / 4 / 6e4)} min`;
    else if (span <= 48 * 36e5) label = fmtTime(d);
    else label = fmt(d, { day: 'numeric', month: 'short' });
    out.push({ x: i / 4, label });
  }
  return out;
}

let seq = 0;
function svg(t, now, id) {
  const u = urgencyAt(t, now), c = urgencyCurve(t);
  const ctlY = c.floor + c.cy * (1 - c.floor);
  const path = `M${px(0)},${py(c.floor)} Q${px(c.cx)},${py(ctlY)} ${px(1)},${py(1)}`;
  const area = `${path} L${px(1)},${py(0)} L${px(0)},${py(0)} Z`;
  const grid = [0.25, 0.5, 0.75].map(v => `<line class="ug-grid" x1="${X0}" x2="${X1}" y1="${py(v)}" y2="${py(v)}"/>`).join('');
  const tk = u.from != null ? ticks(u.from, u.to) : [{ x: 0, label: 'Listed' }, { x: 1, label: 'Due' }];
  const xl = tk.map((k, i) => `<text class="ug-x" x="${px(k.x)}" y="${H - 6}" text-anchor="${i === 0 ? 'start' : i === tk.length - 1 ? 'end' : 'middle'}">${esc(k.label)}</text>`).join('');
  const nowX = u.x != null ? clamp(u.x, 0, 1) : null;
  const col = urgencyRGB(u.value, u.overdue);
  return `<svg class="ug-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Urgency curve">
    <defs>
      <linearGradient id="ugGrad${id}" x1="0" y1="1" x2="0" y2="0">
        <stop offset="0" stop-color="rgb(${urgencyRGB(0)})"/><stop offset=".5" stop-color="rgb(${urgencyRGB(0.5)})"/><stop offset="1" stop-color="rgb(${urgencyRGB(1)})"/>
      </linearGradient>
      <linearGradient id="ugFill${id}" x1="0" y1="1" x2="0" y2="0">
        <stop offset="0" stop-color="rgb(${urgencyRGB(0)})" stop-opacity=".05"/><stop offset="1" stop-color="rgb(${urgencyRGB(1)})" stop-opacity=".32"/>
      </linearGradient>
    </defs>
    ${grid}
    <line class="ug-axis" x1="${X0}" x2="${X1}" y1="${Y1}" y2="${Y1}"/>
    <text class="ug-y" x="${X0 - 6}" y="${py(1) + 4}" text-anchor="end">Due</text>
    <text class="ug-y" x="${X0 - 6}" y="${py(0.5) + 4}" text-anchor="end">50%</text>
    <text class="ug-y" x="${X0 - 6}" y="${py(0) + 4}" text-anchor="end">Calm</text>
    <path class="ug-area" d="${area}" fill="url(#ugFill${id})"/>
    <line class="ug-tan" x1="${px(0)}" y1="${py(c.floor)}" x2="${px(c.cx)}" y2="${py(ctlY)}"/>
    <line class="ug-tan" x1="${px(c.cx)}" y1="${py(ctlY)}" x2="${px(1)}" y2="${py(1)}"/>
    <path class="ug-line" d="${path}" stroke="url(#ugGrad${id})"/>
    ${nowX != null ? `<line class="ug-now" x1="${px(nowX)}" x2="${px(nowX)}" y1="${Y0}" y2="${Y1}"/>
      <circle class="ug-dot" cx="${px(nowX)}" cy="${py(u.value)}" r="5" style="--c:rgb(${col})"/>
      <text class="ug-nowl" x="${clamp(px(nowX), X0 + 16, X1 - 16)}" y="${Y0 - 2}" text-anchor="middle">now</text>` : ''}
    <circle class="ug-handle" cx="${px(c.cx)}" cy="${py(ctlY)}" r="8"><title>Drag to reshape the curve</title></circle>
    ${xl}
  </svg>`;
}

function summary(t, now) {
  const u = urgencyAt(t, now), c = urgencyCurve(t);
  if (u.done) return 'Done: no urgency.';
  if (u.from == null) return `${icon('info', 13)} Set a due date to see urgency build over time.`;
  if (u.overdue) return `<b class="ug-lvl" style="--c:rgb(${urgencyRGB(1, true)})">Overdue</b> since ${esc(when(u.to, u.to - u.from))}`;
  const span = u.to - u.from;
  const parts = [`<b class="ug-lvl" style="--c:rgb(${urgencyRGB(u.value)})">${URGENCY_LEVELS[u.level]} · ${Math.round(u.value * 100)}%</b>`, `${spanLabel(u.to - now)} left`];
  const hi = crossing(c, 0.6, u.from, u.to), cr = crossing(c, 0.85, u.from, u.to);
  if (hi && hi > now) parts.push(`pressing from ${esc(when(hi, span))}`);
  else if (cr && cr > now) parts.push(`critical from ${esc(when(cr, span))}`);
  return parts.join(' · ');
}

/**
 * Mount an urgency editor in `host`.
 * getTask(): the task (or a draft with due, dueTime, start, createdAt, priority, urgency).
 * onChange(urgency): called with { curve } or { curve: 'custom', cx, cy }.
 */
export function mountUrgencyEditor(host, { getTask, onChange }) {
  host.classList.add('ug');
  const id = ++seq;
  const draw = () => {
    const t = getTask(), c = urgencyCurve(t);
    host.innerHTML = `<div class="ug-presets">${Object.entries(URGENCY_CURVES).map(([k, p]) => `<button type="button" class="chip ${c.curve === k ? 'on' : ''}" data-curve="${k}" data-tip="${esc(p.hint)}">${esc(p.name)}</button>`).join('')}
        <button type="button" class="chip ${c.curve === 'custom' ? 'on' : ''}" data-curve="custom" data-tip="Drag the dot on the graph">Custom</button></div>
      <div class="ug-plot">${svg(t, Date.now(), id)}</div>
      <div class="ug-sum">${summary(t, Date.now())}</div>`;
  };
  host.addEventListener('click', e => {
    const b = e.target.closest('[data-curve]');
    if (!b) return;
    const c = urgencyCurve(getTask());
    onChange(b.dataset.curve === 'custom' ? { curve: 'custom', cx: c.cx, cy: c.cy } : { curve: b.dataset.curve });
    draw();
  });
  host.addEventListener('pointerdown', e => {
    const s = e.target.closest('.ug-svg');
    if (!s || e.button !== 0) return;
    e.preventDefault();
    const toCurve = ev => {
      const m = host.querySelector('.ug-svg')?.getScreenCTM()?.inverse(); // redrawn while dragging
      if (!m) return null;
      const p = new DOMPoint(ev.clientX, ev.clientY).matrixTransform(m);
      const floor = urgencyCurve(getTask()).floor;
      const cx = clamp((p.x - X0) / (X1 - X0), 0.02, 0.98);
      const yAbs = clamp((Y1 - p.y) / (Y1 - Y0), floor, 1);
      return { curve: 'custom', cx: Math.round(cx * 100) / 100, cy: Math.round(((yAbs - floor) / Math.max(0.01, 1 - floor)) * 100) / 100 };
    };
    const move = ev => { const u = toCurve(ev); if (u) { onChange(u, { live: true }); draw(); } };
    const up = ev => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); const u = toCurve(ev); if (u) { onChange(u); draw(); } };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
    move(e);
  });
  draw();
  return { refresh: draw };
}
