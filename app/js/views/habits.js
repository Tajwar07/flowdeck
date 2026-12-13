// Habits page: weekly check-ins, streaks and a 15-week heatmap per habit.
import { store } from '../store.js';
import * as M from '../model.js';
import { $, esc, today, dstr, addDays, fmt, patchList, pop, startOfWeek, paint } from '../util.js';
import { icon } from '../icons.js';
import { modal, menu, confirmDialog, toast, confetti, swatchesHTML, bindSwatches } from '../ui.js';

let root;
const HB_EMOJI = ['💧', '📖', '🏃', '🧘', '📵', '🥗', '😴', '✍️', '🎸', '🧹', '💊', '🌞', '🚶', '🧠', '💪', '🙏', '📞', '🪴', '💸', '🎯'];

export default {
  mount(host) {
    root = host;
    root.innerHTML = `
      <header class="view-head" style="--c:#ff9f43">
        <div class="vh-title"><span class="vh-icon">${icon('flame', 22)}</span><div><h1>Habits</h1><p class="vh-sub hb-sum"></p></div></div>
        <div class="vh-actions"><button class="btn btn-primary" data-act="new">${icon('plus', 16)}New habit</button></div>
      </header>
      <div class="hb-today card"></div>
      <div class="hb-grid"></div>`;
    root.addEventListener('click', onClick);
    this.update();
  },
  update() {
    if (!root?.isConnected) return;
    const hs = store.state.habits;
    const td = today();
    const done = hs.filter(M.habitDoneToday).length;
    $('.hb-sum', root).textContent = hs.length ? `${done} of ${hs.length} done today` : 'Small actions, repeated. Start with one.';
    const pct = hs.length ? Math.round((done / hs.length) * 100) : 0;
    paint($('.hb-today', root), hs.length ? `
      <div class="hbt-ring" style="--p:${pct}"><svg viewBox="0 0 44 44"><circle cx="22" cy="22" r="19"/><circle class="fg" cx="22" cy="22" r="19" pathLength="100" style="stroke-dasharray:${pct} 100"/></svg><b>${pct}%</b></div>
      <div class="hbt-chips">${hs.map(hb => `<button class="hchip ${hb.log[td] ? 'on' : ''}" data-act="toggle" data-id="${hb.id}" data-d="${td}" style="--c:${hb.color}"><span>${hb.icon}</span>${esc(hb.name)}${hb.log[td] ? icon('check', 14) : ''}</button>`).join('')}</div>` : `<div class="empty-inline">${icon('sparkles', 18)} Habits you add appear here as one-tap check-ins for today.</div>`, { animate: !$('.hb-today', root)._html });

    const days = Array.from({ length: 7 }, (_, i) => addDays(startOfWeek(new Date(), store.state.settings.weekStart), i));
    patchList($('.hb-grid', root), hs, {
      key: hb => hb.id,
      render: hb => {
        const st = M.habitStreak(hb);
        const rate = M.habitRate(hb);
        const heatStart = addDays(startOfWeek(new Date(), 1), -14 * 7);
        let heat = '';
        for (let w = 0; w < 15; w++) {
          heat += '<div class="hcol">';
          for (let d = 0; d < 7; d++) {
            const day = addDays(heatStart, w * 7 + d);
            const ds = dstr(day);
            heat += `<i class="${hb.log[ds] ? 'on' : ''} ${ds > today() ? 'fut' : ''}" title="${fmt(day, { weekday: 'short', day: 'numeric', month: 'short' })}"></i>`;
          }
          heat += '</div>';
        }
        return `<article class="habit card" style="--c:${hb.color}">
          <div class="hb-top">
            <span class="hb-ic">${hb.icon}</span>
            <div class="hb-name"><b>${esc(hb.name)}</b><span>${(hb.target || 7) >= 7 ? 'Every day' : `${hb.target}× per week`} · ${rate}% last 30 days</span></div>
            <div class="hb-streak ${st.n ? 'hot' : ''}" title="Current streak">${icon('flame', 16)}<b>${st.n}</b><small>${st.unit}${st.n === 1 ? '' : 's'}</small></div>
            <button class="icon-btn xs" data-act="more" data-id="${hb.id}">${icon('more', 16)}</button>
          </div>
          <div class="hb-week">${days.map(d => {
            const ds = dstr(d), fut = ds > today();
            return `<button class="hday ${hb.log[ds] ? 'on' : ''} ${ds === today() ? 'today' : ''}" ${fut ? 'disabled' : ''} data-act="toggle" data-id="${hb.id}" data-d="${ds}"><small>${fmt(d, { weekday: 'narrow' })}</small><span>${hb.log[ds] ? icon('check', 14) : d.getDate()}</span></button>`;
          }).join('')}</div>
          <div class="heat">${heat}</div>
        </article>`;
      },
    });
    if (!hs.length && !root.querySelector('.hb-empty')) {
      $('.hb-grid', root).insertAdjacentHTML('afterend', `<div class="empty hb-empty"><div class="empty-art">${icon('flame', 34)}</div><h3>No habits yet</h3><p>Pick one tiny habit you can do even on a bad day.</p><button class="btn btn-primary" data-act="new">${icon('plus', 16)}Add a habit</button></div>`);
    } else if (hs.length) root.querySelector('.hb-empty')?.remove();
  },
};

