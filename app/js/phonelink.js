// Linking an iPhone. On the PC: a QR code of the device link. On the iPhone:
// Safari opens the link and guides the install. iPhone Home Screen apps keep
// their storage separate from Safari, so the link can't just carry over: Safari
// copies it, and the Home Screen app asks to paste it on first open.
import { store } from './store.js';
import { cloudConfig, connectCloud } from './cloud.js';
import { esc, today } from './util.js';
import { icon } from './icons.js';
import { modal, toast } from './ui.js';
import { qrSVG } from './qr.js';

const SKIP = 'flowdeck:phonelink-skip';

export const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const isStandalone = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
/** An iPhone Home Screen app that isn't linked yet (and the user hasn't said "not now" today). */
export const needsPhoneLink = () => isIOS() && isStandalone() && !cloudConfig() && localStorage.getItem(SKIP) !== today();

/** { url, key } from a device link, or null. Accepts the whole link or just the part after #. */
export function parseDeviceLink(text) {
  const s = String(text || '').trim();
  const i = s.indexOf('#/link?');
  if (i < 0) return null;
  const q = new URLSearchParams(s.slice(i + 7));
  const url = (q.get('u') || '').trim(), key = (q.get('k') || '').trim();
  return url && key ? { url, key } : null;
}
export const linkFrom = (url, key) => `${location.href.split('#')[0]}#/link?u=${encodeURIComponent(url)}&k=${encodeURIComponent(key)}`;

/* ------------------------------------------------------------------ on the PC */
/**
 * Show the device link as a QR code to scan with the iPhone camera.
 * getLink() returns the link, or null while the public web address is missing
 * (on the local version); then the dialog asks for it.
 */
export function addPhoneDialog({ getLink, needsAddress = false, onAddress } = {}) {
  const m = modal({
    title: 'Add your iPhone', className: 'ph-modal', width: 'min(520px, 100%)',
    body: `<div class="ph">
      ${needsAddress ? `<label class="field ph-addr"><span>Your Flowdeck web address</span><input class="input" name="publicUrl" placeholder="https://yourname.github.io/flowdeck/" value="${esc(store.state.settings.publicUrl || '')}"></label>` : ''}
      <div class="ph-qr" aria-live="polite"></div>
      <ol class="ph-steps">
        <li><b>Open the Camera on your iPhone</b> and point it at the code. Tap the Flowdeck link that appears.</li>
        <li><b>Safari opens Flowdeck</b> and shows three quick steps to put it on your Home Screen.</li>
        <li><b>Done.</b> Your tasks, calendar and diary appear on the phone and stay in sync.</li>
      </ol>
      <div class="callout warn">${icon('alert', 16)}<div>This code contains your private key. Don’t show it on a video call or screen share. If it ever gets out, use <b>Change my key</b>.</div></div>
    </div>`,
    footer: `<button class="btn btn-ghost" data-ph="copy">${icon('copy', 15)}Copy link instead</button><span class="grow"></span><button class="btn btn-primary" data-close>Done</button>`,
  });
  const box = m.el.querySelector('.ph-qr');
  const draw = () => {
    const link = getLink();
    box.innerHTML = link ? qrSVG(link, { ecl: 'M', label: 'Flowdeck device link' })
      : `<p class="muted small">Enter your Flowdeck web address above (your GitHub Pages link), and the code appears here.</p>`;
    box.classList.toggle('empty', !link);
  };
  m.el.querySelector('[name="publicUrl"]')?.addEventListener('input', e => { onAddress?.(e.target.value.trim()); draw(); });
  m.el.querySelector('[data-ph="copy"]').onclick = async () => {
    const link = getLink();
    if (!link) { toast('Enter your Flowdeck web address first.', { type: 'warn' }); return; }
    try { await navigator.clipboard.writeText(link); toast('Device link copied. Send it to yourself and open it on the iPhone.', { type: 'success', icon: 'copy', timeout: 6000 }); }
    catch { toast('Couldn’t copy. Use Settings → Online sync → Copy device link.', { type: 'warn' }); }
  };
  draw();
  return m;
}

