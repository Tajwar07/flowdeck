// Gantt chart renderer: sticky task column, draggable/resizable bars,
// dependency arrows, today line. Used by the Timeline page and the dashboard.
import * as M from './model.js';
import { esc, dstr, pdate, addDays, diffDays, fmt, today, motionOK, relDay } from './util.js';
import { icon } from './icons.js';

const GROUPERS = {
  list: t => { const l = M.list(t.listId); return { key: t.listId, label: `${l?.icon || ''} ${l?.name || 'Tasks'}`, color: l?.color, order: l?.order ?? 0 }; },
  priority: t => ({ key: 'p' + t.priority, label: M.PRIO[t.priority].name + ' priority', color: M.PRIO[t.priority].color, order: -t.priority }),
  status: t => { const k = M.isDone(t) ? 'done' : t.status; return { key: k, label: { todo: 'To do', doing: 'In progress', done: 'Done' }[k], color: { todo: '#94a3b8', doing: '#4cc3ff', done: '#2ed3a0' }[k], order: { doing: 0, todo: 1, done: 2 }[k] }; },
  none: () => ({ key: 'all', label: 'All tasks', order: 0 }),
};

/** start/end day indexes of a task relative to `from` (inclusive). */
export function spanOf(t, from) {
  const s = t.start || t.due, e = t.due || t.start;
  if (!s) return null;
  return { s: diffDays(from, pdate(s)), e: diffDays(from, pdate(e)) };
}

