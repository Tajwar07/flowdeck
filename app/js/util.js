// Small DOM, date and animation helpers shared by every module.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s = '') => String(s ?? '').replace(/[&<>"']/g, c => ESC[c]);

export function h(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

export function on(root, type, selector, fn, opts) {
  root.addEventListener(type, e => {
    const el = e.target.closest?.(selector);
    if (el && root.contains(el)) fn(e, el);
  }, opts);
}

export function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

/* ------------------------------------------------------------------ dates */
export const pad = n => String(n).padStart(2, '0');
export const dstr = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const today = () => dstr(new Date());
export function pdate(s) { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, m - 1, d); }
export const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
export const addDaysStr = (s, n) => dstr(addDays(pdate(s), n));
export const startOfDay = d => new Date(d.getFullYear(), d.getMonth(), d.getDate());
export const diffDays = (a, b) => Math.round((startOfDay(b) - startOfDay(a)) / 864e5); // b - a
export const startOfWeek = (d, ws = 1) => { const x = startOfDay(d); return addDays(x, -((x.getDay() - ws + 7) % 7)); };
export const startOfMonth = d => new Date(d.getFullYear(), d.getMonth(), 1);
export const daysInMonth = d => new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
export const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
export const hm = d => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
export const minutesOfDay = d => d.getHours() * 60 + d.getMinutes();
export function combine(ds, t) {
  const d = pdate(ds);
  if (t) { const [hh, mm] = t.split(':').map(Number); d.setHours(hh, mm, 0, 0); }
  return d;
}
export const round15 = m => Math.max(15, Math.round(m / 15) * 15);
export function nextMonday(from = new Date()) { const d = startOfDay(from); const n = (8 - d.getDay()) % 7 || 7; return addDays(d, n); }

