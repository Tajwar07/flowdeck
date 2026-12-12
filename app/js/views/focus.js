// Focus page: animated ring timer, Pomodoro / Flowtime, ambient noise, session log.
import { store } from '../store.js';
import * as M from '../model.js';
import * as F from '../focus-engine.js';
import { $, $$, esc, clock, fmtDur, fmtTime, today, dstr, countUp } from '../util.js';
import { icon } from '../icons.js';
import { menu } from '../ui.js';
import { setNoise, setNoiseVolume, noiseType } from '../audio.js';
import { openTask } from '../panel.js';

let root;
const R = 128, C = 2 * Math.PI * R;

export default {
  mount(host) {
    root = host;
    const c = store.state.settings.focus;
    root.innerHTML = `
    <header class="view-head" style="--c:#ff6b9a">
      <div class="vh-title"><span class="vh-icon">${icon('timer', 22)}</span><div><h1>Focus</h1><p class="vh-sub">One task, full attention. Breaks are part of the work.</p></div></div>
      <div class="vh-actions"><div class="seg" data-role="mode">
        <button data-mode="pomodoro" data-tip="Fixed focus / break intervals">Pomodoro</button>
        <button data-mode="flow" data-tip="Count up while in flow, then earn a proportional break">Flowtime</button>
      </div></div>
    </header>
    <div class="focus-layout">
      <section class="card focus-stage">
        <div class="seg phase-tabs" data-role="phase">
          <button data-phase="focus">Focus</button><button data-phase="short">Short break</button><button data-phase="long">Long break</button>
        </div>
        <div class="ring-wrap">
          <div class="ring-glow"></div>
          <svg class="ring" viewBox="0 0 300 300">
            <defs><linearGradient id="ring-g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" class="rg1"/><stop offset="1" class="rg2"/></linearGradient></defs>
            <g class="ticks">${Array.from({ length: 60 }, (_, i) => `<line x1="150" y1="8" x2="150" y2="${i % 5 ? 14 : 19}" transform="rotate(${i * 6} 150 150)"/>`).join('')}</g>
            <circle class="ring-bg" cx="150" cy="150" r="${R}"/>
            <circle class="ring-fg" cx="150" cy="150" r="${R}" stroke-dasharray="${C}" stroke-dashoffset="${C}"/>
            <circle class="ring-dot" cx="150" cy="${150 - R}" r="7"/>
          </svg>
          <div class="ring-center">
            <div class="ring-time">--:--</div>
            <div class="ring-label"></div>
          </div>
        </div>
        <button class="task-pick" data-act="pick">${icon('target', 16)}<span class="tp-txt"></span>${icon('chev-d', 14)}</button>
        <div class="focus-controls">
          <button class="icon-btn lg" data-act="reset" data-tip="Reset">${icon('reset', 20)}</button>
          <button class="play-btn" data-act="toggle" aria-label="Start or pause"><span class="pb-ic"></span></button>
          <button class="icon-btn lg" data-act="skip" data-tip="Finish phase">${icon('skip', 20)}</button>
        </div>
        <div class="cycle-dots"></div>
        <p class="focus-hint"><kbd>Space</kbd> start / pause · <kbd>S</kbd> skip · <kbd>R</kbd> reset</p>
      </section>

      <aside class="focus-side">
        <section class="card stat-card">
          <div class="fs-stats">
            <div><b class="n" data-n="today">0</b><span>min today</span></div>
            <div><b class="n" data-n="sessions">0</b><span>sessions</span></div>
            <div><b class="n" data-n="week">0</b><span>h this week</span></div>
          </div>
          <div class="goal"><div class="goal-top"><span>Daily focus goal</span><span class="goal-txt"></span></div><div class="goal-bar"><i></i></div></div>
        </section>

        <section class="card">
          <h3 class="card-h">${icon('headphones', 16)}Ambient sound</h3>
          <div class="seg seg-full" data-role="noise">
            <button data-noise="">Off</button><button data-noise="white">White</button><button data-noise="pink">Pink</button><button data-noise="brown">Brown</button>
          </div>
          <label class="vol">${icon('volume', 15)}<input type="range" class="range" min="0" max="1" step="0.05" value="${c.noiseVol}" data-role="vol" style="--v:${c.noiseVol * 100}%"></label>
        </section>

        <section class="card">
          <h3 class="card-h">${icon('settings', 16)}Timer settings</h3>
          <div class="fset">
            <label><span>Focus</span><input type="number" min="5" max="180" data-cfg="work" value="${c.work}"><small>min</small></label>
            <label><span>Short break</span><input type="number" min="1" max="60" data-cfg="short" value="${c.short}"><small>min</small></label>
            <label><span>Long break</span><input type="number" min="1" max="90" data-cfg="long" value="${c.long}"><small>min</small></label>
            <label><span>Long break every</span><input type="number" min="2" max="10" data-cfg="longEvery" value="${c.longEvery}"><small>rounds</small></label>
            <label><span>Flowtime break = work ÷</span><input type="number" min="2" max="10" data-cfg="flowRatio" value="${c.flowRatio}"><small></small></label>
            <label><span>Daily goal</span><input type="number" min="15" max="720" step="15" data-cfg="dailyGoal" value="${c.dailyGoal}"><small>min</small></label>
          </div>
          <label class="sw-row"><span>Auto-start breaks</span><input type="checkbox" class="switch" data-cfgb="autoBreak" ${c.autoBreak ? 'checked' : ''}></label>
          <label class="sw-row"><span>Auto-start next focus</span><input type="checkbox" class="switch" data-cfgb="autoFocus" ${c.autoFocus ? 'checked' : ''}></label>
        </section>

        <section class="card">
          <h3 class="card-h">${icon('clock', 16)}Today’s sessions</h3>
          <div class="sess-list"></div>
        </section>
      </aside>
    </div>`;

    root.addEventListener('click', onClick);
    root.addEventListener('change', onChange);
    root.querySelector('[data-role="vol"]').addEventListener('input', e => {
      const v = +e.target.value;
      e.target.style.setProperty('--v', v * 100 + '%');
      setNoiseVolume(v);
      store.state.settings.focus.noiseVol = v;
    });
    this.update({ first: true });
  },

  update(meta = {}) {
    if (!root?.isConnected) return;
    const f = store.state.focus, c = store.state.settings.focus;
    $$('[data-role="mode"] button', root).forEach(b => b.classList.toggle('on', b.dataset.mode === c.mode));
    $$('[data-role="phase"] button', root).forEach(b => {
      b.classList.toggle('on', b.dataset.phase === f.phase);
      b.hidden = c.mode === 'flow' && b.dataset.phase === 'long';
      if (b.dataset.phase === 'short') b.textContent = c.mode === 'flow' ? 'Break' : 'Short break';
    });
    $$('[data-role="noise"] button', root).forEach(b => b.classList.toggle('on', b.dataset.noise === (noiseType() || '')));
    root.querySelector('.ring-wrap').dataset.phase = f.phase;
    root.querySelector('.ring-wrap').classList.toggle('running', f.running);
    root.querySelector('.play-btn').classList.toggle('on', f.running);
    root.querySelector('.pb-ic').innerHTML = icon(f.running ? 'pause' : 'play', 30);
    const t = M.task(f.taskId);
    root.querySelector('.tp-txt').innerHTML = t ? `Working on <b>${esc(t.title)}</b>` : 'Pick a task to focus on (optional)';
    root.querySelector('.task-pick').classList.toggle('has', !!t);
    const longEvery = c.longEvery;
    root.querySelector('.cycle-dots').innerHTML = c.mode === 'pomodoro'
      ? Array.from({ length: longEvery }, (_, i) => `<i class="${i < f.cycle % longEvery ? 'on' : ''} ${i === f.cycle % longEvery && f.phase === 'focus' ? 'cur' : ''}"></i>`).join('') + `<span>Round ${f.cycle % longEvery + 1} of ${longEvery}</span>`
      : `<span>${f.cycle} flow session${f.cycle === 1 ? '' : 's'} today</span>`;

    // stats
    const td = today();
    const mins = M.focusMinutesOn(td);
    const sessions = store.state.sessions.filter(s => s.type !== 'break' && dstr(new Date(s.start)) === td);
    const week = M.lastDays(7).reduce((a, d) => a + M.focusMinutesOn(d), 0);
    const set = (k, v, fmtFn) => { const el = root.querySelector(`[data-n="${k}"]`); if (meta.first) countUp(el, v, { format: fmtFn }); else el.textContent = fmtFn(v); };
    set('today', mins, v => Math.round(v));
    set('sessions', sessions.length, v => Math.round(v));
    set('week', week / 60, v => v.toFixed(1));
    const goal = c.dailyGoal || 120;
    root.querySelector('.goal-txt').textContent = `${mins} / ${goal} min`;
    root.querySelector('.goal-bar i').style.width = Math.min(100, (mins / goal) * 100) + '%';
    root.querySelector('.goal').classList.toggle('met', mins >= goal);
    root.querySelector('.sess-list').innerHTML = sessions.length ? sessions.slice().reverse().map(s => {
      const st = M.task(s.taskId);
      return `<div class="sess"><span class="sess-t">${fmtTime(new Date(s.start))}</span><span class="sess-b"><i style="width:${Math.min(100, s.minutes / 60 * 100)}%"></i></span><span class="sess-m">${fmtDur(s.minutes * 60)}</span>${st ? `<button class="sess-task" data-open="${st.id}">${esc(st.title)}</button>` : ''}</div>`;
    }).join('') : '<p class="muted small">No sessions yet today. Your first one is the hardest — press play.</p>';
    this.tick();
  },

  tick() {
    if (!root?.isConnected) return;
    const f = store.state.focus;
    const secs = F.displaySeconds();
    root.querySelector('.ring-time').textContent = clock(secs);
    const frac = F.fraction();
    const fg = root.querySelector('.ring-fg');
    fg.style.strokeDashoffset = String(C * (1 - frac));
    const a = frac * 2 * Math.PI - Math.PI / 2;
    const dot = root.querySelector('.ring-dot');
    dot.setAttribute('cx', 150 + R * Math.cos(a));
    dot.setAttribute('cy', 150 + R * Math.sin(a));
    const c = store.state.settings.focus;
    const flowCounting = c.mode === 'flow' && f.phase === 'focus';
    root.querySelector('.ring-label').textContent = flowCounting ? (f.running ? 'In flow · stop when you lose focus' : 'Flowtime · counts up') : `${F.PHASES[f.phase]}${f.running ? '' : F.elapsed() > 0 ? ' · paused' : ''}`;
    document.title = f.running ? `${clock(secs)} · ${F.PHASES[f.phase]} — Flowdeck` : 'Focus — Flowdeck';
  },

  unmount() { document.title = 'Flowdeck'; },

  onKey(e) {
    if (e.key === ' ') { e.preventDefault(); F.toggle(); return true; }
    if (e.key === 's' || e.key === 'S') { F.finish(); return true; }
    if (e.key === 'r' || e.key === 'R') { F.reset(); return true; }
    return false;
  },
};