function onClick(e) {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const id = b.dataset.id;
  if (b.dataset.act === 'new') return editHabit();
  if (b.dataset.act === 'toggle') {
    const hb = store.state.habits.find(x => x.id === id);
    const was = !!hb.log[b.dataset.d];
    M.toggleHabit(id, b.dataset.d);
    if (!was) {
      const r = b.getBoundingClientRect();
      if (store.state.settings.confetti) confetti(r.left + r.width / 2, r.top + r.height / 2, { count: 22, spread: 0.5, colors: [hb.color, '#ffffff', '#ffd166'] });
      requestAnimationFrame(() => pop(root.querySelector(`[data-act="toggle"][data-id="${id}"][data-d="${b.dataset.d}"]`)));
      const hs = store.state.habits;
      if (b.dataset.d === today() && hs.every(M.habitDoneToday) && hs.length > 1) {
        toast('Every habit done today. Streaks intact! 🔥', { type: 'success', icon: 'flame' });
        if (store.state.settings.confetti) confetti(innerWidth / 2, innerHeight / 3, { count: 140 });
      }
    }
    return;
  }
  if (b.dataset.act === 'more') {
    const hb = store.state.habits.find(x => x.id === id);
    menu(b, [
      { label: 'Edit habit', icon: 'edit', fn: () => editHabit(hb) },
      { label: 'Delete habit', icon: 'trash', danger: true, fn: async () => {
        if (await confirmDialog(`Delete “${hb.name}” and its history?`, { ok: 'Delete', danger: true })) {
          const snap = store.snapshot();
          store.update(s => { s.habits = s.habits.filter(x => x.id !== id); });
          toast('Habit deleted', { action: { label: 'Undo', fn: () => store.restore(snap) } });
        }
      } },
    ], { align: 'end' });
  }
}

function editHabit(hb = null) {
  let emoji = hb?.icon || HB_EMOJI[0], color = hb?.color || M.COLORS[2];
  const m = modal({
    title: hb ? 'Edit habit' : 'New habit', className: 'modal-sm',
    body: `<label class="lbl">Name</label><input class="input" name="name" autofocus value="${esc(hb?.name || '')}" placeholder="e.g. Read 20 minutes">
      <label class="lbl">How often?</label>
      <select class="input" name="target">${[7, 6, 5, 4, 3, 2, 1].map(n => `<option value="${n}" ${(hb?.target || 7) === n ? 'selected' : ''}>${n === 7 ? 'Every day' : `${n}× per week`}</option>`).join('')}</select>
      <label class="lbl">Icon</label><div class="emoji-grid sm">${HB_EMOJI.map(e => `<button type="button" data-e="${e}" class="${e === emoji ? 'on' : ''}">${e}</button>`).join('')}</div>
      <label class="lbl">Colour</label>${swatchesHTML(M.COLORS, color)}
      <p class="tip">${icon('lightbulb', 14)}Tip: anchor it to something you already do — “After I pour my coffee, I will…”.</p>`,
    footer: `<button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary" data-save>${hb ? 'Save' : 'Add habit'}</button>`,
  });
  m.el.querySelector('.emoji-grid').addEventListener('click', e => {
    const b = e.target.closest('[data-e]');
    if (!b) return;
    emoji = b.dataset.e;
    m.el.querySelectorAll('.emoji-grid button').forEach(x => x.classList.toggle('on', x === b));
  });
  bindSwatches(m.el.querySelector('.swatches'), c => { color = c; });
  const save = () => {
    const name = m.el.querySelector('[name="name"]').value.trim();
    if (!name) { m.el.querySelector('[name="name"]').focus(); return; }
    M.saveHabit({ ...(hb ? { id: hb.id } : {}), name, icon: emoji, color, target: +m.el.querySelector('[name="target"]').value });
    m.close();
  };
  m.el.querySelector('[data-save]').onclick = save;
  m.el.querySelector('[name="name"]').addEventListener('keydown', e => { if (e.key === 'Enter') save(); });
}
