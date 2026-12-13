// UI primitives: toasts, modals, menus, popovers, confetti and the Escape stack.
import { $, h, esc, clamp, motionOK } from './util.js';
import { icon } from './icons.js';

/* ------------------------------------------------- dismiss (Esc) stack */
const layers = [];
export function pushLayer(close) { layers.push(close); return () => { const i = layers.indexOf(close); if (i >= 0) layers.splice(i, 1); }; }
export const hasLayer = () => layers.length > 0;
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || !layers.length) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  layers[layers.length - 1]();
}, true);

/* --------------------------------------------------------------- toast */
const TOAST_IC = { info: 'info', success: 'check-circle', error: 'alert', warn: 'alert' };
export function toast(msg, { type = 'info', action, timeout = 4200, icon: ic } = {}) {
  const host = $('#toasts');
  const el = h(`<div class="toast t-${type}" role="status">
    <span class="toast-ic">${icon(ic || TOAST_IC[type] || 'info', 18)}</span>
    <span class="toast-msg">${esc(msg)}</span>
    ${action ? `<button class="toast-act">${esc(action.label)}</button>` : ''}
    <button class="toast-x" aria-label="Dismiss">${icon('x', 14)}</button>
    <i class="toast-bar" style="animation-duration:${timeout}ms"></i></div>`);
  host.append(el);
  let timer;
  const close = () => {
    if (el._closing) return;
    el._closing = true;
    clearTimeout(timer);
    el.classList.add('out');
    setTimeout(() => el.remove(), 280);
  };
  el.querySelector('.toast-x').onclick = close;
  if (action) el.querySelector('.toast-act').onclick = () => { action.fn(); close(); };
  timer = setTimeout(close, timeout);
  el.onmouseenter = () => { clearTimeout(timer); el.classList.add('hold'); };
  el.onmouseleave = () => { el.classList.remove('hold'); timer = setTimeout(close, 1800); };
  const all = [...host.children].filter(x => !x._closing);
  if (all.length > 4) all[0].querySelector('.toast-x').click();
  return close;
}

/* --------------------------------------------------------------- modal */
export function modal({ title, body = '', footer = '', className = '', onClose, dismissible = true, width } = {}) {
  const el = h(`<div class="overlay">
    <div class="modal ${className}" role="dialog" aria-modal="true" ${width ? `style="width:${width}"` : ''}>
      ${title != null ? `<div class="modal-head"><h3>${esc(title)}</h3><button class="icon-btn" data-close aria-label="Close">${icon('x')}</button></div>` : ''}
      <div class="modal-body">${body}</div>
      ${footer ? `<div class="modal-foot">${footer}</div>` : ''}
    </div></div>`);
  $('#layer').append(el);
  const api = { el, box: el.querySelector('.modal'), body: el.querySelector('.modal-body'), close, closed: false };
  const pop = pushLayer(() => close());
  function close(v) {
    if (api.closed) return;
    api.closed = true;
    pop();
    el.classList.add('out');
    setTimeout(() => el.remove(), 230);
    onClose?.(v);
  }
  el.addEventListener('mousedown', e => { if (e.target === el && dismissible) close(); });
  el.addEventListener('click', e => { if (e.target.closest('[data-close]')) close(); });
  requestAnimationFrame(() => el.querySelector('[autofocus]')?.focus());
  return api;
}

export function confirmDialog(message, { title = 'Are you sure?', ok = 'Confirm', danger = false } = {}) {
  return new Promise(res => {
    const m = modal({
      title, className: 'modal-sm', onClose: v => res(v === true),
      body: `<p class="muted">${esc(message)}</p>`,
      footer: `<button class="btn btn-ghost" data-close>Cancel</button><button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-ok>${esc(ok)}</button>`,
    });
    const okBtn = m.el.querySelector('[data-ok]');
    okBtn.onclick = () => m.close(true);
    setTimeout(() => okBtn.focus(), 30);
  });
}

