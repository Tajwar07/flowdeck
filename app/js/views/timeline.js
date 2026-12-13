// Timeline page: full Gantt chart of every scheduled task.
import { store } from '../store.js';
import * as M from '../model.js';
import { $, $$, esc, addDays, startOfWeek, pdate, diffDays, fmtDur, today, relDay, paint } from '../util.js';
import { icon } from '../icons.js';
import { toast } from '../ui.js';
import { renderGantt, ZOOMS } from '../gantt.js';
import { openTask } from '../panel.js';

let root, chart, scrolledOnce = false;

function computeRange(tasks, zoom) {
  const now = new Date();
  let min = addDays(now, -10), max = addDays(now, zoom === 'month' ? 120 : zoom === 'week' ? 56 : 28);
  for (const t of tasks) {
    const s = t.start || t.due, e = t.due || t.start;
    if (!s) continue;
    const ps = pdate(s), pe = pdate(e);
    if (ps < min && diffDays(ps, now) < 120) min = ps;
    if (pe > max && diffDays(now, pe) < 365) max = pe;
  }
  const from = startOfWeek(addDays(min, -3), 1);
  return { from, days: Math.max(28, diffDays(from, addDays(max, 10))) };
}

export default {
  mount(host) {
    root = host;
    scrolledOnce = false;
    root.innerHTML = `
      <header class="view-head" style="--c:#9b87ff">
        <div class="vh-title"><span class="vh-icon">${icon('gantt', 22)}</span><div><h1>Timeline</h1><p class="vh-sub tl-sub"></p></div></div>
        <div class="vh-actions">
          <div class="seg" data-role="zoom">${Object.entries(ZOOMS).map(([k, z]) => `<button data-zoom="${k}">${z.label}</button>`).join('')}</div>
          <div class="seg" data-role="group"><button data-group="list">By list</button><button data-group="priority">By priority</button><button data-group="status">By status</button><button data-group="none">Flat</button></div>
          <button class="btn btn-ghost" data-act="done">${icon('check-circle', 16)}Completed</button>
          <button class="btn btn-ghost" data-act="today">${icon('target', 16)}Today</button>
        </div>
      </header>
      <div class="card gantt-card"></div>
      <section class="unsched card">
        <div class="us-h"><h4>${icon('hourglass', 15)}Not on the timeline yet</h4><span class="muted small">Drag onto the chart, or click “Schedule” to give it dates.</span></div>
        <div class="us-list"></div>
      </section>
      <p class="tl-legend muted small">${icon('info', 13)} Drag bars to move them, drag the ends to change start or due dates. Arrows show dependencies (red = scheduled before what it depends on).</p>`;
    root.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.zoom) { store.update(s => { s.settings.ganttZoom = b.dataset.zoom; }); scrolledOnce = false; return; }
      if (b.dataset.group) { store.update(s => { s.settings.ganttGroup = b.dataset.group; }); return; }
      if (b.dataset.act === 'done') { store.update(s => { s.settings.ganttDone = !s.settings.ganttDone; }); return; }
      if (b.dataset.act === 'today') { chart?.scrollToToday(true); return; }
      if (b.dataset.sched) {
        const t = M.task(b.dataset.sched);
        const len = Math.max(1, Math.ceil((t.estimate || 240) / 360));
        M.updateTask(t.id, { start: today(), due: t.due && t.due >= today() ? t.due : M.nextRepeatDate(today(), 'daily', len - 1 || 0) });
        toast(`Scheduled “${t.title}”`, { type: 'success', icon: 'gantt' });
      }
      if (b.dataset.openId) openTask(b.dataset.openId);
    });
    this.update({ first: true });
  },

  update(meta = {}) {
    if (!root?.isConnected) return;
    const st = store.state.settings;
    const zoom = st.ganttZoom in ZOOMS ? st.ganttZoom : 'week';
    $$('[data-zoom]', root).forEach(b => b.classList.toggle('on', b.dataset.zoom === zoom));
    $$('[data-group]', root).forEach(b => b.classList.toggle('on', b.dataset.group === st.ganttGroup));
    $('[data-act="done"]', root).classList.toggle('on', st.ganttDone);

    const all = store.state.tasks.filter(t => st.ganttDone || !M.isDone(t));
    const dated = all.filter(t => t.start || t.due);
    const { from, days } = computeRange(dated, zoom);
    const card = $('.gantt-card', root);
    // Redraw the chart only when something it shows changed (no flicker on unrelated updates or syncs).
    const sig = JSON.stringify([today(), zoom, st.ganttGroup, st.ganttDone, +from, days, store.state.lists.map(l => [l.id, l.name, l.color]),
      dated.map(t => [t.id, t.title, t.start, t.due, t.dueTime, t.status, t.priority, M.progress(t), t.dependsOn, t.listId, t.important])]);
    const same = !meta.first && card._sig === sig && chart;
    card._sig = sig;
    if (!same) this.drawChart(card, dated, from, days, zoom, st, meta);
    this.rest(dated);
  },

  drawChart(card, dated, from, days, zoom, st, meta) {
    const prevLeft = card.querySelector('.g-scroll')?.scrollLeft, prevTop = card.querySelector('.g-scroll')?.scrollTop;
    chart = renderGantt(card, {
      tasks: dated, from, days, dayW: ZOOMS[zoom].dayW, groupBy: st.ganttGroup, animate: !!meta.first || !scrolledOnce,
      nameW: innerWidth < 700 ? 136 : undefined, // phones: leave room for the bars
      onOpen: id => openTask(id),
      onChange: (id, patch) => { M.updateTask(id, patch); toast(patch.start === patch.due ? `Moved to ${relDay(patch.start)}` : `Now ${relDay(patch.start)} → ${relDay(patch.due)}`, { icon: 'gantt' }); },
    });
    if (!scrolledOnce) { chart.scrollToToday(); scrolledOnce = true; }
    else if (prevLeft != null) { chart.scroller.scrollLeft = prevLeft; chart.scroller.scrollTop = prevTop; }
  },

  rest(dated) {
    const open = dated.filter(t => !M.isDone(t));
    const over = open.filter(M.isOverdue).length;
    const blocked = open.filter(M.isBlocked).length;
    $('.tl-sub', root).textContent = `${open.length} scheduled · ${over} overdue · ${blocked} blocked by dependencies`;

    const unsched = store.state.tasks.filter(t => !M.isDone(t) && !t.start && !t.due).sort((a, b) => M.smartScore(b) - M.smartScore(a)).slice(0, 24);
    $('.unsched', root).hidden = !unsched.length;
    const changed = paint($('.us-list', root), unsched.map(t => `<div class="us-item" draggable="true" data-task="${t.id}" style="--c:${M.listColor(t)}">
      <i class="pdot" style="--c:${M.PRIO[t.priority].color}"></i><button class="us-t" data-open-id="${t.id}">${esc(t.title)}</button>
      ${t.estimate ? `<small>${fmtDur(t.estimate * 60)}</small>` : ''}<button class="chip" data-sched="${t.id}">Schedule</button></div>`).join(''));
    if (changed) $$('.us-item', root).forEach(el => el.addEventListener('dragstart', e => { e.dataTransfer.setData('text/x-task', el.dataset.task); e.dataTransfer.effectAllowed = 'move'; }));
  },
};
