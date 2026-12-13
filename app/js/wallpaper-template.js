// The Wallpaper Engine page: a read-only, always-on view of your day. It is one
// self-contained HTML file: the functions below are turned into text with
// toString(), so they must not use anything from this module's scope.

/** Keep only what the wallpaper shows (smaller file, smaller cache). */
export function trimState(s) {
  const now = Date.now(), from = now - 3 * 864e5, past = now - 21 * 864e5, ahead = now + 120 * 864e5;
  const pick = (o, keys) => { const r = {}; for (const k of keys) if (o[k] !== undefined && o[k] !== null && o[k] !== '') r[k] = o[k]; return r; };
  const evKeys = ['id', 'title', 'start', 'end', 'allDay', 'rrule', 'exdates', 'calendarId', 'color', 'location', 'important'];
  const relevant = ev => {
    if (ev.rrule) return true;
    const st = new Date(ev.allDay ? ev.start + 'T00:00' : ev.start).getTime();
    const en = new Date(ev.allDay ? (ev.end || ev.start) + 'T23:59' : ev.end || ev.start).getTime();
    return en >= past && st <= ahead;
  };
  const st = s.settings || {};
  return {
    settings: pick(st, ['userName', 'weekStart', 'timeFormat', 'accent', 'dayStart', 'dayEnd']),
    lists: (s.lists || []).map(l => pick(l, ['id', 'name', 'color', 'icon'])),
    calendars: (s.calendars || []).map(c => pick(c, ['id', 'name', 'color', 'visible', 'type'])),
    tasks: (s.tasks || []).filter(t => t.status !== 'done' || (t.completedAt && t.completedAt > from))
      .map(t => pick(t, ['id', 'title', 'status', 'priority', 'important', 'due', 'dueTime', 'start', 'createdAt', 'completedAt', 'listId', 'parentId', 'urgency'])),
    events: (s.events || []).filter(relevant).map(e => pick(e, evKeys)),
    feeds: Object.fromEntries(Object.entries(s.feeds || {}).map(([id, f]) => [id, { events: ((f && f.events) || []).filter(relevant).map(e => pick(e, evKeys)) }])),
    diary: (s.diary || []).filter(e => new Date(e.date + 'T00:00').getTime() > from).map(e => pick(e, ['id', 'date', 'time', 'end', 'title'])),
    sessions: (s.sessions || []).filter(x => x.start > from && x.type !== 'break').map(x => pick(x, ['start', 'minutes'])),
  };
}

