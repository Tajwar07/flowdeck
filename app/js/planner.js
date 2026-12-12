// "Plan my day": review → choose (with capacity check) → auto time-block.
import { store } from './store.js';
import * as M from './model.js';
import { esc, today, addDaysStr, relDay, relDayLower, fmtDur, fmtTime, fmt } from './util.js';
import { icon } from './icons.js';
import { modal, toast, confetti } from './ui.js';

export function openPlanner() {
  const td = today();
  let step = 0;
  const picked = new Set(M.tasksFor('myday').filter(t => !M.isDone(t)).map(t => t.id));
  let schedule = null;

  const m = modal({ title: null, className: 'planner', body: '<div class="pl"></div>' });
  const root = m.el.querySelector('.pl');

  const steps = ['Review', 'Choose', 'Time-block'];
  const header = () => `<div class="pl-head">
      <div><div class="eyebrow">${fmt(new Date(), { weekday: 'long', day: 'numeric', month: 'long' })}</div><h2>${['Clear the decks', 'Pick what matters today', 'Give your tasks a time'][step]}</h2></div>
      <button class="icon-btn" data-close>${icon('x')}</button></div>
    <div class="pl-steps">${steps.map((s, i) => `<div class="pl-step ${i === step ? 'on' : ''} ${i < step ? 'done' : ''}"><i>${i < step ? icon('check', 12) : i + 1}</i>${s}</div>`).join('<span class="pl-line"></span>')}</div>`;

  const reviewList = () => S_overdue().map(t => `<div class="pl-row" data-id="${t.id}">
      <span class="pdot" style="--c:${M.PRIO[t.priority].color}"></span>
      <div class="pl-t"><b>${esc(t.title)}</b><span>${t.due ? 'Was due ' + relDayLower(t.due) : 'From an earlier My Day'}</span></div>
      <div class="pl-acts">
        <button class="chip" data-act="today">Today</button><button class="chip" data-act="tomorrow">Tomorrow</button>
        <button class="chip" data-act="nodate">No date</button><button class="chip ok" data-act="done">${icon('check', 12)} Done</button>
      </div></div>`).join('');

  const S_overdue = () => store.state.tasks.filter(t => !M.isDone(t) && (M.isOverdue(t) || (t.myDay && t.myDay < td)));

  const capacity = () => {
    const f = M.estimateFactor();
    const chosen = [...picked].map(M.task).filter(Boolean);
    const need = Math.round(chosen.reduce((a, t) => a + M.remainingMinutes(t), 0) * f.factor);
    const free = M.freeMinutes(td);
    const ratio = free ? need / free : need ? 2 : 0;
    const cls = ratio > 1 ? 'bad' : ratio > 0.8 ? 'warn' : 'ok';
    return `<div class="cap ${cls}">
      <div class="cap-top"><b>${fmtDur(need * 60)}</b> planned <span class="muted">of</span> <b>${fmtDur(free * 60)}</b> free today</div>
      <div class="cap-bar"><i style="width:${Math.min(100, ratio * 100)}%"></i></div>
      <div class="cap-note">${f.samples >= 3 ? `${icon('brain', 13)}Your tasks usually take <b>${f.factor}×</b> your estimate (from ${f.samples} tracked tasks), so estimates are padded.` : `${icon('info', 13)}Track time on a few tasks and Flowdeck will learn how accurate your estimates are.`}
      ${ratio > 1 ? '<br><b>That is more than your free time.</b> Drop or defer something — an honest plan beats an impossible one.' : ''}</div></div>`;
  };

  const chooseList = () => {
    const mine = M.tasksFor('myday').filter(t => !M.isDone(t));
    const sug = M.suggestions().filter(t => !mine.includes(t));
    const row = t => `<label class="pl-pick ${picked.has(t.id) ? 'on' : ''}" data-id="${t.id}">
        <input type="checkbox" class="cb" ${picked.has(t.id) ? 'checked' : ''}>
        <span class="pdot" style="--c:${M.PRIO[t.priority].color}"></span>
        <span class="pl-t"><b>${esc(t.title)}</b><span>${[M.list(t.listId)?.name, t.due && 'due ' + relDayLower(t.due), t.estimate && fmtDur(t.estimate * 60)].filter(Boolean).join(' · ')}</span></span>
        ${M.quadrant(t) === 1 ? '<span class="badge red">Do first</span>' : M.quadrant(t) === 2 ? '<span class="badge violet">Important</span>' : ''}
      </label>`;
    return `${mine.length ? `<div class="pl-sec">Already in My Day</div>${mine.map(row).join('')}` : ''}
      ${sug.length ? `<div class="pl-sec">Suggestions <span class="muted">— due soon, important or in progress</span></div>${sug.map(row).join('')}` : ''}
      ${!mine.length && !sug.length ? '<div class="empty-mini">Nothing suggested. Add tasks with the quick-add bar, then come back.</div>' : ''}`;
  };

  const blockList = () => {
    const chosen = [...picked].map(M.task).filter(t => t && !M.isDone(t));
    const already = new Set(M.dayInstances(td).filter(i => i.ev.taskId).map(i => i.ev.taskId));
    schedule = M.autoSchedule(chosen.filter(t => !already.has(t.id)), td);
    return `<p class="muted">Flowdeck placed your tasks into today’s free time, most important first, with 5-minute buffers. ${already.size ? `${already.size === 1 ? '1 task already has' : already.size + ' tasks already have'} a block.` : ''}</p>
      <div class="pl-sched">${schedule.plan.map((p, i) => `<div class="pl-block" style="--c:${M.listColor(p.task)};--i:${i}"><span class="pl-time">${fmtTime(p.start)}<small>${fmtTime(p.end)}</small></span><b>${esc(p.task.title)}</b><span class="muted">${fmtDur((p.end - p.start) / 1000)}</span></div>`).join('') || '<div class="empty-mini">Nothing to schedule — either every task already has a block or there is no free time left today.</div>'}</div>
      ${schedule.unplaced.length ? `<div class="pl-warn">${icon('alert', 14)}No room today for: ${schedule.unplaced.map(t => esc(t.title)).join(', ')}</div>` : ''}`;
  };

  const render = () => {
    let body = '', foot = '';
    if (step === 0) {
      const n = S_overdue().length;
      body = n ? `<p class="muted">${n} task${n > 1 ? 's' : ''} slipped. Decide on each one — rescheduling deliberately keeps your lists honest.</p><div class="pl-list">${reviewList()}</div>` : `<div class="pl-clear">${icon('check-circle', 34)}<h3>Nothing overdue</h3><p class="muted">You’re all caught up. On to today.</p></div>`;
      foot = `<span class="grow"></span><button class="btn btn-primary" data-next>Next ${icon('arrow', 15)}</button>`;
    } else if (step === 1) {
      body = `<p class="muted">Pick a short list. Your top 3 matter most — the rest is a bonus.</p>${capacity()}<div class="pl-list">${chooseList()}</div>`;
      foot = `<button class="btn btn-ghost" data-back>Back</button><span class="grow"></span><button class="btn btn-ghost" data-finish>Skip time-blocking</button><button class="btn btn-primary" data-next>Next ${icon('arrow', 15)}</button>`;
    } else {
      body = blockList();
      foot = `<button class="btn btn-ghost" data-back>Back</button><span class="grow"></span><button class="btn btn-ghost" data-finish>Finish without blocks</button><button class="btn btn-primary" data-commit ${schedule?.plan.length ? '' : 'disabled'}>${icon('calendar-plus', 15)}Add ${schedule?.plan.length || ''} blocks to calendar</button>`;
    }
    root.innerHTML = `${header()}<div class="pl-body">${body}</div><div class="pl-foot">${foot}</div>`;
  };

  const applyMyDay = () => {
    store.update(s => {
      for (const t of s.tasks) {
        if (picked.has(t.id)) t.myDay = td;
        else if (t.myDay === td && !M.isDone(t)) t.myDay = null;
      }
    });
  };

  root.addEventListener('click', e => {
    const b = e.target.closest('button');
    const row = e.target.closest('[data-id]');
    if (step === 0 && b?.dataset.act && row) {
      const id = row.dataset.id, act = b.dataset.act;
      if (act === 'today') { M.updateTask(id, { due: td, myDay: td }); picked.add(id); }
      if (act === 'tomorrow') M.updateTask(id, { due: addDaysStr(td, 1), myDay: null });
      if (act === 'nodate') M.updateTask(id, { due: null, dueTime: null, myDay: null });
      if (act === 'done') M.toggleDone(id);
      row.classList.add('leave');
      setTimeout(render, 260);
      return;
    }
    if (!b) return;
    if (b.hasAttribute('data-next')) { if (step === 1) applyMyDay(); step++; render(); }
    if (b.hasAttribute('data-back')) { step--; render(); }
    if (b.hasAttribute('data-finish')) { applyMyDay(); finish(); }
    if (b.hasAttribute('data-commit')) {
      for (const p of schedule.plan) {
        M.saveEvent({ calendarId: 'blocks', title: p.task.title, start: p.start.toISOString(), end: p.end.toISOString(), taskId: p.task.id, reminder: 0, color: M.listColor(p.task).startsWith('#') ? M.listColor(p.task) : undefined });
      }
      toast(`Added ${schedule.plan.length} time blocks to your calendar`, { type: 'success', icon: 'calendar-plus', action: { label: 'View', fn: () => { location.hash = '#/calendar'; } } });
      finish();
    }
  });
  root.addEventListener('change', e => {
    const lab = e.target.closest('.pl-pick');
    if (!lab) return;
    const id = lab.dataset.id;
    if (e.target.checked) picked.add(id); else picked.delete(id);
    lab.classList.toggle('on', e.target.checked);
    const cap = root.querySelector('.cap');
    if (cap) cap.outerHTML = capacity();
  });

  function finish() {
    m.close();
    if (store.state.settings.confetti) confetti(innerWidth / 2, innerHeight / 3, { count: 120 });
    toast('Your day is planned. One thing at a time. ✨', { type: 'success', icon: 'sparkles' });
    location.hash = '#/tasks/myday';
  }
  render();
}