function onClick(e) {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.mode) return F.setMode(b.dataset.mode);
  if (b.dataset.phase) return F.setPhase(b.dataset.phase);
  if (b.dataset.noise !== undefined) {
    setNoise(b.dataset.noise, store.state.settings.focus.noiseVol);
    store.update(s => { s.settings.focus.noise = b.dataset.noise; });
    return;
  }
  if (b.dataset.open) return openTask(b.dataset.open);
  switch (b.dataset.act) {
    case 'toggle': F.toggle(); break;
    case 'reset': F.reset(); break;
    case 'skip': F.finish(); break;
    case 'pick': {
      const open = store.state.tasks.filter(t => !M.isDone(t)).sort((a, c) => M.smartScore(c) - M.smartScore(a)).slice(0, 14);
      menu(b, [
        { header: 'Focus on…' },
        ...open.map(t => ({ label: t.title, swatch: M.PRIO[t.priority].color, active: store.state.focus.taskId === t.id, fn: () => F.setTask(t.id) })),
        '-', { label: 'No specific task', icon: 'x', fn: () => F.setTask(null) },
      ]);
      break;
    }
  }
}

function onChange(e) {
  const k = e.target.dataset.cfg, kb = e.target.dataset.cfgb;
  if (k) store.update(s => { s.settings.focus[k] = Math.max(1, +e.target.value || 1); });
  if (kb) store.update(s => { s.settings.focus[kb] = e.target.checked; });
}
