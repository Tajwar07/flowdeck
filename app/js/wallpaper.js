// Builds the Wallpaper Engine wallpaper: one self-contained HTML page (plus a
// project.json and a preview image, zipped as a ready-made project folder).
// With Online sync on, the page reads your data from your Google script every
// few minutes; otherwise it shows a snapshot taken when you download it.
import { store } from './store.js';
import { cloudConfig } from './cloud.js';
import { download } from './util.js';
import { zipBytes } from './zip.js';
import { trimState, wallpaperHTML, projectJSON } from './wallpaper-template.js';

// Modules the page needs, in dependency order. Their source is inlined.
const LIBS = [['util', './util.js'], ['ics', './ics.js'], ['urgency', './urgency.js']];

/** Turn our ES modules into plain scripts that share a `__m` registry. */
export async function bundleLibs(fetchText = p => fetch(new URL(p, import.meta.url), { cache: 'no-store' }).then(r => { if (!r.ok) throw new Error(`Couldn’t read ${p}`); return r.text(); })) {
  let out = 'const __m = {};\n';
  for (const [name, path] of LIBS) {
    let src = await fetchText(path);
    const names = [];
    src = src.replace(/^import\s*\{([^}]*)\}\s*from\s*'\.\/([\w-]+)\.js';?/gm, (_, list, mod) => `const {${list}} = __m['${mod}'];`);
    src = src.replace(/^export\s+(async\s+function|function|const|let|class)\s+([A-Za-z_$][\w$]*)/gm, (_, kind, id) => { names.push(id); return `${kind} ${id}`; });
    out += `__m['${name}'] = (() => {\n${src}\nreturn { ${names.join(', ')} };\n})();\n`;
  }
  return out.replace(/<\/script/gi, '<\\/script');
}

/**
 * The wallpaper page. It doesn't contain your key: you link it by pasting the
 * device link into its "Device link" setting in Wallpaper Engine. Until then it
 * shows the snapshot taken here. (`includeLink` builds the link in, for previews.)
 */
export async function buildWallpaperHTML({ includeLink = false } = {}) {
  const cfg = includeLink ? cloudConfig() : null;
  const config = { url: cfg?.url || null, key: cfg?.key || null, snapshotAt: Date.now() };
  return wallpaperHTML({ libs: await bundleLibs(), config, snapshot: trimState(store.state) });
}

/** A square preview for Wallpaper Engine's library. */
async function previewJPG(accent) {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d');
  g.fillStyle = '#07080f'; g.fillRect(0, 0, 512, 512);
  const glow = (x, y, r, col) => { const gr = g.createRadialGradient(x, y, 0, x, y, r); gr.addColorStop(0, col); gr.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = gr; g.fillRect(0, 0, 512, 512); };
  glow(420, 60, 360, accent + 'aa');
  glow(60, 500, 300, 'rgba(46,211,160,.35)');
  g.fillStyle = '#eef0f8';
  g.font = '200 120px "Segoe UI", system-ui, sans-serif';
  g.fillText('9:41', 56, 190);
  g.font = '500 30px "Segoe UI", system-ui, sans-serif';
  g.globalAlpha = 0.75; g.fillText('Flowdeck', 60, 240); g.globalAlpha = 1;
  const card = (y, h, col, w = 400) => { g.fillStyle = 'rgba(255,255,255,.07)'; g.beginPath(); g.roundRect(56, y, w, h, 18); g.fill(); g.fillStyle = col; g.fillRect(56, y + 12, 5, h - 24); };
  card(280, 70, accent); card(366, 56, '#ffb547', 360); card(438, 44, '#ff5d6c', 300);
  const blob = await new Promise(res => c.toBlob(res, 'image/jpeg', 0.88));
  return new Uint8Array(await blob.arrayBuffer());
}

export async function downloadWallpaper(kind = 'zip') {
  const html = await buildWallpaperHTML();
  if (kind === 'html') { download('flowdeck-wallpaper.html', html, 'text/html'); return; }
  const accent = store.state.settings.accent || '#7c5cff';
  const files = [
    { name: 'flowdeck/index.html', data: html },
    { name: 'flowdeck/project.json', data: JSON.stringify(projectJSON({ accent }), null, 2) },
  ];
  try { files.push({ name: 'flowdeck/preview.jpg', data: await previewJPG(accent) }); } catch { /* no preview: Wallpaper Engine shows a blank tile */ }
  download('flowdeck-wallpaper.zip', new Blob([zipBytes(files)]), 'application/zip');
}

/** Open the wallpaper in a new tab to see what it looks like. */
export async function previewWallpaper() {
  const html = await buildWallpaperHTML({ includeLink: true }); // just for this browser tab: shows live data
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  window.open(url, '_blank', 'noopener');
  setTimeout(() => URL.revokeObjectURL(url), 60e3);
}