export function promptDialog(title, { value = '', placeholder = '', ok = 'Save', label = '' } = {}) {
  return new Promise(res => {
    const m = modal({
      title, className: 'modal-sm', onClose: v => res(typeof v === 'string' ? v : null),
      body: `${label ? `<label class="lbl">${esc(label)}</label>` : ''}<input class="input" autofocus value="${esc(value)}" placeholder="${esc(placeholder)}">`,
      footer: `<button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary" data-ok>${esc(ok)}</button>`,
    });
    const input = m.el.querySelector('input');
    const done = () => m.close(input.value.trim());
    m.el.querySelector('[data-ok]').onclick = done;
    input.addEventListener('keydown', e => { if (e.key === 'Enter') done(); });
    setTimeout(() => { input.focus(); input.select(); }, 30);
  });
}

/* ------------------------------------------------------- menu/popover */
let openFloat = null;
export function closeFloats() { openFloat?.(); }

/** The screen's safe-area insets in px (notch / Dynamic Island, home bar), read from the CSS. */
let probe = null;
export function safeInsets() {
  if (!probe) { probe = document.createElement('div'); probe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;padding:var(--safe-t) var(--safe-r) var(--safe-b) var(--safe-l)'; document.body.append(probe); }
  const s = getComputedStyle(probe);
  return { top: parseFloat(s.paddingTop) || 0, bottom: parseFloat(s.paddingBottom) || 0, left: parseFloat(s.paddingLeft) || 0, right: parseFloat(s.paddingRight) || 0 };
}

function placeFloat(el, at, align) {
  const W = innerWidth, H = innerHeight, safe = safeInsets();
  const top = safe.top + 8, bottom = H - safe.bottom - 8;
  let x, y, r = null;
  if (at instanceof Element) { r = at.getBoundingClientRect(); x = align === 'end' ? r.right - el.offsetWidth : r.left; y = r.bottom + 6; }
  else { x = at.x; y = at.y; }
  x = clamp(x, safe.left + 8, W - safe.right - el.offsetWidth - 8);
  if (y + el.offsetHeight > bottom) y = Math.max(top, (r ? r.top - 6 : y) - el.offsetHeight);
  y = Math.max(top, Math.min(y, bottom - el.offsetHeight));
  el.style.left = x + 'px';
  el.style.top = y + 'px';
  el.style.transformOrigin = `${align === 'end' ? 'right' : 'left'} top`;
}

function float(el, at, { align = 'start', onClose } = {}) {
  closeFloats();
  document.body.append(el);
  placeFloat(el, at, align);
  const outside = e => { if (!el.contains(e.target)) close(); };
  const pop = pushLayer(() => close());
  function close() {
    if (el._closed) return;
    el._closed = true;
    pop();
    document.removeEventListener('pointerdown', outside, true);
    window.removeEventListener('resize', close);
    el.classList.add('out');
    setTimeout(() => el.remove(), 160);
    if (openFloat === close) openFloat = null;
    onClose?.();
  }
  setTimeout(() => document.addEventListener('pointerdown', outside, true));
  window.addEventListener('resize', close);
  openFloat = close;
  return close;
}

/**
 * items: { label, icon?, swatch?, hint?, active?, danger?, fn } | '-' | { header }
 */
export function menu(at, items, opts = {}) {
  const el = h('<div class="menu" role="menu"></div>');
  for (const it of items) {
    if (!it) continue;
    if (it === '-') { el.append(h('<div class="menu-sep"></div>')); continue; }
    if (it.header) { el.append(h(`<div class="menu-head">${esc(it.header)}</div>`)); continue; }
    const b = h(`<button class="menu-item ${it.danger ? 'danger' : ''} ${it.active ? 'active' : ''}" role="menuitem">
      ${it.icon ? `<span class="mi-ic" ${it.color ? `style="color:${it.color}"` : ''}>${icon(it.icon, 16)}</span>` : it.swatch ? `<span class="mi-sw" style="background:${it.swatch}"></span>` : it.emoji ? `<span class="mi-emoji">${it.emoji}</span>` : '<span class="mi-ic"></span>'}
      <span class="mi-label">${esc(it.label)}</span>
      ${it.hint ? `<span class="mi-hint">${esc(it.hint)}</span>` : ''}
      ${it.active ? `<span class="mi-check">${icon('check', 14)}</span>` : ''}</button>`);
    b.onclick = e => { e.stopPropagation(); close(); it.fn?.(); };
    el.append(b);
  }
  const close = float(el, at, opts);
  el.querySelector('.menu-item')?.focus({ preventScroll: true });
  el.addEventListener('keydown', e => {
    const btns = [...el.querySelectorAll('.menu-item')];
    const i = btns.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); btns[(i + 1) % btns.length]?.focus(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); btns[(i - 1 + btns.length) % btns.length]?.focus(); }
  });
  return close;
}

