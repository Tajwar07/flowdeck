// Diary page: what you actually did each day, planned or not. Entries you write,
// plus the tasks you completed and your focus time, day by day.
import { store } from '../store.js';
import * as M from '../model.js';
import { $, esc, fmt, pdate, dstr, addDays, today, relDay, fmtTimeStr, fmtDur, patchList, plural, debounce, paint } from '../util.js';
import { icon } from '../icons.js';
import { openDiaryEditor, parseDiaryText, MOODS, onDay } from '../diaryeditor.js';
import { openTask } from '../panel.js';
import { toast } from '../ui.js';
import { gotoDate } from './calendar.js';

let root = null, days = 21, query = '';

export default {
  mount(host) {
    root = host;
    root.innerHTML = `
      <header class="view-head" style="--c:#f7b955">
        <div class="vh-title"><span class="vh-icon">${icon('book', 22)}</span><div><h1>Diary</h1><p class="vh-sub">What you actually did, planned or not. Entries show on your calendar too.</p></div></div>
        <div class="vh-actions">
          <label class="search-in">${icon('search', 15)}<input placeholder="Search diary" value="${esc(query)}"></label>
          <button class="btn btn-primary" data-act="new">${icon('plus', 16)}New entry</button>
        </div>
      </header>
      <div class="qa dy-qa">
        <div class="qa-box">
          <span class="qa-plus">${icon('book', 18)}</span>
          <input class="qa-input" placeholder="${innerWidth < 600 ? 'What did you just do?' : 'What did you just do? Try “Gym 6-7pm” or “Helped Sam move yesterday”'}" aria-label="Add a diary entry" autocomplete="off">
          <button class="btn btn-primary btn-sm qa-go" type="button">Add</button>
        </div>
        <div class="qa-chips dy-preview"></div>
      </div>
      <div class="dy-days"></div>
      <div class="dy-more"></div>`;
    const input = $('.dy-qa .qa-input', root);
    const preview = () => {
      const v = input.value.trim();
      const p = v ? parseDiaryText(v) : null;
      $('.dy-qa', root).classList.toggle('has-chips', !!p);
      $('.dy-preview', root).innerHTML = p ? `<span class="pchip">${icon('calendar', 12)}${esc(relDay(p.date))}</span><span class="pchip">${icon('clock', 12)}${p.time ? esc(fmtTimeStr(p.time) + (p.end ? '–' + fmtTimeStr(p.end) : '')) : 'All day'}</span>${p.tags.map(g => `<span class="pchip">#${esc(g)}</span>`).join('')}` : '';
    };
    const add = () => {
      const v = input.value.trim();
      if (!v) return input.focus();
      const p = parseDiaryText(v);
      M.saveDiary({ date: p.date, time: p.time, end: p.end, title: p.title || v, tags: p.tags });
      input.value = '';
      preview();
      toast(`Added to your diary${p.date !== today() ? ' ' + onDay(p.date) : ''}`, { type: 'success', icon: 'book' });
    };
    input.addEventListener('input', preview);
    input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
    $('.dy-qa .qa-go', root).addEventListener('click', add);
    $('.search-in input', root).addEventListener('input', debounce(e => { query = e.target.value.trim().toLowerCase(); this.update(); }, 120));
    root.addEventListener('click', e => {
      const t = e.target;
      if (t.closest('[data-act="new"]')) return openDiaryEditor();
      if (t.closest('[data-act="more"]')) { days += 30; this.update(); return; }
      const add = t.closest('[data-add]');
      if (add) return openDiaryEditor({ date: add.dataset.add });
      const cal = t.closest('[data-cal]');
      if (cal) return gotoDate(pdate(cal.dataset.cal));
      const en = t.closest('[data-entry]');
      if (en) return openDiaryEditor({ id: en.dataset.entry });
      const tk = t.closest('[data-task]');
      if (tk) return openTask(tk.dataset.task);
    });
    this.update();
  },
  update(meta = {}) {
    if (!root?.isConnected || meta.source === 'panel-text') return;
    const s = store.state;
    const entries = s.diary || [];
    const match = e => !query || `${e.title} ${e.notes} ${(e.tags || []).join(' ')}`.toLowerCase().includes(query);
    let list;
    if (query) {
      // Searching: every day that has a matching entry.
      list = [...new Set(entries.filter(match).map(e => e.date))].sort().reverse();
    } else {
      // The last `days` days (more with "Show earlier days"), plus any future-dated entries.
      const from = dstr(addDays(new Date(), -days + 1));
      const set = new Set();
      for (let d = new Date(), i = 0; i < days; d = addDays(d, -1), i++) set.add(dstr(d));
      for (const e of entries) if (e.date >= from || e.date > today()) set.add(e.date);
      list = [...set].sort().reverse();
    }
    const items = list.map(ds => {
      const es = M.diaryOn(ds).filter(match);
      const done = query ? [] : s.tasks.filter(t => t.completedAt && dstr(new Date(t.completedAt)) === ds);
      const focus = query ? 0 : M.focusMinutesOn(ds);
      return { ds, es, done, focus };
    }).filter(x => x.es.length || x.done.length || x.focus || x.ds === today());
    patchList($('.dy-days', root), items, {
      key: x => x.ds,
      render: x => dayHTML(x),
    });
    const more = $('.dy-more', root);
    paint(more, query ? (items.length ? '' : `<div class="empty"><div class="empty-art">${icon('search', 30)}</div><h3>No matching entries</h3><p>Try another word.</p></div>`)
      : `<button class="btn btn-ghost" data-act="more">${icon('chev-d', 15)}Show earlier days</button>`, { animate: true });
  },
};