/* ------------------------------------------------- on the iPhone, in Safari */
/** Safari on an iPhone opened a device link: guide the Home Screen install. */
export function installGuide({ url, key }) {
  const link = linkFrom(url, key);
  const m = modal({
    title: 'Put Flowdeck on your Home Screen', className: 'ig-modal',
    body: `<p class="muted">Your iPhone keeps Home Screen apps separate from Safari, so the app needs your link too. Three quick steps:</p>
      <ol class="ig">
        <li><span class="ig-n">1</span><div><b>Copy your link</b><button class="btn btn-primary ig-copy" data-ig="copy">${icon('copy', 15)}Copy my link</button></div></li>
        <li><span class="ig-n">2</span><div><b>Add it to your Home Screen</b><span>Tap <b>Share</b> ${icon('share', 15)} in Safari’s toolbar, then <b>Add to Home Screen</b>, then <b>Add</b>.</span></div></li>
        <li><span class="ig-n">3</span><div><b>Open it and paste</b><span>Open Flowdeck from your Home Screen and tap <b>Paste my link</b>. Everything syncs in.</span></div></li>
      </ol>
      <p class="muted small">Keep the link to yourself: it opens your Flowdeck data.</p>`,
    footer: `<button class="btn btn-ghost" data-ig="safari">Use it in Safari instead</button><span class="grow"></span><button class="btn btn-ghost" data-close>Close</button>`,
  });
  m.el.querySelector('[data-ig="copy"]').onclick = async e => {
    const b = e.currentTarget;
    try {
      await navigator.clipboard.writeText(link);
      b.innerHTML = `${icon('check', 15)}Copied`;
      b.classList.add('done');
    } catch {
      prompt('Copy this link (press and hold, then Copy):', link); // eslint-disable-line no-alert
    }
  };
  m.el.querySelector('[data-ig="safari"]').onclick = async () => {
    m.close();
    await link_(url, key, null);
  };
  return m;
}

/* --------------------------------- on the iPhone, in the Home Screen app */
/** The Home Screen app's first screen: paste the device link copied in Safari. */
export function pasteLinkDialog({ onSkip } = {}) {
  const m = modal({
    title: 'Link this iPhone', className: 'pl-modal', dismissible: false,
    body: `<div class="pl">
      <div class="pl-art">${icon('cloud', 30)}</div>
      <p>Paste the link you copied in Safari. Your tasks, calendar and diary will appear here and stay in sync with your PC.</p>
      <button class="btn btn-primary btn-lg pl-paste" data-pl="paste">${icon('copy', 16)}Paste my link</button>
      <label class="field"><span>Or paste it here yourself</span><input class="input mono" name="link" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="https://…#/link?u=…&amp;k=…"></label>
      <p class="muted small">No link yet? On your PC, open Flowdeck → Settings → Online sync → <b>Add your iPhone</b>, and scan the code with your Camera.</p>
    </div>
    <div class="ms-wait" hidden><span class="ms-spinner"></span><div><b>Linking…</b><span class="muted">Bringing in your data.</span></div></div>`,
    footer: `<button class="btn btn-ghost" data-pl="skip">Not now</button><span class="grow"></span><button class="btn btn-primary" data-pl="go">Link</button>`,
  });
  const input = m.el.querySelector('[name="link"]');
  const go = async text => {
    const p = parseDeviceLink(text);
    if (!p) { toast('That isn’t a Flowdeck device link. Copy it again from Safari (step 1).', { type: 'warn', timeout: 7000 }); input.focus(); return; }
    await link_(p.url, p.key, m);
  };
  m.el.querySelector('[data-pl="paste"]').onclick = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) { input.value = text; await go(text); return; }
    } catch { /* not allowed: fall back to the box */ }
    input.focus();
    toast('Press and hold in the box, then tap Paste.', { icon: 'info' });
  };
  m.el.querySelector('[data-pl="go"]').onclick = () => go(input.value);
  input.addEventListener('keydown', e => { if (e.key === 'Enter') go(input.value); });
  m.el.querySelector('[data-pl="skip"]').onclick = () => { localStorage.setItem(SKIP, today()); m.close(); onSkip?.(); };
  return m;
}

/** Connect to the online data, showing progress in `m` (a dialog) if given. */
async function link_(url, key, m) {
  const wait = m?.el.querySelector('.ms-wait');
  const parts = m ? [...m.el.querySelectorAll('.modal-body > :not(.ms-wait), .modal-foot')] : [];
  if (m) { parts.forEach(x => { x.hidden = true; }); wait.hidden = false; }
  try {
    const ping = await connectCloud(url, key);
    m?.close();
    toast(`Linked${ping.email ? ` to ${ping.email}` : ''}. Everything is here now.`, { type: 'success', icon: 'cloud', timeout: 6000 });
    if (store.state.g.enabled) (await import('./gsync.js')).startGSync();
    return true;
  } catch (err) {
    if (m) { parts.forEach(x => { x.hidden = false; }); wait.hidden = true; }
    toast(`Couldn’t link: ${err.message}`, { type: 'error', timeout: 10000 });
    return false;
  }
}
