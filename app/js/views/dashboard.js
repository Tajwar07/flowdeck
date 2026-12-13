// Dashboard: customisable widget grid (drag to reorder, hide/show).
import { store, DASH_WIDGETS } from '../store.js';
import * as M from '../model.js';
import { $, $$, esc, today, dstr, addDays, pdate, fmt, fmtTime, fmtDur, relDay, greeting, countUp, countdown, combine, motionOK, debounce, startOfDay, plural, paintWith } from '../util.js';
import { icon } from '../icons.js';
import { toast } from '../ui.js';
import { taskRowHTML, bindTasks } from '../taskrow.js';
import { renderGantt } from '../gantt.js';
import { openTask } from '../panel.js';
import { openPlanner } from '../planner.js';
import { openQuickAdd } from '../quickadd.js';
import * as F from '../focus-engine.js';

let root, editing = false, firstPaint = true;

const W = {
  hero: { title: 'Today', span: 8 },
  ring: { title: 'Daily progress', span: 4 },
  stats: { title: 'At a glance', span: 12 },
  agenda: { title: 'Agenda', span: 4 },
  gantt: { title: 'Timeline · next 2 weeks', span: 8 },
  matrix: { title: 'Priority matrix', span: 5 },
  chart: { title: 'Last 14 days', span: 7 },
  deadlines: { title: 'Upcoming deadlines', span: 4 },
  habits: { title: 'Habits today', span: 4 },
  insights: { title: 'Insights', span: 4 },
  scratch: { title: 'Scratchpad', span: 12 },
};

const view = {
  mount(host) {
    root = host;
    firstPaint = true;
    root.innerHTML = `<div class="dash-top">
        <div class="dash-date"><span class="eyebrow">${fmt(new Date(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</span></div>
        <div class="vh-actions">
          <button class="btn btn-ghost" data-act="customize">${icon('grid', 16)}<span>Customize</span></button>
        </div>
      </div>
      <div class="dash-tray"></div>
      <div class="dash"></div>`;
    bindTasks(root);
    root.addEventListener('click', onClick);
    root.addEventListener('input', debounce(e => {
      if (e.target.matches('.scratch-ta')) store.update(s => { s.scratch = e.target.value; }, { source: 'scratch' });
    }, 300));
    bindDrag();
    this.update({ first: true });
  },

  update(meta = {}) {
    if (!root?.isConnected) return;
    if (meta.source === 'scratch') return;
    const dash = $('.dash', root);
    const { order, hidden } = store.state.dashboard;
    const shown = order.filter(k => !hidden.includes(k) && W[k]);
    // keep widget shells, re-render their bodies
    const existing = new Map($$('.widget', dash).map(w => [w.dataset.w, w]));
    for (const [k, el] of existing) if (!shown.includes(k)) el.remove();
    shown.forEach((k, i) => {
      let el = existing.get(k);
      if (!el) {
        el = document.createElement('section');
        el.className = `widget card w-${k} ${firstPaint && motionOK() ? 'enter' : ''}`;
        el.dataset.w = k;
        el.style.setProperty('--span', W[k].span);
        el.style.setProperty('--i', i);
        el.innerHTML = `<header class="w-h"><h3>${W[k].title}</h3><span class="w-tools"></span><button class="icon-btn xs w-hide" data-hide="${k}" data-tip="Hide widget">${icon('eye-off', 14)}</button></header><div class="w-b"></div>`;
      }
      if (el.parentNode !== dash || el !== dash.children[i]) dash.insertBefore(el, dash.children[i] || null); // only move when the order changed
      const body = el.querySelector('.w-b');
      if (k === 'scratch' && body.querySelector('textarea') === document.activeElement) return;
      // render off-screen and repaint only if something changed (no flicker on background syncs)
      paintWith(body, tmp => R[k](tmp, el, firstPaint), { animate: firstPaint });
    });
    dash.classList.toggle('editing', editing);
    $('[data-act="customize"] span', root).textContent = editing ? 'Done' : 'Customize';
    $('[data-act="customize"]', root).classList.toggle('on', editing);
    $('.dash-tray', root).innerHTML = editing && hidden.length ? `<span class="muted">Hidden widgets:</span>${hidden.map(k => `<button class="chip" data-show="${k}">${icon('plus', 12)}${W[k]?.title || k}</button>`).join('')}` : editing ? '<span class="muted">Drag widgets to rearrange them. Use the eye icon to hide one.</span>' : '';
    firstPaint = false;
  },

  tick() {
    if (!root?.isConnected) return;
    const clockEl = root.querySelector('.hero-clock');
    if (clockEl) clockEl.textContent = fmtTime(new Date());
    const fp = root.querySelector('[data-live="focus"]');
    if (fp) fp.textContent = F.isActive() ? `${F.PHASES[store.state.focus.phase]} · ${Math.floor(F.displaySeconds() / 60)}:${String(Math.floor(F.displaySeconds() % 60)).padStart(2, '0')}` : '';
  },
};
export default view;

