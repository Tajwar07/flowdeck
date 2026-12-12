// Notes page: colourful cards, pinning, search, and clickable "- [ ]" checklists.
import { store } from '../store.js';
import * as M from '../model.js';
import { $, esc, fmt, patchList, debounce } from '../util.js';
import { icon } from '../icons.js';
import { modal, confirmDialog, toast, swatchesHTML, bindSwatches } from '../ui.js';
import { createFromText } from '../quickadd.js';

let root, query = '';

function preview(body) {
  return esc(body || '').split('\n').slice(0, 12).map((line, i) => {
    const m = /^\s*(?:[-*] )?\[( |x)\] ?(.*)$/i.exec(line);
    if (m) return `<span class="cl ${m[1] !== ' ' ? 'on' : ''}" data-line="${i}"><i>${m[1] !== ' ' ? icon('check', 10) : ''}</i>${m[2]}</span>`;
    return line ? `<span>${line}</span>` : '<br>';
  }).join('');
}

export default {
  mount(host) {
    root = host;
    root.innerHTML = `
      <header class="view-head" style="--c:#4cc3ff">
        <div class="vh-title"><span class="vh-icon">${icon('note', 22)}</span><div><h1>Notes</h1><p class="vh-sub">Capture now, organise later. Use “- [ ]” for checklists.</p></div></div>
        <div class="vh-actions">
          <label class="search-in">${icon('search', 15)}<input placeholder="Search notes" value="${esc(query)}"></label>
          <button class="btn btn-primary" data-act="new">${icon('plus', 16)}New note</button>
        </div>
      </header>
      <div class="notes-grid"></div>`;
    root.querySelector('.search-in input').addEventListener('input', debounce(e => { query = e.target.value.toLowerCase(); this.update(); }, 120));
    root.addEventListener('click', e => {
      const cl = e.target.closest('.cl');
      const card = e.target.closest('.note');
      if (e.target.closest('[data-act="new"]')) return openNote();
      if (cl && card) { e.stopPropagation(); toggleLine(card.dataset.key, +cl.dataset.line); return; }
      if (e.target.closest('[data-act="pin"]') && card) { const n = store.state.notes.find(x => x.id === card.dataset.key); M.saveNote({ id: n.id, pinned: !n.pinned }); return; }
      if (card) openNote(card.dataset.key);
    });
    this.update();
  },
  update() {
    if (!root?.isConnected) return;
    const notes = store.state.notes
      .filter(n => !query || (n.title + ' ' + n.body).toLowerCase().includes(query))
      .sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || b.updatedAt - a.updatedAt);
    patchList($('.notes-grid', root), notes, {
      key: n => n.id,
      render: n => `<article class="note card ${n.pinned ? 'pinned' : ''}" style="--c:${n.color || 'var(--border-2)'}">
        <button class="note-pin icon-btn xs" data-act="pin" data-tip="${n.pinned ? 'Unpin' : 'Pin'}">${icon('thumbtack', 14)}</button>
        ${n.title ? `<h3>${esc(n.title)}</h3>` : ''}
        <div class="note-body">${preview(n.body)}</div>
        <footer>${fmt(new Date(n.updatedAt), { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</footer>
      </article>`,
    });
    const empty = !notes.length;
    let el = root.querySelector('.notes-empty');
    if (empty && !el) root.insertAdjacentHTML('beforeend', `<div class="empty notes-empty"><div class="empty-art">${icon('note', 34)}</div><h3>${query ? 'No matching notes' : 'No notes yet'}</h3><p>${query ? 'Try another word.' : 'Jot down ideas, meeting notes or a checklist.'}</p></div>`);
    else if (!empty) el?.remove();
  },
};

function toggleLine(id, idx) {
  const n = store.state.notes.find(x => x.id === id);
  if (!n) return;
  const lines = n.body.split('\n');
  lines[idx] = lines[idx].replace(/\[( |x)\]/i, m => (m === '[ ]' ? '[x]' : '[ ]'));
  M.saveNote({ id, body: lines.join('\n') });
}

export function openNote(id = null) {
  const isNew = !id;
  const n = id ? store.state.notes.find(x => x.id === id) : { title: '', body: '', color: '', pinned: false };
  if (!n) return;
  let color = n.color, noteId = id;
  const m = modal({
    title: null, className: 'note-modal',
    body: `<div class="nm" style="--c:${color || 'var(--border-2)'}">
      <input class="nm-title" placeholder="Title" value="${esc(n.title)}">
      <textarea class="nm-body" placeholder="Start writing…  (“- [ ] item” makes a checklist)">${esc(n.body)}</textarea>
      <div class="nm-foot">${swatchesHTML(['', ...M.COLORS.slice(0, 10)], color)}<span class="grow"></span>
        <button class="btn btn-ghost btn-sm" data-act="tasks" data-tip="Turn unchecked “- [ ]” lines into tasks">${icon('list-checks', 14)}Make tasks</button>
        ${!isNew ? `<button class="icon-btn danger" data-act="del" data-tip="Delete note">${icon('trash', 16)}</button>` : ''}
        <button class="btn btn-primary btn-sm" data-close>Done</button></div></div>`,
  });
  const title = m.el.querySelector('.nm-title'), body = m.el.querySelector('.nm-body');
  const save = debounce(() => {
    if (!noteId && !title.value.trim() && !body.value.trim()) return;
    noteId = M.saveNote({ ...(noteId ? { id: noteId } : {}), title: title.value, body: body.value, color });
  }, 250);
  title.addEventListener('input', save);
  body.addEventListener('input', save);
  bindSwatches(m.el.querySelector('.swatches'), c => { color = c; m.el.querySelector('.nm').style.setProperty('--c', c || 'var(--border-2)'); save(); });
  m.el.querySelector('[data-act="tasks"]').addEventListener('click', () => {
    const items = body.value.split('\n').map(l => /^\s*(?:[-*] )?\[ \] ?(.+)$/.exec(l)?.[1]).filter(Boolean);
    if (!items.length) { toast('No unchecked “- [ ]” lines found.', { icon: 'info' }); return; }
    items.forEach(t => createFromText(t));
    toast(`Created ${items.length} task${items.length > 1 ? 's' : ''} in Tasks`, { type: 'success' });
  });
  m.el.querySelector('[data-act="del"]')?.addEventListener('click', async () => {
    if (await confirmDialog('Delete this note?', { ok: 'Delete', danger: true })) {
      const snap = store.snapshot();
      store.update(s => { s.notes = s.notes.filter(x => x.id !== noteId); });
      m.close();
      toast('Note deleted', { action: { label: 'Undo', fn: () => store.restore(snap) } });
    }
  });
  setTimeout(() => (isNew ? title : body).focus(), 40);
}