export function renderGantt(host, opts) {
  const { tasks, from, days, dayW = 32, nameW = 260, rowH = 40, compact = false, groupBy = 'list', animate = true, onOpen, onChange } = opts;
  const to = addDays(from, days);
  const rows = [];
  const visible = tasks.filter(t => { const sp = spanOf(t, from); return sp && sp.e >= 0 && sp.s < days; });
  const grouper = GROUPERS[groupBy] || GROUPERS.none;
  const groups = new Map();
  for (const t of visible) {
    const g = grouper(t);
    if (!groups.has(g.key)) groups.set(g.key, { ...g, items: [] });
    groups.get(g.key).items.push(t);
  }
  const sortedGroups = [...groups.values()].sort((a, b) => a.order - b.order);
  for (const g of sortedGroups) {
    g.items.sort((a, b) => (a.start || a.due).localeCompare(b.start || b.due) || (a.due || '').localeCompare(b.due || ''));
    if (groupBy !== 'none' && !compact) rows.push({ type: 'group', g });
    for (const t of g.items) rows.push({ type: 'task', t });
  }

  const todayIdx = diffDays(from, new Date());
  const firstSat = (6 - from.getDay() + 7) % 7;
  // header: months + days
  let months = '', daysRow = '';
  let mStart = 0;
  for (let i = 0; i <= days; i++) {
    const d = addDays(from, i);
    if (i === days || (i > 0 && d.getDate() === 1)) {
      const md = addDays(from, mStart);
      months += `<div class="g-month" style="left:${mStart * dayW}px;width:${(i - mStart) * dayW}px"><span>${fmt(md, { month: 'long', year: (i - mStart) * dayW > 140 ? 'numeric' : undefined })}</span></div>`;
      mStart = i;
    }
    if (i < days) {
      const wk = d.getDay() === 0 || d.getDay() === 6;
      const label = dayW >= 26 ? d.getDate() : (d.getDay() === 1 ? d.getDate() : '');
      const wd = dayW >= 44 ? `<small>${fmt(d, { weekday: 'short' })}</small>` : '';
      daysRow += `<div class="g-day ${wk ? 'wk' : ''} ${i === todayIdx ? 'today' : ''}" style="left:${i * dayW}px;width:${dayW}px">${wd}<b>${label}</b></div>`;
    }
  }

  const bar = t => {
    const { s, e } = spanOf(t, from);
    const cs = Math.max(0, s), ce = Math.min(days - 1, e);
    const left = cs * dayW + 3, width = Math.max(dayW - 6, (ce - cs + 1) * dayW - 6);
    const prog = M.progress(t), done = M.isDone(t), od = M.isOverdue(t);
    const color = M.listColor(t);
    const label = esc(t.title);
    const inside = width > 90;
    return `<div class="g-bar ${done ? 'done' : ''} ${od ? 'over' : ''} ${s < 0 ? 'cut-l' : ''} ${e >= days ? 'cut-r' : ''} ${M.isBlocked(t) ? 'blocked' : ''}"
        data-id="${t.id}" style="left:${left}px;width:${width}px;--c:${color};--pc:${M.PRIO[t.priority].color}">
      <i class="g-prog" style="width:${prog}%"></i>
      ${inside ? `<span class="g-label">${done ? icon('check', 12) : ''}${label}</span>` : ''}
      ${opts.editable !== false ? '<i class="g-h l"></i><i class="g-h r"></i>' : ''}
    </div>${inside ? '' : `<span class="g-out" style="left:${left + width + 8}px">${label}</span>`}`;
  };

  const rowsHTML = rows.map((r, i) => {
    if (r.type === 'group') return `<div class="g-row g-group" style="--c:${r.g.color || 'var(--accent)'}"><div class="g-name"><i class="dot"></i>${esc(r.g.label)}<span class="count">${r.g.items.length}</span></div><div class="g-track"></div></div>`;
    const t = r.t;
    const sp = spanOf(t, from);
    const dur = sp.e - sp.s + 1;
    return `<div class="g-row ${M.isDone(t) ? 'is-done' : ''}" data-row="${t.id}" style="--ri:${i}">
      <div class="g-name" data-open="${t.id}" title="${esc(t.title)}"><i class="pdot" style="--c:${M.PRIO[t.priority].color}"></i><span class="g-tt">${esc(t.title)}</span>${compact ? '' : `<span class="g-dur">${dur}d</span>`}</div>
      <div class="g-track">${bar(t)}</div></div>`;
  }).join('');

  host.innerHTML = `<div class="gantt ${compact ? 'compact' : ''} ${animate && motionOK() ? 'animate' : ''}" style="--dayw:${dayW}px;--namew:${nameW}px;--rowh:${rowH}px;--days:${days};--sat:${firstSat}">
    <div class="g-scroll">
      <div class="g-table" style="width:${nameW + days * dayW}px">
        <div class="g-row g-header"><div class="g-name">${compact ? 'Next ' + days + ' days' : 'Task'}</div><div class="g-track"><div class="g-months">${months}</div><div class="g-days">${daysRow}</div></div></div>
        ${rowsHTML || `<div class="g-empty">${icon('gantt', 28)}<p>No scheduled tasks in this range.</p><span>Give tasks a start and due date to see them here.</span></div>`}
        ${todayIdx >= 0 && todayIdx < days ? `<div class="g-today" style="left:${nameW + todayIdx * dayW + dayW / 2}px"><span>Today</span></div>` : ''}
        <svg class="g-deps"></svg>
      </div>
    </div>
  </div>`;

  const table = host.querySelector('.g-table');
  const token = (host._gantt = {});
  // Positions come from layout offsets (not getBoundingClientRect) so the
  // bar grow animation and a stale re-render can't skew the arrows.
  const barBox = bar => {
    const row = bar.closest('.g-row');
    const x = nameW + parseFloat(bar.style.left), w = parseFloat(bar.style.width);
    return { l: x, r: x + w, y: row.offsetTop + bar.offsetTop + bar.offsetHeight / 2 };
  };
  const drawDeps = () => {
    if (host._gantt !== token || !table.isConnected) return;
    const svg = table.querySelector('.g-deps');
    if (!svg) return;
    svg.setAttribute('width', table.scrollWidth);
    svg.setAttribute('height', table.scrollHeight);
    let paths = '';
    for (const t of visible) {
      for (const depId of t.dependsOn || []) {
        const a = table.querySelector(`.g-bar[data-id="${depId}"]`), b = table.querySelector(`.g-bar[data-id="${t.id}"]`);
        if (!a || !b) continue;
        const ra = barBox(a), rb = barBox(b);
        const x1 = ra.r, y1 = ra.y;
        const x2 = rb.l, y2 = rb.y;
        const bad = x2 < x1 - 2 && !M.isDone(M.task(depId) || {});
        const mid = x1 + 10;
        const d = x2 - 12 > mid ? `M${x1} ${y1} H${mid} V${y2} H${x2 - 2}` : `M${x1} ${y1} h10 V${(y1 + y2) / 2} H${x2 - 14} V${y2} H${x2 - 2}`;
        paths += `<path class="${bad ? 'bad' : ''}" d="${d}" marker-end="url(#arrow-${bad ? 'bad' : 'ok'})"/>`;
      }
    }
    svg.innerHTML = `<defs><marker id="arrow-ok" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="var(--text-3)"/></marker><marker id="arrow-bad" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="var(--danger)"/></marker></defs>${paths}`;
  };
  requestAnimationFrame(drawDeps);

  // open on name click
  host.querySelectorAll('[data-open]').forEach(n => n.addEventListener('click', () => onOpen?.(n.dataset.open)));

  // drag / resize bars
  if (opts.editable !== false) {
    host.querySelectorAll('.g-bar').forEach(b => b.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      e.preventDefault();
      const t = M.task(b.dataset.id);
      const sp = spanOf(t, from);
      const mode = e.target.classList.contains('l') ? 'l' : e.target.classList.contains('r') ? 'r' : 'move';
      const x0 = e.clientX, left0 = parseFloat(b.style.left), width0 = parseFloat(b.style.width);
      let dd = 0, moved = false;
      b.setPointerCapture(e.pointerId);
      b.classList.add('dragging');
      const tip = document.createElement('div');
      tip.className = 'g-tip';
      b.append(tip);
      const show = () => {
        const ns = mode === 'r' ? sp.s : sp.s + dd, ne = mode === 'l' ? sp.e : sp.e + dd;
        tip.textContent = `${fmt(addDays(from, Math.min(ns, ne)), { day: 'numeric', month: 'short' })} → ${fmt(addDays(from, Math.max(ns, ne)), { day: 'numeric', month: 'short' })}`;
      };
      const move = ev => {
        const dx = ev.clientX - x0;
        if (Math.abs(dx) > 3) moved = true;
        dd = Math.round(dx / dayW);
        if (mode === 'move') b.style.left = left0 + dd * dayW + 'px';
        else if (mode === 'r') b.style.width = Math.max(dayW - 6, width0 + dd * dayW) + 'px';
        else { const nd = Math.min(dd, sp.e - sp.s); b.style.left = left0 + nd * dayW + 'px'; b.style.width = Math.max(dayW - 6, width0 - nd * dayW) + 'px'; }
        show();
        drawDeps();
      };
      const up = () => {
        b.removeEventListener('pointermove', move);
        b.removeEventListener('pointerup', up);
        b.removeEventListener('pointercancel', up);
        b.classList.remove('dragging');
        tip.remove();
        if (!moved) { onOpen?.(t.id); return; }
        if (!dd) return;
        let ns = sp.s, ne = sp.e;
        if (mode === 'move') { ns += dd; ne += dd; } else if (mode === 'r') ne = Math.max(ns, ne + dd); else ns = Math.min(ne, ns + dd);
        onChange?.(t.id, { start: dstr(addDays(from, ns)), due: dstr(addDays(from, ne)) });
      };
      b.addEventListener('pointermove', move);
      b.addEventListener('pointerup', up);
      b.addEventListener('pointercancel', up);
      show();
    }));
  }

  // drop unscheduled tasks onto the chart
  const scroller = host.querySelector('.g-scroll');
  scroller.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('text/x-task')) { e.preventDefault(); scroller.classList.add('drop-ok'); } });
  scroller.addEventListener('dragleave', e => { if (!scroller.contains(e.relatedTarget)) scroller.classList.remove('drop-ok'); });
  scroller.addEventListener('drop', e => {
    const id = e.dataTransfer.getData('text/x-task');
    scroller.classList.remove('drop-ok');
    if (!id) return;
    e.preventDefault();
    const x = e.clientX - table.getBoundingClientRect().left - nameW;
    if (x < 0) return;
    const idx = Math.floor(x / dayW);
    const t = M.task(id);
    const len = Math.max(1, Math.ceil((t?.estimate || 240) / 360));
    onChange?.(id, { start: dstr(addDays(from, idx)), due: dstr(addDays(from, idx + len - 1)) });
  });

  return {
    scrollToToday(smooth = false) {
      if (todayIdx < 0 || todayIdx >= days) return;
      scroller.scrollTo({ left: Math.max(0, todayIdx * dayW - dayW * 4), behavior: smooth ? 'smooth' : 'auto' });
    },
    scroller,
    to,
  };
}

export const ZOOMS = { day: { dayW: 64, label: 'Days' }, week: { dayW: 34, label: 'Weeks' }, month: { dayW: 16, label: 'Months' } };
export const relLabel = relDay;
export const todayStr = today;