/* ------------------------------------------------------------ widgets */
const R = {
  hero(b, el, first) {
    const name = store.state.settings.userName;
    const plan = M.todayPlan();
    const evs = M.dayInstances(today()).filter(i => !i.allDay);
    const next = evs.find(i => i.end > new Date());
    const top3 = plan.open.slice().sort((a, c) => M.smartScore(c) - M.smartScore(a)).slice(0, 3);
    b.innerHTML = `<div class="hero">
      <div class="hero-main">
        <h1 class="hero-greet">${greeting()}<span class="nowrap">${name ? `, <span class="grad">${esc(name)}</span>` : ''}<span class="wave">👋</span></span></h1>
        <p class="hero-sub">${plan.open.length ? `<b>${plan.open.length}</b> task${plan.open.length > 1 ? 's' : ''} in My Day` : 'My Day is empty'} · <b>${evs.length}</b> event${evs.length === 1 ? '' : 's'} today${next ? ` · next: <b>${esc(next.ev.title)}</b> ${next.start > new Date() ? countdown(next.start - new Date()) : 'now'}` : ''}</p>
        <div class="hero-actions">
          <button class="btn btn-primary" data-act="plan">${icon('wand', 16)}Plan my day</button>
          <button class="btn btn-ghost" data-act="focus">${icon('timer', 16)}Start focus <span class="live-pill" data-live="focus"></span></button>
          <button class="btn btn-ghost" data-act="add">${icon('plus', 16)}Add task</button>
        </div>
      </div>
      <div class="hero-clock">${fmtTime(new Date())}</div>
    </div>
    <div class="top3"><div class="top3-h">${icon('target', 14)}Top 3 for today <span class="muted">— do these first</span></div>
      ${top3.length ? top3.map(t => taskRowHTML(t, { showList: true, compact: true })).join('') : '<div class="empty-mini">Nothing planned yet. Use <b>Plan my day</b> to pick what matters.</div>'}</div>`;
  },

  ring(b, el, first) {
    const plan = M.todayPlan();
    const done = plan.doneToday.length, total = done + plan.open.length;
    const pct = total ? Math.round((done / total) * 100) : 0;
    const Rr = 52, C = 2 * Math.PI * Rr;
    b.innerHTML = `<div class="pring">
      <svg viewBox="0 0 130 130"><defs><linearGradient id="pr-g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="var(--accent)"/><stop offset="1" stop-color="#ff6b9a"/></linearGradient></defs>
        <circle cx="65" cy="65" r="${Rr}" class="pr-bg"/><circle cx="65" cy="65" r="${Rr}" class="pr-fg" stroke-dasharray="${C}" stroke-dashoffset="${first && motionOK() ? C : C * (1 - pct / 100)}" data-target="${C * (1 - pct / 100)}"/></svg>
      <div class="pr-c"><b class="pr-n">${first ? 0 : pct}</b><span>%</span></div></div>
      <p class="pr-sub">${total ? `<b>${done}</b> of <b>${total}</b> done today` : 'Add tasks to My Day to track progress'}</p>
      <div class="pr-cap ${plan.planned * M.estimateFactor().factor > plan.free ? 'bad' : ''}">${icon('clock', 13)}${fmtDur(plan.planned * 60)} planned · ${fmtDur(plan.free * 60)} free</div>`;
    if (first) {
      const c = b.querySelector('.pr-fg'); // keep the element: `b` may be an off-screen copy
      requestAnimationFrame(() => requestAnimationFrame(() => { c.style.strokeDashoffset = c.dataset.target; }));
      countUp(b.querySelector('.pr-n'), pct, { dur: 1200 });
    }
  },

  stats(b, el, first) {
    const T = store.state.tasks;
    const td = today();
    const dueToday = T.filter(t => !M.isDone(t) && t.due === td).length;
    const overdue = T.filter(M.isOverdue).length;
    const days7 = M.lastDays(7);
    const comp = days7.map(M.completedOn);
    const focus = M.focusMinutesOn(td);
    const streak = M.completionStreak();
    const spark = (vals, color) => {
      const max = Math.max(1, ...vals);
      const pts = vals.map((v, i) => `${(i / (vals.length - 1)) * 100},${30 - (v / max) * 26}`).join(' ');
      return `<svg class="spark" viewBox="0 0 100 32" preserveAspectRatio="none"><polyline points="${pts}" style="stroke:${color}"/><polyline class="fill" points="0,32 ${pts} 100,32" style="fill:${color}"/></svg>`;
    };
    const tile = (k, label, val, ic, color, extra = '', link = '') => `<button class="stat" ${link ? `data-go="${link}"` : ''} style="--c:${color}">
      <span class="stat-ic">${icon(ic, 18)}</span><span class="stat-l">${label}</span><b class="stat-n" data-n="${val}">${first ? 0 : val}</b>${extra}</button>`;
    b.innerHTML = `<div class="stats">
      ${tile('due', 'Due today', dueToday, 'calendar', '#4cc3ff', '', '#/tasks/myday')}
      ${tile('over', 'Overdue', overdue, 'alert', overdue ? '#ff5d6c' : '#2ed3a0', overdue ? '<span class="stat-x">needs a decision</span>' : '<span class="stat-x">all clear</span>', '#/tasks/planned')}
      ${tile('week', 'Done this week', comp.reduce((a, c) => a + c, 0), 'check-circle', '#2ed3a0', spark(comp, '#2ed3a0'), '#/tasks/completed')}
      ${tile('focus', 'Focus today', focus, 'timer', '#ff6b9a', `<span class="stat-x">min · goal ${store.state.settings.focus.dailyGoal}</span>`, '#/focus')}
      ${tile('streak', 'Streak', streak, 'flame', '#ffb547', `<span class="stat-x">day${streak === 1 ? '' : 's'} in a row</span>`)}
    </div>`;
    if (first) b.querySelectorAll('.stat-n').forEach(n => countUp(n, +n.dataset.n));
  },

  agenda(b) {
    const td = today();
    const insts = M.dayInstances(td);
    const now = new Date();
    const timedTasks = store.state.tasks.filter(t => !M.isDone(t) && t.due === td && t.dueTime);
    const items = [
      ...insts.filter(i => !i.allDay).map(i => ({ s: i.start, e: i.end, title: i.ev.title, sub: i.ev.location, color: M.eventColor(i), key: i.key, block: !!i.ev.taskId })),
      ...timedTasks.map(t => ({ s: combine(td, t.dueTime), e: null, busyTo: new Date(combine(td, t.dueTime).getTime() + (t.estimate || 30) * 6e4), title: t.title, color: M.PRIO[t.priority].color, task: t.id })),
    ].sort((a, c) => a.s - c.s);
    const allDay = insts.filter(i => i.allDay);
    let html = '', placedNow = false, cursor = combine(td, String(store.state.settings.dayStart).padStart(2, '0') + ':00');
    for (const it of items) {
      if (!placedNow && it.s > now) { html += `<div class="ag-now"><i></i><span>Now · ${fmtTime(now)}</span></div>`; placedNow = true; }
      const gap = (it.s - Math.max(cursor, now)) / 60000;
      if (gap >= 45 && it.s > now) html += `<div class="ag-free">${icon('coffee', 13)}${fmtDur(gap * 60)} free</div>`;
      const past = (it.e || it.s) < now;
      html += `<div class="ag-it ${past ? 'past' : ''} ${it.task ? 'is-task' : ''} ${it.block ? 'is-block' : ''}" ${it.task ? `data-open="${it.task}"` : `data-go="#/calendar"`} style="--c:${it.color}">
        <span class="ag-tm">${fmtTime(it.s)}${it.e ? `<small>${fmtTime(it.e)}</small>` : ''}</span><i></i>
        <div><b>${it.task ? icon('check-circle', 12) : it.block ? icon('target', 12) : ''}${esc(it.title)}</b>${it.sub ? `<span>${esc(it.sub)}</span>` : ''}</div></div>`;
      const busyTo = it.e || it.busyTo;
      if (busyTo > cursor) cursor = busyTo;
    }
    if (!placedNow && items.length) html += `<div class="ag-now"><i></i><span>Now · ${fmtTime(now)}</span></div>`;
    b.innerHTML = `${allDay.length ? `<div class="ag-allday">${allDay.map(i => `<span style="--c:${M.eventColor(i)}">${esc(i.ev.title)}</span>`).join('')}</div>` : ''}
      <div class="ag-list">${html || `<div class="empty-mini">${icon('coffee', 18)}<br>No events today. A good day for deep work.</div>`}</div>`;
  },

  gantt(b, el, first) {
    const from = addDays(startOfDay(new Date()), -2);
    const days = 16;
    const tasks = store.state.tasks.filter(t => !M.isDone(t) && (t.start || t.due)).sort((a, c) => M.smartScore(c) - M.smartScore(a)).slice(0, 9);
    const width = el.querySelector('.w-b')?.clientWidth || el.clientWidth || 700; // `b` may be an off-screen copy
    const nameW = Math.min(210, Math.max(150, width * 0.26));
    const dayW = Math.max(22, Math.floor((width - nameW - 4) / days));
    renderGantt(b, { tasks, from, days, dayW, nameW, rowH: 32, compact: true, groupBy: 'none', animate: first, onOpen: id => openTask(id), onChange: (id, p) => M.updateTask(id, p) });
  },

  matrix(b) {
    const open = store.state.tasks.filter(t => !M.isDone(t));
    const Q = [[1, 'Do first', '#ff5d6c'], [2, 'Schedule', '#9b87ff'], [3, 'Delegate', '#ffb547'], [4, 'Eliminate', '#94a3b8']];
    b.innerHTML = `<div class="mx">${Q.map(([q, name, c]) => {
      const items = open.filter(t => M.quadrant(t) === q).sort((a, d) => M.smartScore(d) - M.smartScore(a));
      return `<div class="mx-q" style="--c:${c}"><div class="mx-h"><b>${name}</b><span>${items.length}</span></div>
        ${items.slice(0, 3).map(t => `<button class="mx-t" data-open="${t.id}">${esc(t.title)}</button>`).join('')}${items.length > 3 ? `<span class="muted small">+${items.length - 3} more</span>` : ''}</div>`;
    }).join('')}</div>
    <button class="btn-link mx-link" data-go="#/tasks/all" data-mode="matrix">Open full matrix ${icon('arrow', 13)}</button>`;
  },

  chart(b, el, first) {
    const days = M.lastDays(14);
    const comp = days.map(M.completedOn);
    const foc = days.map(M.focusMinutesOn);
    const maxC = Math.max(4, ...comp), maxF = Math.max(60, ...foc);
    const Wd = 560, H = 170, pad = 26, bw = (Wd - pad * 2) / days.length;
    const linePts = foc.map((v, i) => `${pad + i * bw + bw / 2},${H - pad - (v / maxF) * (H - pad * 2)}`);
    const bars = comp.map((v, i) => {
      const hgt = (v / maxC) * (H - pad * 2);
      const d = pdate(days[i]);
      return `<g class="bar-g" style="--i:${i}"><rect class="bar ${days[i] === today() ? 'today' : ''}" x="${pad + i * bw + bw * 0.2}" y="${H - pad - hgt}" width="${bw * 0.6}" height="${Math.max(hgt, 1.5)}" rx="4"><title>${fmt(d, { weekday: 'short', day: 'numeric', month: 'short' })}: ${v} completed · ${foc[i]} min focus</title></rect>
        <text x="${pad + i * bw + bw / 2}" y="${H - 8}" class="ax">${i % 2 === 1 || days.length < 10 ? fmt(d, { weekday: 'narrow' }) : ''}</text></g>`;
    }).join('');
    b.innerHTML = `<div class="legend"><span class="lg-bar"></span>Tasks completed <span class="lg-line"></span>Focus minutes</div>
      <svg class="chart ${first && motionOK() ? 'animate' : ''}" viewBox="0 0 ${Wd} ${H}" preserveAspectRatio="none">
        ${[0.25, 0.5, 0.75, 1].map(f => `<line class="grid" x1="${pad}" x2="${Wd - pad}" y1="${H - pad - f * (H - pad * 2)}" y2="${H - pad - f * (H - pad * 2)}"/>`).join('')}
        ${bars}
        <polyline class="fline" points="${linePts.join(' ')}" pathLength="100"/>
        ${linePts.map((p, i) => `<circle class="fdot" cx="${p.split(',')[0]}" cy="${p.split(',')[1]}" r="3" style="--i:${i}"><title>${foc[i]} min focus</title></circle>`).join('')}
      </svg>
      <div class="chart-foot"><span><b>${comp.reduce((a, c) => a + c, 0)}</b> tasks</span><span><b>${fmtDur(foc.reduce((a, c) => a + c, 0) * 60)}</b> focused</span><span>best day <b>${fmt(pdate(days[comp.indexOf(Math.max(...comp))]), { weekday: 'long' })}</b></span></div>`;
  },

  deadlines(b) {
    const up = store.state.tasks.filter(t => !M.isDone(t) && t.due && M.daysUntilDue(t) <= 14).sort((a, c) => (a.due + (a.dueTime || '99')).localeCompare(c.due + (c.dueTime || '99'))).slice(0, 7);
    b.innerHTML = up.length ? `<div class="dl">${up.map(t => {
      const n = M.daysUntilDue(t), od = M.isOverdue(t);
      return `<button class="dl-row ${od ? 'over' : n === 0 ? 'today' : ''}" data-open="${t.id}" style="--c:${M.PRIO[t.priority].color}">
        <span class="dl-when"><b>${od ? Math.abs(n) || '!' : n}</b><small>${od ? (Math.abs(n) ? 'days late' : 'late') : n === 0 ? 'today' : n === 1 ? 'day' : 'days'}</small></span>
        <span class="dl-t"><b>${esc(t.title)}</b><span>${relDay(t.due)}${t.dueTime ? ' · ' + fmtTime(combine(t.due, t.dueTime)) : ''} · ${esc(M.list(t.listId)?.name || '')}</span>
        <i class="dl-p"><i style="width:${M.progress(t)}%"></i></i></span></button>`;
    }).join('')}</div>` : `<div class="empty-mini">${icon('check-circle', 18)}<br>No deadlines in the next two weeks.</div>`;
  },

  habits(b) {
    const hs = store.state.habits;
    const td = today();
    b.innerHTML = hs.length ? `<div class="hb-mini">${hs.map(hb => {
      const st = M.habitStreak(hb);
      return `<button class="hbm ${hb.log[td] ? 'on' : ''}" data-habit="${hb.id}" style="--c:${hb.color}"><span class="hbm-ic">${hb.icon}</span><span class="hbm-n">${esc(hb.name)}</span><span class="hbm-s">${icon('flame', 12)}${st.n}</span><span class="hbm-c">${icon('check', 13)}</span></button>`;
    }).join('')}</div>` : `<div class="empty-mini">No habits yet. <button class="btn-link" data-go="#/habits">Add one</button></div>`;
  },

  insights(b) {
    const out = [];
    const f = M.estimateFactor();
    if (f.samples >= 3) out.push(['brain', f.factor > 1.15 ? `Tasks take you <b>${f.factor}×</b> your estimates (from ${f.samples} tracked tasks). Plan my day pads for this automatically.` : f.factor < 0.85 ? `You finish faster than you estimate (<b>${f.factor}×</b>). You can plan a little more.` : `Your estimates are spot on (<b>${f.factor}×</b>). Nice calibration.`, '#9b87ff']);
    else out.push(['clock', 'Add estimates and track time on tasks — Flowdeck will learn how long your work really takes.', '#9b87ff']);
    const over = store.state.tasks.filter(M.isOverdue).length;
    if (over) out.push(['alert', `<b>${over}</b> overdue task${over > 1 ? 's' : ''}. Reschedule or drop them in <button class="btn-link" data-act="plan">Plan my day</button>.`, '#ff5d6c']);
    const plan = M.todayPlan();
    const need = plan.planned * f.factor;
    if (plan.open.length && need > plan.free) out.push(['hourglass', `Today has <b>${fmtDur(need * 60)}</b> of work but only <b>${fmtDur(plan.free * 60)}</b> free. Consider moving ${plural(Math.max(1, Math.ceil((need - plan.free) / 45)), 'task')}.`, '#ffb547']);
    const bh = M.bestFocusHour();
    if (bh != null) { const d = new Date(); d.setHours(bh, 0); out.push(['zap', `You focus most around <b>${fmt(d, { hour: 'numeric' })}</b>. Protect that time for your hardest task.`, '#ff6b9a']); }
    const frog = store.state.tasks.filter(t => !M.isDone(t) && M.inMyDay(t)).sort((a, c) => (c.priority * 60 + (c.estimate || 0)) - (a.priority * 60 + (a.estimate || 0)))[0];
    if (frog && new Date().getHours() < 13) out.push(['target', `Eat the frog: start with <button class="btn-link" data-open="${frog.id}">${esc(frog.title)}</button> while your energy is high.`, '#2ed3a0']);
    const thisW = M.lastDays(7).reduce((a, d) => a + M.completedOn(d), 0);
    const lastW = M.lastDays(14).slice(0, 7).reduce((a, d) => a + M.completedOn(d), 0);
    if (lastW) out.push(['trend', thisW >= lastW ? `You completed <b>${thisW}</b> tasks this week, up from ${lastW}. Momentum!` : `<b>${thisW}</b> tasks this week vs ${lastW} last week. Smaller tasks can restart momentum.`, '#4cc3ff']);
    b.innerHTML = `<div class="ins">${out.slice(0, 4).map(([ic, txt, c], i) => `<div class="ins-row" style="--c:${c};--i:${i}"><span>${icon(ic, 15)}</span><p>${txt}</p></div>`).join('')}</div>`;
  },

  scratch(b) {
    if (!b.querySelector('textarea')) b.innerHTML = `<textarea class="scratch-ta" placeholder="Brain dump: anything on your mind. Saves automatically.">${esc(store.state.scratch || '')}</textarea>
      <div class="scratch-foot"><button class="btn-link" data-act="scratch-tasks">${icon('list-checks', 13)}Turn each line into a task</button></div>`;
  },
};