function dayHTML({ ds, es, done, focus }) {
  const d = pdate(ds), isToday = ds === today();
  const stats = [es.length && plural(es.length, 'entry', 'entries'), done.length && `${done.length} done`, focus && `${fmtDur(focus * 60)} focus`].filter(Boolean).join(' · ');
  return `<section class="dy-day card ${isToday ? 'today' : ''}">
    <header class="dy-h">
      <div class="dy-date"><b>${d.getDate()}</b><span>${fmt(d, { weekday: 'long' })}<small>${fmt(d, { month: 'long', year: 'numeric' })}</small></span></div>
      <span class="dy-rel">${isToday ? 'Today' : esc(relDay(ds))}</span>
      <span class="dy-stats muted small">${stats}</span>
      <div class="dy-acts"><button class="icon-btn xs" data-cal="${ds}" data-tip="Open in calendar">${icon('calendar', 15)}</button><button class="icon-btn xs" data-add="${ds}" data-tip="Add an entry for this day">${icon('plus', 15)}</button></div>
    </header>
    ${es.length ? `<div class="dy-entries">${es.map(e => `<button class="dy-entry" data-entry="${e.id}">
        <span class="dy-time">${e.time ? `${esc(fmtTimeStr(e.time))}${e.end ? `<small>${esc(fmtTimeStr(e.end))}</small>` : ''}` : 'All day'}</span>
        <i class="dy-dot"></i>
        <span class="dy-body"><b>${esc(e.title || 'Diary entry')}${e.mood ? ` <span class="dy-mood" title="${esc(MOODS[e.mood - 1]?.name || '')}">${MOODS[e.mood - 1]?.emoji || ''}</span>` : ''}</b>
          ${e.notes ? `<span class="dy-notes">${esc(e.notes.length > 220 ? e.notes.slice(0, 219) + '…' : e.notes)}</span>` : ''}
          ${(e.tags || []).length ? `<span class="dy-tags">${e.tags.map(g => `<span class="tag">#${esc(g)}</span>`).join('')}</span>` : ''}</span>
      </button>`).join('')}</div>`
      : isToday ? `<button class="dy-empty" data-add="${ds}">${icon('plus', 15)}Nothing written yet today. What have you been up to?</button>` : ''}
    ${done.length ? `<div class="dy-done"><span class="dy-sub">${icon('check-circle', 13)}Completed</span>${done.slice(0, 12).map(t => `<button class="dy-task" data-task="${t.id}" style="--c:${M.listColor(t)}"><i></i>${esc(t.title)}</button>`).join('')}${done.length > 12 ? `<span class="muted small">+${done.length - 12} more</span>` : ''}</div>` : ''}
  </section>`;
}