/* eslint-disable no-undef */
function page() {
  const { dstr, addDays, startOfDay, combine } = __m.util;
  const { expand } = __m.ics;
  const { urgencyAt, urgencyRGB, dueAt } = __m.urgency;
  const KEY = 'flowdeck-wallpaper.';
  const PRIO = ['#6b7390', '#4cc3ff', '#ffb547', '#ff9f43', '#ff5d6c'];
  const DIARY = '#f7b955';
  const opts = { position: 'right', scale: 100, background: 'aurora', animate: true, edgeglow: true, showseconds: false, refresh: 5, dim: 0, accent: null };
  const el = s => document.querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  let state = null, status = { at: 0, ok: null, error: '' }, paused = false, loadTimer = 0, loading = false;

  // The device link: pasted into Wallpaper Engine's "Device link" setting, remembered here.
  const parseLink = text => {
    const s = String(text || '').trim(), i = s.indexOf('#/link?');
    if (i < 0) return null;
    const q = new URLSearchParams(s.slice(i + 7));
    const url = (q.get('u') || '').trim(), key = (q.get('k') || '').trim();
    return /^https:\/\/script\.google\.com\/macros\/s\/[\w-]{20,}\/exec$/.test(url) && key ? { url, key } : null;
  };
  let link = null;
  try { link = JSON.parse(localStorage.getItem(KEY + 'link') || 'null'); } catch (e) { /* none yet */ }
  if (!link && CFG.url) link = { url: CFG.url, key: CFG.key }; // older downloads had the link built in
  let linkProblem = '';

  try {
    const c = JSON.parse(localStorage.getItem(KEY + 'cache') || 'null');
    if (c && link && c.url === link.url && c.data && c.at > (CFG.snapshotAt || 0)) { state = c.data; status.at = c.at; }
  } catch (e) { /* no cache yet */ }
  if (!state && SNAP) { state = SNAP; status.at = CFG.snapshotAt; }

  const hour12 = () => { const f = state && state.settings && state.settings.timeFormat; return f === '12' ? true : f === '24' ? false : undefined; };
  const fmt = (d, o) => new Intl.DateTimeFormat(undefined, 'hour' in o && hour12() !== undefined ? Object.assign({}, o, { hour12: hour12() }) : o).format(d);
  const tm = d => fmt(d, { hour: 'numeric', minute: '2-digit' });
  const until = ms => {
    const m = Math.round(ms / 6e4);
    if (m < 1) return 'now';
    if (m < 60) return 'in ' + m + ' min';
    const h = Math.floor(m / 60), r = m % 60;
    if (h < 24) return 'in ' + h + 'h' + (r ? ' ' + r + 'm' : '');
    return 'in ' + Math.round(h / 24) + ' days';
  };
  const ago = ms => {
    const m = Math.round((Date.now() - ms) / 6e4);
    return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + 'h ago' : Math.round(m / 1440) + ' days ago';
  };
  const hexRgb = hex => { const m = /^#?([0-9a-f]{6})$/i.exec(hex || ''); if (!m) return null; const n = parseInt(m[1], 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };

  function applyOpts() {
    const b = document.body;
    b.dataset.pos = opts.position;
    b.dataset.bg = opts.background;
    b.dataset.motion = opts.animate ? 'on' : 'off';
    const rs = document.documentElement.style;
    rs.setProperty('--scale', String(opts.scale / 100));
    rs.setProperty('--dim', String(opts.dim / 100));
    const acc = opts.accent || hexRgb(state && state.settings && state.settings.accent) || [124, 92, 255];
    rs.setProperty('--accent-rgb', acc.join(','));
  }

  function instances(from, to) {
    const s = state, out = [];
    if (!s) return out;
    const cals = new Map((s.calendars || []).map(c => [c.id, c]));
    const add = (ev, c) => { for (const i of expand(ev, from, to)) out.push(Object.assign(i, { color: ev.color || (c && c.color) || 'rgb(var(--accent-rgb))' })); };
    for (const ev of s.events || []) { const c = cals.get(ev.calendarId); if (!c || c.visible !== false) add(ev, c); }
    for (const id of Object.keys(s.feeds || {})) { const c = cals.get(id); if (c && c.visible === false) continue; for (const ev of s.feeds[id].events || []) add(ev, c); }
    return out.sort((a, b) => a.start - b.start);
  }

  const listName = t => { const l = (state.lists || []).find(x => x.id === t.listId); return l ? l.name : ''; };

  function render() {
    applyOpts();
    const root = el('.wp');
    if (!state) {
      root.innerHTML = '<header class="hd"><div class="clk"></div><div class="dt"></div></header><section class="card"><h4>Flowdeck</h4><p class="muted">Loading your day…</p></section>';
      tick();
      return;
    }
    const s = state, now = new Date(), nowMs = now.getTime();
    const t0 = startOfDay(now), t1 = addDays(t0, 1), ds = dstr(now);
    const week = instances(t0, addDays(t0, 7));
    const today = week.filter(i => i.start < t1 && i.end > t0);
    const open = (s.tasks || []).filter(t => t.status !== 'done');

    // Today: timed items in order, plus an all-day row.
    const timed = today.filter(i => !i.allDay).map(i => ({ start: i.start, end: i.end, title: i.ev.title, color: i.color, sub: i.ev.location || '', star: !!i.ev.important }));
    for (const t of open.filter(t => t.due === ds && t.dueTime)) timed.push({ start: combine(ds, t.dueTime), end: null, title: t.title, color: PRIO[t.priority || 0], sub: 'Task due', task: true });
    const diary = (s.diary || []).filter(e => e.date === ds);
    for (const e of diary.filter(e => e.time)) timed.push({ start: combine(ds, e.time), end: e.end ? combine(ds, e.end) : null, title: e.title, color: DIARY, sub: 'Diary', diary: true });
    timed.sort((a, b) => a.start - b.start);
    const chips = [
      ...today.filter(i => i.allDay).map(i => ({ title: i.ev.title, color: i.color })),
      ...open.filter(t => t.due === ds && !t.dueTime).map(t => ({ title: t.title, color: PRIO[t.priority || 0], task: true })),
      ...diary.filter(e => !e.time).map(e => ({ title: e.title, color: DIARY, diary: true })),
    ];

    // Now / up next
    const cur = timed.find(x => !x.task && x.end && x.start <= now && x.end > now);
    let next = timed.find(x => x.start > now);
    let nextDay = '';
    if (!next) {
      const tmr = week.filter(i => !i.allDay && i.start >= t1 && i.start < addDays(t1, 1));
      if (tmr[0]) { next = { start: tmr[0].start, end: tmr[0].end, title: tmr[0].ev.title, color: tmr[0].color, sub: tmr[0].ev.location || '' }; nextDay = 'Tomorrow · '; }
    }
    const nx = cur ? `<section class="card nx" style="--c:${esc(cur.color)}"><h4><span>Now</span><span>ends ${until(cur.end - nowMs)}</span></h4>
        <div class="nx-t">${esc(cur.title)}</div><div class="nx-s">${tm(cur.start)} – ${tm(cur.end)}${cur.sub ? ' · ' + esc(cur.sub) : ''}</div>
        <div class="bar"><i style="width:${Math.round(((nowMs - cur.start) / (cur.end - cur.start)) * 100)}%"></i></div>
        ${next ? `<div class="nx-after">Then ${esc(next.title)} · ${tm(next.start)}</div>` : ''}</section>`
      : next ? `<section class="card nx" style="--c:${esc(next.color)}"><h4><span>Up next</span><span class="cd">${until(next.start - nowMs)}</span></h4>
        <div class="nx-t">${esc(next.title)}</div><div class="nx-s">${nextDay}${tm(next.start)}${next.end ? ' – ' + tm(next.end) : ''}${next.sub ? ' · ' + esc(next.sub) : ''}</div></section>`
      : `<section class="card nx calm"><h4><span>Up next</span></h4><div class="nx-t">Nothing else scheduled</div><div class="nx-s">The rest of today is yours.</div></section>`;

    // Today list, with a "now" line between past and future
    let rows = '', placed = false, shown = 0;
    const max = 7, firstFuture = timed.findIndex(x => (x.end || x.start) > now);
    const startAt = Math.max(0, Math.min(firstFuture < 0 ? timed.length - max : firstFuture - 2, timed.length - max));
    for (const [k, x] of timed.entries()) {
      if (k < startAt || shown >= max) continue;
      if (!placed && x.start > now) { rows += `<div class="nowl"><span>${tm(now)}</span></div>`; placed = true; }
      const past = (x.end || x.start) <= now;
      rows += `<div class="row ${past ? 'past' : ''} ${x.task ? 'task' : ''} ${x.diary ? 'diary' : ''}" style="--c:${esc(x.color)}"><span class="rt">${tm(x.start)}</span><i></i><span class="rx">${esc(x.title)}${x.star ? ' ★' : ''}</span></div>`;
      shown++;
    }
    if (!placed && timed.length) rows += `<div class="nowl"><span>${tm(now)}</span></div>`;
    const more = timed.length - shown;
    const todayCard = `<section class="card td"><h4><span>Today</span><span>${fmt(now, { weekday: 'long' })}</span></h4>
      ${chips.length ? `<div class="chips">${chips.slice(0, 6).map(c => `<span class="chip ${c.task ? 'task' : ''} ${c.diary ? 'diary' : ''}" style="--c:${esc(c.color)}">${esc(c.title)}</span>`).join('')}${chips.length > 6 ? `<span class="chip more">+${chips.length - 6}</span>` : ''}</div>` : ''}
      ${rows || (chips.length ? '' : '<p class="muted">A clear day.</p>')}
      ${more > 0 ? `<div class="muted small more">+${more} more</div>` : ''}</section>`;

    // Pressing: open tasks by urgency
    const ranked = open.filter(t => t.due).map(t => ({ t, u: urgencyAt(t, nowMs) }))
      .filter(x => x.u.overdue || x.u.value >= 0.12)
      .sort((a, b) => (b.u.overdue - a.u.overdue) || b.u.value - a.u.value).slice(0, 5);
    const dueLabel = (t, u) => {
      const at = dueAt(t);
      if (u.overdue) return 'overdue ' + until(nowMs - at).replace('in ', '');
      if (at - nowMs < 36 * 36e5) return 'due ' + until(at - nowMs);
      return 'due ' + fmt(new Date(at), { weekday: 'short', day: 'numeric', month: 'short' });
    };
    const pressCard = `<section class="card pr-card"><h4><span>Pressing</span><span>${open.filter(t => t.due).length} with deadlines</span></h4>
      ${ranked.length ? ranked.map(({ t, u }) => `<div class="pr ${u.overdue || u.value >= 0.85 ? 'crit' : ''}" style="--u:${u.value.toFixed(2)};--uc:${urgencyRGB(u.value, u.overdue)}">
        <div class="pr-t">${esc(t.title)}</div><div class="pr-m"><b>${u.overdue ? 'Overdue' : Math.round(u.value * 100) + '%'}</b> · ${dueLabel(t, u)}${listName(t) ? ' · ' + esc(listName(t)) : ''}</div>
        <div class="pr-bar"><i style="width:${Math.max(4, Math.round(u.value * 100))}%"></i></div></div>`).join('')
      : '<p class="muted">Nothing pressing. Nice.</p>'}</section>`;

    // The week ahead
    const days = Array.from({ length: 7 }, (_, k) => {
      const d = addDays(t0, k), dd = dstr(d), nd = addDays(d, 1);
      const evs = week.filter(i => i.start < nd && i.end > d);
      const tks = open.filter(t => t.due === dd);
      const imp = evs.some(i => i.ev.important) || tks.some(t => (t.priority || 0) >= 3 || t.important);
      const n = evs.length + tks.length;
      return `<div class="wd ${k === 0 ? 'today' : ''} ${imp ? 'imp' : ''}"><span>${fmt(d, { weekday: 'short' })}</span><b>${d.getDate()}</b>
        <div class="dots">${Array.from({ length: Math.min(4, n) }, () => '<i></i>').join('')}${n > 4 ? '<em>+</em>' : ''}</div></div>`;
    }).join('');

    // Footer
    const doneToday = (s.tasks || []).filter(t => t.completedAt && dstr(new Date(t.completedAt)) === ds).length;
    const focus = Math.round((s.sessions || []).filter(x => dstr(new Date(x.start)) === ds).reduce((a, x) => a + (x.minutes || 0), 0));
    const stats = [doneToday ? doneToday + ' done today' : '', focus ? (focus >= 60 ? Math.floor(focus / 60) + 'h ' + (focus % 60) + 'm' : focus + 'm') + ' focus' : ''].filter(Boolean).join(' · ');
    const snapAt = fmt(new Date(CFG.snapshotAt), { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
    const st = !link ? `Not linked · showing ${snapAt}`
      : status.ok === false ? `Can’t sync: ${status.error}${status.at ? ` · from ${ago(status.at)}` : ''}`
      : status.ok ? `Updated ${ago(status.at)}` : 'Connecting…';
    // Until it's linked (or when the link stopped working), say exactly what to do.
    const help = !link || status.code === 'bad_key' || linkProblem ? `<section class="card link-help"><h4><span>${!link ? 'Link this wallpaper' : 'Link again'}</span></h4>
      ${linkProblem ? `<p class="warn-t">${esc(linkProblem)}</p>` : status.code === 'bad_key' ? '<p class="warn-t">Your key was changed, so this link no longer works.</p>' : ''}
      <ol><li>In Flowdeck: <b>Settings → Desktop wallpaper → Copy device link</b>.</li><li>In Wallpaper Engine: select <b>Flowdeck</b>, then paste it into <b>Device link</b> on the right.</li></ol>
      <p class="muted small">Until then it shows your data from when you downloaded it.</p></section>` : '';

    const name = s.settings && s.settings.userName;
    const hr = now.getHours();
    const greet = hr < 5 ? 'Burning the midnight oil' : hr < 12 ? 'Good morning' : hr < 17 ? 'Good afternoon' : 'Good evening';
    root.innerHTML = `<header class="hd"><div class="clk"></div><div class="dt">${fmt(now, { weekday: 'long', day: 'numeric', month: 'long' })}</div><div class="gr">${esc(greet)}${name ? ', ' + esc(name) : ''}</div></header>
      ${help}${nx}${todayCard}${pressCard}
      <section class="card wk"><div class="wds">${days}</div></section>
      <footer class="ft"><span>${esc(stats)}</span><span class="${status.ok === false || !link ? 'warn' : ''}">${esc(st)} · Flowdeck</span></footer>`;

    // Edge glow from the most pressing task
    const top = ranked[0];
    const edge = el('.edge');
    const v = opts.edgeglow && top ? (top.u.overdue ? 1 : top.u.value) : 0;
    edge.style.setProperty('--eg', v >= 0.45 ? ((v - 0.35) / 0.65).toFixed(2) : '0');
    edge.style.setProperty('--eg-c', top ? urgencyRGB(top.u.value, top.u.overdue) : '0,0,0');
    edge.classList.toggle('pulse', !!(top && (top.u.overdue || top.u.value >= 0.85) && opts.edgeglow));
    tick();
  }

  function tick() {
    const c = el('.clk');
    if (!c) return;
    const now = new Date();
    const parts = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', hour12: hour12() }).formatToParts(now);
    const main = parts.filter(p => p.type !== 'dayPeriod').map(p => p.value).join('').trim();
    const ap = parts.find(p => p.type === 'dayPeriod');
    c.innerHTML = esc(main) + (opts.showseconds ? `<small>:${String(now.getSeconds()).padStart(2, '0')}</small>` : '') + (ap ? `<small class="ap">${esc(ap.value)}</small>` : '');
  }

  async function load() {
    if (!link || loading || paused) return;
    loading = true;
    const from = link;
    try {
      let r;
      try {
        r = await fetch(from.url, { method: 'POST', body: JSON.stringify({ key: from.key, action: 'load' }), headers: { 'Content-Type': 'text/plain;charset=utf-8' }, cache: 'no-store', redirect: 'follow' });
      } catch (e) { throw Object.assign(new Error('can’t reach your Google script (offline?)'), { code: 'offline' }); }
      const text = await r.text();
      let j;
      try { j = JSON.parse(text); } catch (e) { throw Object.assign(new Error(/<html/i.test(text) ? 'Google sent a web page: check the script is deployed for “Anyone”' : 'unexpected answer from your Google script'), { code: 'bad_reply' }); }
      if (j.error) throw Object.assign(new Error(j.error === 'bad_key' ? 'the key in this link no longer works' : (j.message || j.error)), { code: j.error });
      if (link !== from) return; // re-linked while this was loading
      if (j.data) {
        state = trimState(j.data);
        status = { at: Date.now(), ok: true, error: '', code: '' };
        try { localStorage.setItem(KEY + 'cache', JSON.stringify({ url: from.url, at: status.at, data: state })); } catch (e) { /* full: keep in memory */ }
      }
    } catch (e) {
      if (link === from) status = { at: status.at, ok: false, error: String((e && e.message) || e), code: e && e.code };
    } finally { loading = false; }
    render();
  }

  function schedule() {
    clearInterval(loadTimer);
    if (link) loadTimer = setInterval(load, Math.max(1, opts.refresh) * 60e3);
  }

  /** The "Device link" setting changed in Wallpaper Engine. */
  function setLink(text) {
    const v = String(text || '').trim();
    if (!v) { linkProblem = ''; return; } // left empty: keep whatever link we have
    const l = parseLink(v);
    if (!l) { linkProblem = 'That isn’t a Flowdeck device link. Copy it again from Flowdeck.'; return; }
    linkProblem = '';
    if (link && link.url === l.url && link.key === l.key) return;
    link = l;
    try { localStorage.setItem(KEY + 'link', JSON.stringify(l)); } catch (e) { /* kept in memory */ }
    status = { at: 0, ok: null, error: '', code: '' };
    loading = false;
    load();
    schedule();
  }

  window.wallpaperPropertyListener = {
    applyUserProperties(p) {
      if (p.devicelink) setLink(p.devicelink.value);
      if (p.schemecolor) opts.accent = String(p.schemecolor.value).split(' ').map(x => Math.round(Math.min(1, Math.max(0, +x)) * 255));
      for (const k of ['position', 'scale', 'background', 'animate', 'edgeglow', 'showseconds', 'dim']) if (p[k]) opts[k] = p[k].value;
      if (p.refresh) { opts.refresh = +p.refresh.value || 5; schedule(); }
      render();
    },
    setPaused(v) {
      paused = !!v;
      document.body.classList.toggle('paused', paused);
      if (!paused) { render(); if (!status.at || Date.now() - status.at > opts.refresh * 60e3) load(); }
    },
  };

  render();
  load();
  schedule();
  setInterval(() => { if (!paused) tick(); }, 1000);
  setInterval(() => { if (!paused) render(); }, 30e3);
  addEventListener('online', load);
}
/* eslint-enable no-undef */

const CSS = `
:root { --accent-rgb: 124, 92, 255; --scale: 1; --dim: 0; }
* { box-sizing: border-box; margin: 0; padding: 0; }
html { font-size: calc(clamp(11px, 1.22vh, 26px) * var(--scale)); }
body { height: 100vh; overflow: hidden; background: #06070d; color: #eef0f8; font-family: "Segoe UI Variable Display", "Segoe UI", system-ui, -apple-system, sans-serif; -webkit-font-smoothing: antialiased; user-select: none; cursor: default; }
.bg { position: fixed; inset: 0; overflow: hidden; background: radial-gradient(120% 90% at 78% 8%, #141838 0%, #080a14 55%, #05060b 100%); }
.bg i { position: absolute; width: 72vmax; height: 72vmax; border-radius: 50%; filter: blur(70px); opacity: .55; will-change: transform; }
.bg .b1 { background: radial-gradient(circle, rgba(var(--accent-rgb), .55), transparent 66%); top: -28vmax; right: -18vmax; animation: d1 52s ease-in-out infinite alternate; }
.bg .b2 { background: radial-gradient(circle, rgba(46, 211, 160, .30), transparent 66%); bottom: -34vmax; left: -12vmax; animation: d2 68s ease-in-out infinite alternate; }
.bg .b3 { background: radial-gradient(circle, rgba(255, 93, 154, .22), transparent 66%); top: 26vh; left: 30vw; animation: d3 84s ease-in-out infinite alternate; }
@keyframes d1 { to { transform: translate(-16vw, 16vh) scale(1.15); } }
@keyframes d2 { to { transform: translate(22vw, -14vh) scale(.92); } }
@keyframes d3 { to { transform: translate(-16vw, -20vh) scale(1.22); } }
.bg::after { content: ""; position: absolute; inset: 0; background: rgba(0, 0, 0, var(--dim)); }
body[data-bg="gradient"] .bg i { display: none; }
body[data-bg="black"] .bg { background: #000; }
body[data-bg="black"] .bg i { display: none; }
body[data-motion="off"] .bg i, body[data-motion="off"] .edge, body[data-motion="off"] .pr.crit { animation: none !important; }
body.paused *, body.paused *::before, body.paused *::after { animation-play-state: paused !important; }
@media (prefers-reduced-motion: reduce) { .bg i, .edge, .pr.crit { animation: none !important; } }
.edge { position: fixed; inset: 0; pointer-events: none; --eg: 0; --eg-c: 255, 93, 108; box-shadow: inset 0 0 calc(var(--eg) * 16vh) calc(var(--eg) * .4vh) rgba(var(--eg-c), calc(var(--eg) * .3)); transition: box-shadow 3s ease; }
.edge.pulse { animation: eg 3.4s ease-in-out infinite; }
@keyframes eg { 50% { opacity: .5; } }

.wp { position: fixed; top: 5.5vh; bottom: 7.5vh; right: 4vw; width: 34rem; display: flex; flex-direction: column; gap: 1rem; }
.wp > * { flex-shrink: 0; }
.wp > .td { flex-shrink: 1; min-height: 7rem; overflow: hidden; } /* on short screens, today's list gives way first */
body[data-pos="left"] .wp { right: auto; left: 8vw; }
body[data-pos="center"] .wp { right: auto; left: 50%; transform: translateX(-50%); }
.hd { padding: 0 .3rem .4rem; text-shadow: 0 .2rem 2rem rgba(0, 0, 0, .45); }
.clk { font-size: 6.6rem; font-weight: 200; letter-spacing: -.045em; line-height: .95; font-variant-numeric: tabular-nums; }
.clk small { font-size: 2rem; font-weight: 300; opacity: .5; margin-left: .35rem; letter-spacing: 0; }
.clk small.ap { font-size: 1.6rem; text-transform: lowercase; }
.dt { font-size: 1.4rem; font-weight: 400; opacity: .85; margin-top: .5rem; }
.gr { font-size: 1.05rem; opacity: .55; margin-top: .25rem; }
.card { background: rgba(16, 19, 34, .5); border: 1px solid rgba(255, 255, 255, .08); border-radius: 1.25rem; padding: 1rem 1.15rem; backdrop-filter: blur(22px) saturate(1.25); box-shadow: 0 1.4rem 3rem -1.6rem rgba(0, 0, 0, .7); }
.card h4 { display: flex; justify-content: space-between; align-items: baseline; gap: 1rem; font-size: .74rem; font-weight: 650; text-transform: uppercase; letter-spacing: .13em; color: rgba(238, 240, 248, .5); margin-bottom: .7rem; }
.muted { color: rgba(238, 240, 248, .5); font-size: .95rem; }
.small { font-size: .8rem; }
.nx { position: relative; overflow: hidden; }
.nx::before { content: ""; position: absolute; left: 0; top: 0; bottom: 0; width: .3rem; background: var(--c, rgb(var(--accent-rgb))); box-shadow: 0 0 1.4rem var(--c, rgb(var(--accent-rgb))); }
.nx.calm::before { background: rgba(255, 255, 255, .15); box-shadow: none; }
.nx .cd { color: #fff; font-size: .95rem; letter-spacing: .02em; text-transform: none; font-weight: 600; }
.nx-t { font-size: 1.55rem; font-weight: 600; line-height: 1.2; }
.nx-s { margin-top: .3rem; font-size: .95rem; opacity: .65; }
.nx-after { margin-top: .6rem; font-size: .85rem; opacity: .55; }
.bar { height: .3rem; margin-top: .8rem; border-radius: 1rem; background: rgba(255, 255, 255, .08); overflow: hidden; }
.bar i { display: block; height: 100%; border-radius: inherit; background: var(--c, rgb(var(--accent-rgb))); }
.chips { display: flex; flex-wrap: wrap; gap: .35rem; margin-bottom: .6rem; }
.chip { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: .8rem; padding: .22rem .6rem; border-radius: 1rem; background: color-mix(in srgb, var(--c) 22%, transparent); border: 1px solid color-mix(in srgb, var(--c) 45%, transparent); }
.chip.task, .chip.diary { background: transparent; border-style: dashed; }
.row { display: grid; grid-template-columns: 4.6rem .55rem 1fr; align-items: center; gap: .6rem; padding: .32rem 0; font-size: 1rem; }
.row .rt { font-variant-numeric: tabular-nums; opacity: .6; font-size: .9rem; text-align: right; }
.row i { width: .55rem; height: .55rem; border-radius: 50%; background: var(--c); box-shadow: 0 0 .7rem var(--c); }
.row.task i, .row.diary i { background: transparent; border: 2px solid var(--c); box-shadow: none; }
.row .rx { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.row.past { opacity: .38; }
.nowl { position: relative; height: 1px; margin: .35rem 0 .35rem 5.2rem; background: linear-gradient(90deg, rgb(var(--accent-rgb)), transparent); }
.nowl span { position: absolute; left: -5.2rem; top: -.55rem; width: 4.6rem; text-align: right; font-size: .75rem; font-weight: 700; color: rgb(var(--accent-rgb)); }
.nowl::before { content: ""; position: absolute; left: -.2rem; top: -.2rem; width: .45rem; height: .45rem; border-radius: 50%; background: rgb(var(--accent-rgb)); box-shadow: 0 0 .8rem rgb(var(--accent-rgb)); }
.more { margin-top: .3rem; padding-left: 5.2rem; }
.pr-card { display: flex; flex-direction: column; gap: .45rem; }
.pr-card h4 { margin-bottom: .25rem; }
.pr { position: relative; padding: .55rem .75rem .6rem .9rem; border-radius: .85rem; background: linear-gradient(90deg, rgba(var(--uc), calc(.07 + var(--u) * .22)), rgba(var(--uc), .02) 80%); box-shadow: inset .22rem 0 0 rgba(var(--uc), .95), 0 0 calc(var(--u) * 1.8rem) calc(var(--u) * -.5rem) rgba(var(--uc), calc(var(--u) * .7)); }
.pr.crit { animation: prp 2.8s ease-in-out infinite; }
@keyframes prp { 50% { box-shadow: inset .22rem 0 0 rgba(var(--uc), 1), 0 0 2rem 0 rgba(var(--uc), .5); } }
.pr-t { font-size: 1.02rem; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pr-m { font-size: .8rem; opacity: .7; margin-top: .15rem; }
.pr-m b { color: rgb(var(--uc)); }
.pr-bar { height: .2rem; margin-top: .45rem; border-radius: 1rem; background: rgba(255, 255, 255, .07); overflow: hidden; }
.pr-bar i { display: block; height: 100%; border-radius: inherit; background: linear-gradient(90deg, rgba(var(--uc), .5), rgb(var(--uc))); }
.wk { padding: .8rem .7rem; }
.wds { display: grid; grid-template-columns: repeat(7, 1fr); gap: .3rem; }
.wd { display: flex; flex-direction: column; align-items: center; gap: .2rem; padding: .45rem 0 .5rem; border-radius: .8rem; border: 1px solid transparent; }
.wd span { font-size: .7rem; text-transform: uppercase; letter-spacing: .08em; opacity: .5; }
.wd b { font-size: 1.25rem; font-weight: 500; }
.wd.today { background: rgba(var(--accent-rgb), .18); border-color: rgba(var(--accent-rgb), .4); }
.wd.imp b { color: #ffb547; text-shadow: 0 0 .9rem rgba(255, 181, 71, .6); }
.dots { display: flex; gap: .18rem; height: .4rem; align-items: center; }
.dots i { width: .3rem; height: .3rem; border-radius: 50%; background: rgba(255, 255, 255, .55); }
.dots em { font-style: normal; font-size: .6rem; opacity: .6; line-height: 1; }
.ft { margin-top: auto; display: flex; justify-content: space-between; gap: 1rem; padding: 0 .4rem; font-size: .78rem; opacity: .45; }
.ft .warn { color: #ffb547; opacity: 1; text-align: right; }
.link-help { border-color: rgba(255, 181, 71, .45); background: rgba(40, 30, 10, .55); }
.link-help h4 { color: #ffb547; }
.link-help ol { margin: .2rem 0 .5rem 1.2rem; padding: 0; display: flex; flex-direction: column; gap: .35rem; font-size: .95rem; line-height: 1.45; }
.link-help b { color: #fff; }
.warn-t { color: #ffb547; font-size: .9rem; margin-bottom: .5rem; }
`;

/** Settings shown in Wallpaper Engine's properties panel. */
export function projectJSON({ accent = '#7c5cff' } = {}) {
  const m = /^#?([0-9a-f]{6})$/i.exec(accent) || [0, '7c5cff'];
  const n = parseInt(m[1], 16);
  const rgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(v => (v / 255).toFixed(3)).join(' ');
  return {
    title: 'Flowdeck',
    description: 'Your Flowdeck day as a live wallpaper: clock, what’s next, today’s schedule, and tasks that glow as their deadlines get close.',
    type: 'web',
    file: 'index.html',
    preview: 'preview.jpg',
    tags: ['Productivity'],
    general: {
      properties: {
        // Paste the device link here (Flowdeck → Settings → Desktop wallpaper → Copy device link) to keep it in sync.
        devicelink: { order: 0, text: 'Device link (from Flowdeck → Settings → Desktop wallpaper)', type: 'textinput', value: '' },
        schemecolor: { order: 1, text: 'ui_browse_properties_scheme_color', type: 'color', value: rgb },
        position: { order: 2, text: 'Position', type: 'combo', value: 'right', options: [{ label: 'Right', value: 'right' }, { label: 'Centre', value: 'center' }, { label: 'Left', value: 'left' }] },
        scale: { order: 3, text: 'Size', type: 'slider', value: 100, min: 60, max: 160, fraction: false },
        background: { order: 4, text: 'Background', type: 'combo', value: 'aurora', options: [{ label: 'Aurora', value: 'aurora' }, { label: 'Soft gradient', value: 'gradient' }, { label: 'Black', value: 'black' }] },
        animate: { order: 5, text: 'Animate the background', type: 'bool', value: true },
        edgeglow: { order: 6, text: 'Glow when a task is urgent', type: 'bool', value: true },
        showseconds: { order: 7, text: 'Show seconds', type: 'bool', value: false },
        dim: { order: 8, text: 'Darken the background', type: 'slider', value: 0, min: 0, max: 80, fraction: false },
        refresh: { order: 9, text: 'Check for changes every (minutes)', type: 'slider', value: 5, min: 1, max: 30, fraction: false },
      },
    },
  };
}

/** The whole wallpaper page. `libs` is the bundled util/ics/urgency code. */
export function wallpaperHTML({ libs, config, snapshot }) {
  const json = v => JSON.stringify(v).replace(/</g, '\\u003c'); // safe inside <script>
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Flowdeck wallpaper</title>
<!-- Made by Flowdeck. This file holds your Flowdeck device link: keep it private and don't upload it to the Steam Workshop. -->
<style>${CSS}</style>
</head>
<body data-pos="right" data-bg="aurora" data-motion="on">
<div class="bg"><i class="b1"></i><i class="b2"></i><i class="b3"></i></div>
<div class="edge"></div>
<main class="wp"></main>
<script>
"use strict";
${libs}
const CFG = ${json(config)};
const SNAP = ${json(snapshot)};
const trimState = ${trimState.toString()};
(${page.toString()})();
</script>
</body>
</html>
`;
}