export function popover(at, html, { className = '', align = 'start', onMount, onClose } = {}) {
  const el = h(`<div class="popover ${className}">${html}</div>`);
  const close = float(el, at, { align, onClose });
  onMount?.(el, close);
  return close;
}

/* ------------------------------------------------------------ confetti */
const fx = { parts: [], running: false };
export function confetti(x = innerWidth / 2, y = innerHeight / 3, { count = 90, spread = 1, colors } = {}) {
  if (!motionOK()) return;
  const cv = $('#fx');
  const dpr = devicePixelRatio || 1;
  if (cv.width !== innerWidth * dpr || cv.height !== innerHeight * dpr) { cv.width = innerWidth * dpr; cv.height = innerHeight * dpr; }
  const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#7c5cff';
  const pal = colors || [accent, '#ffd166', '#2ed3a0', '#ff6b9a', '#4cc3ff', '#ff9f43', '#ffffff'];
  for (let i = 0; i < count; i++) {
    const a = Math.random() * Math.PI * 2, v = (3 + Math.random() * 9) * spread;
    fx.parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 7 * spread, w: 5 + Math.random() * 6, h: 3 + Math.random() * 5,
      r: Math.random() * 6.28, vr: (Math.random() - 0.5) * 0.45, c: pal[i % pal.length], life: 0, max: 60 + Math.random() * 60, round: Math.random() < 0.3 });
  }
  if (!fx.running) { fx.running = true; requestAnimationFrame(loop); }
}
function loop() {
  const cv = $('#fx'), ctx = cv.getContext('2d'), dpr = devicePixelRatio || 1;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, innerWidth, innerHeight);
  fx.parts = fx.parts.filter(p => p.life < p.max && p.y < innerHeight + 40);
  for (const p of fx.parts) {
    p.life++; p.vy += 0.3; p.vx *= 0.985; p.vy *= 0.985; p.x += p.vx; p.y += p.vy; p.r += p.vr;
    ctx.save();
    ctx.globalAlpha = Math.max(0, 1 - p.life / p.max);
    ctx.translate(p.x, p.y); ctx.rotate(p.r);
    ctx.fillStyle = p.c;
    if (p.round) { ctx.beginPath(); ctx.arc(0, 0, p.h / 1.4, 0, 6.28); ctx.fill(); }
    else ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.life / 6)));
    ctx.restore();
  }
  if (fx.parts.length) requestAnimationFrame(loop);
  else { fx.running = false; ctx.clearRect(0, 0, innerWidth, innerHeight); }
}

/* ------------------------------------------------------------- swatches */
export function swatchesHTML(colors, current, name = 'color') {
  return `<div class="swatches" data-name="${name}">${colors.map(c => `<button type="button" class="sw ${c === current ? 'on' : ''}" data-color="${c}" style="--c:${c}" aria-label="${c}"></button>`).join('')}</div>`;
}
export function bindSwatches(root, onPick) {
  root.addEventListener('click', e => {
    const b = e.target.closest('.sw');
    if (!b) return;
    b.parentElement.querySelectorAll('.sw').forEach(x => x.classList.toggle('on', x === b));
    onPick(b.dataset.color, b.parentElement.dataset.name);
  });
}