let hour12;
export function setTimeFormat(f) { hour12 = f === '12' ? true : f === '24' ? false : undefined; Object.keys(fmtCache).forEach(k => delete fmtCache[k]); }
const fmtCache = {};
export function fmt(d, opts) {
  const o = 'hour' in opts && hour12 !== undefined ? { ...opts, hour12 } : opts;
  const k = JSON.stringify(o);
  return (fmtCache[k] ||= new Intl.DateTimeFormat(undefined, o)).format(d);
}
export const fmtTime = d => fmt(d, { hour: 'numeric', minute: '2-digit' });
export const fmtHour = d => fmt(d, { hour: 'numeric' });
export const fmtTimeStr = t => (t ? fmtTime(combine(today(), t)) : '');
export function relDay(s) {
  if (!s) return '';
  const d = pdate(s), n = diffDays(new Date(), d);
  if (n === 0) return 'Today';
  if (n === 1) return 'Tomorrow';
  if (n === -1) return 'Yesterday';
  if (n > 1 && n < 7) return fmt(d, { weekday: 'long' });
  return fmt(d, d.getFullYear() === new Date().getFullYear() ? { weekday: 'short', day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' });
}
/** relDay for the middle of a sentence: "due today", but "due Tuesday". */
export const relDayLower = s => { const r = relDay(s); return /^(Today|Tomorrow|Yesterday)$/.test(r) ? r.toLowerCase() : r; };
export const plural = (n, word, many = word + 's') => `${n} ${n === 1 ? word : many}`;
export function fmtDur(sec) {
  sec = Math.max(0, Math.round(sec));
  const H = Math.floor(sec / 3600), M = Math.floor((sec % 3600) / 60);
  if (H) return `${H}h${M ? ` ${M}m` : ''}`;
  if (M) return `${M}m`;
  return sec ? `${sec}s` : '0m';
}
export function clock(sec) {
  sec = Math.max(0, Math.floor(sec));
  const H = Math.floor(sec / 3600), M = Math.floor((sec % 3600) / 60), S = sec % 60;
  return H ? `${H}:${pad(M)}:${pad(S)}` : `${pad(M)}:${pad(S)}`;
}
export function greeting() {
  const hr = new Date().getHours();
  return hr < 5 ? 'Burning the midnight oil' : hr < 12 ? 'Good morning' : hr < 17 ? 'Good afternoon' : 'Good evening';
}
export function countdown(ms) {
  const m = Math.round(ms / 60000);
  if (m < 1) return 'now';
  if (m < 60) return `in ${m} min`;
  const hrs = Math.floor(m / 60), r = m % 60;
  if (hrs < 24) return `in ${hrs}h${r ? ` ${r}m` : ''}`;
  return `in ${Math.round(hrs / 24)}d`;
}

/* ------------------------------------------------------------- animation */
export const motionOK = () => document.documentElement.dataset.motion !== 'reduced';

export function countUp(el, to, { dur = 900, format = v => Math.round(v).toLocaleString() } = {}) {
  if (!el) return;
  if (!motionOK()) { el.textContent = format(to); return; }
  const t0 = performance.now();
  const step = now => {
    const p = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - p, 3);
    el.textContent = format(to * e);
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

export function pop(el) {
  if (!el || !motionOK()) return;
  el.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.35)' }, { transform: 'scale(.92)' }, { transform: 'scale(1)' }], { duration: 420, easing: 'cubic-bezier(.34,1.56,.64,1)' });
}

export function shake(el) {
  if (!el || !motionOK()) return;
  el.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(-6px)' }, { transform: 'translateX(6px)' }, { transform: 'translateX(-3px)' }, { transform: 'translateX(0)' }], { duration: 320 });
}

/**
 * Replace an element's HTML only if it changed. Repaints (animate: false) don't
 * replay entrance animations: the `no-enter` class fast-forwards them, so
 * background syncs and small edits don't make the page flicker.
 * Returns true if it repainted.
 */
export function paint(el, html, { animate = false } = {}) {
  if (!el) return false;
  if (el._html === html && el.childNodes.length) return false;
  el.classList.toggle('no-enter', !animate);
  el.innerHTML = html;
  el._html = html;
  return true;
}

/** Like paint(), for a function that renders into an element: compares the result first. */
export function paintWith(el, render, { animate = false } = {}) {
  const tmp = document.createElement(el.tagName);
  render(tmp);
  const html = tmp.innerHTML;
  if (el._html === html && el.childNodes.length) return false;
  el.classList.toggle('no-enter', !animate);
  el.replaceChildren(...tmp.childNodes);
  el._html = html;
  return true;
}

/**
 * Keyed list reconciliation: re-uses DOM nodes whose HTML did not change,
 * animates new nodes in, old nodes out, and moved nodes with FLIP.
 */
export function patchList(container, items, { key, render, enter = 'enter' }) {
  const anim = motionOK();
  const existing = new Map();
  for (const el of [...container.children]) if (el.dataset.key) existing.set(el.dataset.key, el);
  const before = new Map();
  if (anim) for (const [k, el] of existing) before.set(k, el.getBoundingClientRect());

  const used = new Set();
  let prev = null, fresh = 0;
  items.forEach((item, i) => {
    const k = String(key(item));
    used.add(k);
    const html = render(item, i);
    let el = existing.get(k);
    if (el && el._html !== html) {
      const n = h(html); n.dataset.key = k; n._html = html; el.replaceWith(n); el = n;
    } else if (!el) {
      el = h(html); el.dataset.key = k; el._html = html;
      if (anim) {
        el.classList.add(enter);
        el.style.setProperty('--i', Math.min(fresh++, 14));
        el.addEventListener('animationend', () => el.classList.remove(enter), { once: true });
      }
    }
    const target = prev ? prev.nextSibling : container.firstChild;
    if (el !== target) container.insertBefore(el, target);
    prev = el;
  });

  for (const [k, el] of existing) {
    if (used.has(k)) continue;
    el.dataset.key = '';
    if (!anim) { el.remove(); continue; }
    const hgt = el.offsetHeight;
    el.style.overflow = 'hidden';
    el.style.pointerEvents = 'none';
    el.animate([{ opacity: 1, height: hgt + 'px', transform: 'scale(1)' }, { opacity: 0, height: '0px', marginTop: '0px', marginBottom: '0px', paddingTop: '0px', paddingBottom: '0px', transform: 'scale(.96)' }], { duration: 260, easing: 'cubic-bezier(.22,1,.36,1)' }).onfinish = () => el.remove();
  }

  if (anim && before.size) {
    for (const el of container.children) {
      const k = el.dataset.key, b = k && before.get(k);
      if (!b) continue;
      const a = el.getBoundingClientRect();
      const dx = b.left - a.left, dy = b.top - a.top;
      if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
        el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 380, easing: 'cubic-bezier(.22,1,.36,1)' });
      }
    }
  }
}

/* ----------------------------------------------------------------- files */
export function download(name, text, type = 'application/json') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 800);
}

export function pickFile(accept) {
  return new Promise(res => {
    const i = document.createElement('input');
    i.type = 'file';
    i.accept = accept;
    i.onchange = async () => { const f = i.files[0]; res(f ? { name: f.name, text: await f.text() } : null); };
    i.click();
  });
}

export function hexToRgb(hex) {
  const m = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(hex || '');
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [124, 92, 255];
}