/* ------------------------------------------------------------ handlers */
function onClick(e) {
  const t = e.target;
  if (t.closest('.task')) return; // handled by bindTasks
  const hide = t.closest('[data-hide]');
  if (hide) { store.update(s => { s.dashboard.hidden.push(hide.dataset.hide); }); return; }
  const show = t.closest('[data-show]');
  if (show) { store.update(s => { s.dashboard.hidden = s.dashboard.hidden.filter(k => k !== show.dataset.show); }); return; }
  const habit = t.closest('[data-habit]');
  if (habit) { const was = habit.classList.contains('on'); M.toggleHabit(habit.dataset.habit); if (!was) toast('Habit checked 🔥', { type: 'success', timeout: 1800 }); return; }
  const open = t.closest('[data-open]');
  if (open) { openTask(open.dataset.open); return; }
  const go = t.closest('[data-go]');
  if (go) { if (go.dataset.mode) M.setListPrefs('all', { mode: go.dataset.mode }); location.hash = go.dataset.go; return; }
  const b = t.closest('[data-act]');
  if (!b) return;
  switch (b.dataset.act) {
    case 'customize': editing = !editing; view.update(); break;
    case 'plan': openPlanner(); break;
    case 'focus': location.hash = '#/focus'; break;
    case 'add': openQuickAdd({ myDay: today() }); break;
    case 'scratch-tasks': {
      const lines = (store.state.scratch || '').split('\n').map(x => x.replace(/^[-*•]\s*/, '').trim()).filter(Boolean);
      if (!lines.length) { toast('The scratchpad is empty.'); return; }
      for (const l of lines) M.newTask({ title: l });
      store.update(s => { s.scratch = ''; });
      root.querySelector('.scratch-ta').value = '';
      toast(`Created ${lines.length} task${lines.length > 1 ? 's' : ''} in Tasks`, { type: 'success', action: { label: 'View', fn: () => { location.hash = '#/tasks/inbox'; } } });
      break;
    }
  }
}
function bindDrag() {
  const dash = $('.dash', root);
  let dragEl = null;
  dash.addEventListener('dragstart', e => {
    const w = e.target.closest?.('.widget');
    if (!editing || !w) return;
    dragEl = w;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/x-widget', w.dataset.w);
    requestAnimationFrame(() => w.classList.add('dragging'));
  });
  dash.addEventListener('dragover', e => {
    if (!dragEl) return;
    e.preventDefault();
    const over = e.target.closest('.widget');
    if (!over || over === dragEl) return;
    const r = over.getBoundingClientRect();
    const after = e.clientX > r.left + r.width / 2 || e.clientY > r.bottom - r.height / 4;
    const ref = after ? over.nextSibling : over;
    if (ref === dragEl) return;
    const all = $$('.widget', dash);
    const first = new Map(all.map(x => [x, x.getBoundingClientRect()]));
    dash.insertBefore(dragEl, ref);
    if (motionOK()) for (const x of all) { const a = first.get(x), n = x.getBoundingClientRect(); if (x !== dragEl && (a.left !== n.left || a.top !== n.top)) x.animate([{ transform: `translate(${a.left - n.left}px,${a.top - n.top}px)` }, { transform: 'none' }], { duration: 300, easing: 'cubic-bezier(.22,1,.36,1)' }); }
  });
  dash.addEventListener('drop', e => { if (dragEl) e.preventDefault(); });
  dash.addEventListener('dragend', () => {
    if (!dragEl) return;
    dragEl.classList.remove('dragging');
    dragEl = null;
    const order = $$('.widget', dash).map(w => w.dataset.w);
    store.update(s => { s.dashboard.order = [...order, ...s.dashboard.order.filter(k => !order.includes(k))]; });
  });
  new MutationObserver(() => $$('.widget', dash).forEach(w => { w.draggable = editing; })).observe(dash, { attributes: true, attributeFilter: ['class'] });
}

export function resetDashboard() { store.update(s => { s.dashboard = { order: DASH_WIDGETS.slice(), hidden: [] }; }); }
