// Inkleaf: a private PDF reader for Windows.
import { icon } from './icons.js';
import { store, prefs, savePrefs } from './store.js';
import { Viewer, loadPdf, pdfjs } from './viewer.js';
import { Markings } from './annot.js';
import { exportMarked } from './save.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const debounce = (f, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => f(...a), ms); }; };
const VERSION = '1.0.0';

// ------------------------------------------------------------------ icons into the static buttons
const ICONS = { bSide: 'sidebar', bOut: 'minus', bIn: 'plus', bUndo: 'undo', bRedo: 'redo', bFind: 'search', bMark: 'bookmark', bNight: 'moon', bMore: 'more', bMore2: 'more', findPrev: 'up', findNext: 'down', findClose: 'close' };
for (const [id, n] of Object.entries(ICONS)) $('#' + id).innerHTML = icon(n);
$('#bOpen').innerHTML = icon('open') + '<span>Open</span>';
$('#hOpen').innerHTML = icon('open') + '<span>Open a PDF</span>';
$('#bSave').innerHTML = icon('save') + '<span>Save copy</span>';
$('#dropIc').innerHTML = icon('file');
$('.logo').innerHTML = icon('leaf');
$('#lockNote').innerHTML = icon('shield') + '<span>Private: your PDFs and markings stay on this PC. Inkleaf has no account, no ads and no tracking.</span>';
const TOOLI = { select: 'select', hand: 'hand', highlight: 'highlight', pen: 'pen', text: 'text', eraser: 'eraser' };
$$('.tool').forEach(b => b.innerHTML = icon(TOOLI[b.dataset.tool]));
const TABI = { thumbs: 'pages', outline: 'list', marks: 'bookmark', results: 'search' };
$$('.side-tabs button').forEach(b => b.innerHTML = icon(TABI[b.dataset.tab]));

// ------------------------------------------------------------------ state
const viewer = new Viewer($('#scroller'));
const marks = new Markings(viewer);
const S = { doc: null, bytes: null, name: '', size: 0, fp: '', handle: null, bookmarks: [], outline: null, tab: 'thumbs', opening: false };
window.inkleaf = { viewer, marks, S };   // handy for support and testing

applyTheme();
document.body.classList.toggle('night', !!prefs.night);
document.body.classList.toggle('no-side', !prefs.sidebar);
Object.assign(marks.style, { hl: prefs.hl, pen: prefs.pen, penWidth: prefs.penWidth, text: prefs.textColor, textSize: prefs.textSize });
marks.setTool('select');
paintColorButton();
showHome();

// ------------------------------------------------------------------ toasts, menus, dialogs
let toastT;
function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('on');
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove('on'), ms);
}

function menu(anchor, items) {
  const m = $('#menu');
  m.innerHTML = '';
  for (const it of items) {
    if (it === '-') { m.insertAdjacentHTML('beforeend', '<div class="menu-sep"></div>'); continue; }
    if (!it) continue;
    const b = document.createElement('button');
    b.setAttribute('role', 'menuitem');
    b.className = 'menu-it' + (it.on ? ' on' : '');
    b.innerHTML = (it.icon ? icon(it.icon) : '<span class="ic"></span>') + `<span>${esc(it.label)}</span>` + (it.key ? `<kbd>${esc(it.key)}</kbd>` : '');
    if (it.disabled) b.disabled = true;
    b.addEventListener('click', () => { closeMenu(); it.action(); });
    m.append(b);
  }
  m.hidden = false;
  const r = anchor.getBoundingClientRect();
  const w = m.offsetWidth, h = m.offsetHeight;
  m.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.right - w)) + 'px';
  m.style.top = (r.bottom + h + 6 > innerHeight ? Math.max(8, r.top - h - 6) : r.bottom + 6) + 'px';
  setTimeout(() => m.querySelector('button')?.focus(), 0);
}
function closeMenu() { $('#menu').hidden = true; }
document.addEventListener('pointerdown', e => { if (!e.target.closest('#menu') && !e.target.closest('[aria-haspopup]') && !e.target.closest('.pop')) { closeMenu(); closePop(); } });

/** A dialog. fields: html. Resolves the button value ('' when cancelled). */
function dialog(title, html, buttons = [['ok', 'OK', 'primary']], onOpen) {
  const d = $('#dlg'), f = $('#dlgForm');
  f.innerHTML = `<h3>${esc(title)}</h3><div class="dlg-body">${html}</div><div class="dlg-btns">${buttons.map(b => `<button value="${b[0]}" class="btn ${b[2] || 'ghost'}">${esc(b[1])}</button>`).join('')}</div>`;
  return new Promise(res => {
    d.onclose = () => res(d.returnValue || '');
    d.returnValue = '';
    d.showModal();
    onOpen && onOpen(f);
  });
}

// ------------------------------------------------------------------ opening files
$('#fileIn').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) openFile(f, null); });
$('#bOpen').addEventListener('click', pick);
$('#hOpen').addEventListener('click', pick);
async function pick() {
  if (window.showOpenFilePicker) {
    try {
      const [h] = await showOpenFilePicker({ types: [{ description: 'PDF documents', accept: { 'application/pdf': ['.pdf'] } }], excludeAcceptAllOption: false, multiple: false });
      if (h) openFile(await h.getFile(), h);
    } catch (e) { if (e.name !== 'AbortError') $('#fileIn').click(); }
  } else $('#fileIn').click();
}

// Double-clicking a PDF in File Explorer (once Inkleaf is the default app) or "Open with › Inkleaf"
if ('launchQueue' in window) {
  launchQueue.setConsumer(async params => {
    const h = params.files && params.files[0];
    if (h) { try { openFile(await h.getFile(), h); } catch (e) { toast('Couldn’t open that file'); } }
  });
}

// Drag and drop anywhere
let dragN = 0;
addEventListener('dragenter', e => { if (hasFile(e)) { dragN++; $('#drop').classList.add('on'); e.preventDefault(); } });
addEventListener('dragover', e => { if (hasFile(e)) e.preventDefault(); });
addEventListener('dragleave', e => { if (hasFile(e) && --dragN <= 0) { dragN = 0; $('#drop').classList.remove('on'); } });
addEventListener('drop', async e => {
  if (!hasFile(e)) return;
  e.preventDefault();
  dragN = 0; $('#drop').classList.remove('on');
  const item = [...e.dataTransfer.items].find(i => i.kind === 'file');
  let handle = null;
  try { if (item && item.getAsFileSystemHandle) { const h = await item.getAsFileSystemHandle(); if (h && h.kind === 'file') handle = h; } } catch (x) { }
  const f = handle ? await handle.getFile() : e.dataTransfer.files[0];
  if (f) openFile(f, handle);
});
function hasFile(e) { return e.dataTransfer && [...e.dataTransfer.types].includes('Files'); }

async function openFile(file, handle) {
  if (S.opening) return;
  if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') {
    const head = new Uint8Array(await file.slice(0, 5).arrayBuffer());
    if (String.fromCharCode(...head) !== '%PDF-') { toast('That isn’t a PDF file'); return; }
  }
  S.opening = true;
  status('Opening ' + file.name + '…');
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const doc = await loadPdf(bytes.slice(), askPassword);
    await closeDoc(true);
    S.doc = doc; S.bytes = bytes; S.name = file.name; S.size = file.size; S.handle = handle;
    S.fp = (doc.fingerprints && doc.fingerprints[0]) || (file.name + ':' + file.size);
    showDoc();
    await viewer.open(doc);
    const rec = await store.get('recents', S.fp);
    marks.load((await store.get('annots', S.fp)) || []);
    S.bookmarks = (await store.get('marks', S.fp)) || [];
    paintMarkButton();
    if (rec && rec.page > 1 && rec.page <= doc.numPages) { viewer.goTo(rec.page, rec.frac || 0); toast('Picked up where you left off, page ' + rec.page); }
    else viewer.goTo(1);
    remember(rec);
    buildThumbs(); buildOutline(); paintMarks();
    document.title = file.name.replace(/\.pdf$/i, '') + ' · Inkleaf';
    status('');
  } catch (e) {
    status('');
    if (e && e.cancelled) return;
    console.warn(e);
    const msg = e && e.name === 'InvalidPDFException' ? 'This file is damaged or isn’t really a PDF, so Inkleaf can’t open it.' : 'Couldn’t open this PDF. It may be damaged.';
    dialog('Can’t open the file', `<p>${esc(msg)}</p>`);
  } finally { S.opening = false; }
}

function askPassword(why) {
  return dialog(why === 'wrong' ? 'Wrong password, try again' : 'This PDF is password-protected',
    `<p>Enter the password to open it. Inkleaf doesn’t store it.</p><input type="password" id="pw" class="field" autocomplete="off" aria-label="Password">`,
    [['', 'Cancel'], ['ok', 'Open', 'primary']], f => setTimeout(() => $('#pw', f).focus(), 30))
    .then(v => v === 'ok' ? $('#pw').value : null);
}

async function closeDoc(replacing) {
  marks.finishText();
  await saveNow();
  if (S.doc) { try { await S.doc.destroy(); } catch (e) { } }
  viewer.close();
  S.doc = null; S.bytes = null; S.fp = ''; S.handle = null; S.outline = null; S.bookmarks = [];
  stopFind();
  $('#thumbs').innerHTML = ''; $('#outline').innerHTML = ''; $('#marks').innerHTML = ''; $('#results').innerHTML = '';
  searchIndex = null;
  if (!replacing) showHome();
}

function showDoc() {
  document.body.classList.add('has-doc');
  $('#home').hidden = true;
  $('#view').hidden = false;
  $('#docName').textContent = S.name;
  $('#docName').title = S.name;
  $('#pageOf').textContent = '/ ' + S.doc.numPages;
  setTab(S.tab);
}
function showHome() {
  document.body.classList.remove('has-doc');
  $('#home').hidden = false;
  $('#view').hidden = true;
  $('#docName').textContent = '';
  document.title = 'Inkleaf';
  paintRecents();
}
$('#bHome').addEventListener('click', e => { e.preventDefault(); if (S.doc) closeDoc(); });

// ------------------------------------------------------------------ recent files
async function remember(old) {
  const r = Object.assign({}, old || {}, { id: S.fp, name: S.name, size: S.size, pages: S.doc.numPages, opened: Date.now(), page: viewer.current });
  if (S.handle) { await store.put('handles', S.fp, S.handle); r.hasHandle = true; }
  if (!r.thumb) r.thumb = await thumbData();
  await store.put('recents', S.fp, r);
  const all = await store.all('recents');
  if (all.length > 40) for (const x of all.sort((a, b) => a.opened - b.opened).slice(0, all.length - 40)) { store.del('recents', x.id); store.del('handles', x.id); }
}
async function thumbData() {
  try {
    const pg = await S.doc.getPage(1), v = pg.getViewport({ scale: 1 }), k = 180 / v.width, vp = pg.getViewport({ scale: k });
    const c = document.createElement('canvas');
    c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
    await pg.render({ canvasContext: c.getContext('2d', { alpha: false }), viewport: vp }).promise;
    return c.toDataURL('image/jpeg', 0.7);
  } catch (e) { return ''; }
}
const rememberPage = debounce(async () => {
  if (!S.fp) return;
  const r = await store.get('recents', S.fp);
  if (!r) return;
  const p = viewer.pages[viewer.current - 1];
  r.page = viewer.current;
  r.frac = p ? Math.max(0, Math.min(1, (viewer.el.scrollTop - p.el.offsetTop + 14) / p.el.offsetHeight)) : 0;
  r.opened = Date.now();
  store.put('recents', S.fp, r);
}, 600);

async function paintRecents() {
  const all = (await store.all('recents')).sort((a, b) => b.opened - a.opened);
  const box = $('#recents');
  box.innerHTML = '';
  $('#recHead').hidden = !all.length;
  for (const r of all) {
    const b = document.createElement('button');
    b.className = 'rec';
    b.title = r.name;
    b.innerHTML = `<span class="rec-th">${r.thumb ? `<img src="${r.thumb}" alt="">` : icon('file')}</span><span class="rec-t"><b>${esc(r.name.replace(/\.pdf$/i, ''))}</b><small>${r.page > 1 ? 'Page ' + r.page + ' of ' + r.pages : r.pages + (r.pages === 1 ? ' page' : ' pages')} · ${ago(r.opened)}</small></span>`;
    b.addEventListener('click', () => reopen(r));
    b.addEventListener('contextmenu', e => { e.preventDefault(); menu(b, [{ icon: 'trash', label: 'Remove from list', action: async () => { await store.del('recents', r.id); await store.del('handles', r.id); paintRecents(); } }]); });
    box.append(b);
  }
}
async function reopen(r) {
  const h = r.hasHandle ? await store.get('handles', r.id) : null;
  if (h) {
    try {
      let perm = await h.queryPermission({ mode: 'read' });
      if (perm !== 'granted') perm = await h.requestPermission({ mode: 'read' });
      if (perm === 'granted') { openFile(await h.getFile(), h); return; }
    } catch (e) {
      toast('That file has moved or been deleted. Find it again with Open.');
      return;
    }
  }
  toast('Choose ' + r.name + ' again to open it');
  pick();
}
$('#recClear').addEventListener('click', async () => {
  if (await dialog('Clear the recent list?', '<p>Your PDFs aren’t touched. Markings you made stay saved and come back when you open a file again.</p>', [['', 'Cancel'], ['ok', 'Clear', 'primary']]) !== 'ok') return;
  await store.clear('recents'); await store.clear('handles'); paintRecents();
});
function ago(t) {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return m + ' min ago';
  const h = Math.round(m / 60);
  if (h < 24) return h + ' hr ago';
  const d = Math.round(h / 24);
  if (d === 1) return 'yesterday';
  if (d < 7) return d + ' days ago';
  return new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: d > 300 ? 'numeric' : undefined });
}

// ------------------------------------------------------------------ page number and zoom
viewer.addEventListener('page', e => {
  if (document.activeElement !== $('#pageIn')) $('#pageIn').value = e.detail;
  paintMarkButton();
  markThumb(e.detail);
  rememberPage();
});
viewer.addEventListener('scale', paintZoom);
viewer.addEventListener('layout', paintZoom);
function paintZoom() { $('#zoomVal').textContent = Math.round(viewer.scale * 72 / 96 * 100) + '%'; }
$('#pageIn').addEventListener('keydown', e => {
  if (e.key === 'Enter') { const n = parseInt(e.target.value, 10); if (n >= 1 && S.doc && n <= S.doc.numPages) viewer.goTo(n); else e.target.value = viewer.current; e.target.blur(); }
  if (e.key === 'Escape') { e.target.value = viewer.current; e.target.blur(); }
});
$('#pageIn').addEventListener('focus', e => e.target.select());
$('#pageIn').addEventListener('blur', e => { e.target.value = viewer.current; });
$('#bIn').addEventListener('click', () => viewer.zoom(1.15));
$('#bOut').addEventListener('click', () => viewer.zoom(1 / 1.15));
$('#zoomVal').addEventListener('click', e => menu(e.currentTarget, [
  { icon: 'width', label: 'Fit width', key: 'Ctrl+0', on: viewer.fit === 'width', action: () => { viewer.setFit('width'); prefs.fit = 'width'; savePrefs(); } },
  { icon: 'fit', label: 'Whole page', key: 'Ctrl+9', on: viewer.fit === 'page', action: () => { viewer.setFit('page'); prefs.fit = 'page'; savePrefs(); } },
  { icon: 'file', label: 'Actual size', key: 'Ctrl+1', on: viewer.fit === 'actual', action: () => viewer.setFit('actual') },
  '-',
  ...[50, 75, 100, 125, 150, 200, 300].map(z => ({ label: z + '%', action: () => { viewer.fit = 'custom'; viewer.setScale(z / 100 * 96 / 72); } })),
  '-',
  { icon: 'rotate', label: 'Rotate clockwise', key: 'Ctrl+R', action: () => viewer.rotate(90) }
]));
viewer.fit = prefs.fit || 'width';
// Ctrl + mouse wheel or touchpad pinch zooms around the pointer
$('#scroller').addEventListener('wheel', e => {
  if (!e.ctrlKey || !S.doc) return;
  e.preventDefault();
  const r = viewer.el.getBoundingClientRect();
  viewer.zoom(Math.exp(-e.deltaY * 0.0022), e.clientY - r.top);
}, { passive: false });
// two-finger pinch on a touch screen
const touches = new Map();
let pinch = null;
$('#scroller').addEventListener('pointerdown', e => { if (e.pointerType === 'touch') touches.set(e.pointerId, [e.clientX, e.clientY]); if (touches.size === 2) { const [a, b] = [...touches.values()]; pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), s: viewer.scale, y: (a[1] + b[1]) / 2 - viewer.el.getBoundingClientRect().top }; } });
$('#scroller').addEventListener('pointermove', e => {
  if (!touches.has(e.pointerId)) return;
  touches.set(e.pointerId, [e.clientX, e.clientY]);
  if (pinch && touches.size === 2) { const [a, b] = [...touches.values()]; viewer.fit = 'custom'; viewer.setScale(pinch.s * Math.hypot(a[0] - b[0], a[1] - b[1]) / pinch.d, pinch.y); }
});
const endTouch = e => { touches.delete(e.pointerId); if (touches.size < 2) pinch = null; };
$('#scroller').addEventListener('pointerup', endTouch);
$('#scroller').addEventListener('pointercancel', endTouch);

// While selecting text, the end-of-content block covers the page, so dragging between lines doesn't jump the selection
$('#scroller').addEventListener('mousedown', e => {
  const tl = e.target.closest('.textLayer');
  if (!tl || e.button !== 0) return;
  // start a fresh selection rather than dragging the old one away
  const s = window.getSelection();
  if (!e.shiftKey && s && !s.isCollapsed) s.removeAllRanges();
  tl.classList.add('selecting');
});
$('#scroller').addEventListener('dragstart', e => { if (e.target.nodeType === 3 || e.target.closest?.('.textLayer')) e.preventDefault(); });
document.addEventListener('mouseup', () => $$('.textLayer.selecting').forEach(t => t.classList.remove('selecting')));

// ------------------------------------------------------------------ tools, colours, undo
$$('.tool').forEach(b => b.addEventListener('click', () => setTool(b.dataset.tool)));
function setTool(t) {
  marks.setTool(t);
  $$('.tool').forEach(b => b.classList.toggle('on', b.dataset.tool === t));
  paintColorButton();
}
setTool('select');
function paintColorButton() {
  const t = marks.tool, c = t === 'pen' ? marks.style.pen : t === 'text' ? marks.style.text : marks.style.hl;
  $('#bColor i').style.background = c;
  $('#bColor').hidden = !['highlight', 'pen', 'text'].includes(t);
}
const HL = ['#ffd84d', '#8ef0b5', '#ffa8d6', '#8cc8ff', '#ffb86b'];
const INK = ['#1d2b26', '#d93a3a', '#2563eb', '#2e8b62', '#7c3aed', '#ffffff'];
$('#bColor').addEventListener('click', e => {
  const t = marks.tool;
  const colors = t === 'highlight' ? HL : INK;
  const cur = t === 'pen' ? marks.style.pen : t === 'text' ? marks.style.text : marks.style.hl;
  let extra = '';
  if (t === 'pen') extra = `<label class="pop-row">Thickness <input type="range" min="0.5" max="8" step="0.5" value="${marks.style.penWidth}" id="pw"><span id="pwv">${marks.style.penWidth}</span></label>`;
  if (t === 'text') extra = `<label class="pop-row">Size <input type="range" min="6" max="36" step="1" value="${marks.style.textSize}" id="ts"><span id="tsv">${marks.style.textSize} pt</span></label>`;
  pop(e.currentTarget, `<div class="sw">${colors.map(c => `<button class="swatch${c === cur ? ' on' : ''}" data-c="${c}" style="background:${c}" aria-label="Colour ${c}"></button>`).join('')}</div>${extra}`, p => {
    $$('.swatch', p).forEach(s => s.addEventListener('click', () => {
      const c = s.dataset.c;
      if (t === 'pen') prefs.pen = marks.style.pen = c; else if (t === 'text') prefs.textColor = marks.style.text = c; else prefs.hl = marks.style.hl = c;
      savePrefs(); paintColorButton();
      $$('.swatch', p).forEach(x => x.classList.toggle('on', x === s));
    }));
    const pw = $('#pw', p); if (pw) pw.addEventListener('input', () => { prefs.penWidth = marks.style.penWidth = +pw.value; $('#pwv', p).textContent = pw.value; savePrefs(); });
    const ts = $('#ts', p); if (ts) ts.addEventListener('input', () => { prefs.textSize = marks.style.textSize = +ts.value; $('#tsv', p).textContent = ts.value + ' pt'; savePrefs(); });
  });
});
function pop(anchor, html, onOpen) {
  closePop();
  const p = document.createElement('div');
  p.className = 'pop';
  p.innerHTML = html;
  document.body.append(p);
  const r = anchor.getBoundingClientRect();
  p.style.left = Math.max(8, Math.min(innerWidth - p.offsetWidth - 8, r.left + r.width / 2 - p.offsetWidth / 2)) + 'px';
  p.style.top = (r.bottom + 6) + 'px';
  onOpen && onOpen(p);
}
function closePop() { $$('.pop').forEach(p => p.remove()); }
$('#bUndo').addEventListener('click', () => { if (!marks.undo()) toast('Nothing to undo'); });
$('#bRedo').addEventListener('click', () => { if (!marks.redo()) toast('Nothing to redo'); });
marks.addEventListener('change', e => {
  $('#bUndo').disabled = !marks.undoStack.length;
  $('#bRedo').disabled = !marks.redoStack.length;
  if (!e.detail.quiet) saveSoon();
  paintMarks();
});
const saveSoon = debounce(saveNow, 500);
async function saveNow() {
  if (!S.fp) return;
  if (marks.items.length) await store.put('annots', S.fp, marks.items);
  else await store.del('annots', S.fp);
}

// ------------------------------------------------------------------ night reading, theme, side panel, full screen
$('#bNight').addEventListener('click', toggleNight);
function toggleNight() {
  prefs.night = !prefs.night; savePrefs();
  document.body.classList.toggle('night', prefs.night);
  $('#bNight').innerHTML = icon(prefs.night ? 'sun' : 'moon');
  toast(prefs.night ? 'Night reading on' : 'Night reading off', 1400);
}
$('#bNight').innerHTML = icon(prefs.night ? 'sun' : 'moon');
function applyTheme() {
  const t = prefs.theme;
  document.documentElement.dataset.theme = t === 'system' ? '' : t;
}
$('#bSide').addEventListener('click', toggleSide);
function toggleSide() { prefs.sidebar = !prefs.sidebar; savePrefs(); document.body.classList.toggle('no-side', !prefs.sidebar); }
function fullScreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen().then(() => toast('Press Esc to leave full screen', 2000)).catch(() => { });
}
document.addEventListener('fullscreenchange', () => document.body.classList.toggle('full', !!document.fullscreenElement));

// ------------------------------------------------------------------ side panel: pages, contents, bookmarks, results
$$('.side-tabs button').forEach(b => b.addEventListener('click', () => setTab(b.dataset.tab)));
function setTab(t) {
  S.tab = t;
  $$('.side-tabs button').forEach(b => { b.classList.toggle('on', b.dataset.tab === t); b.setAttribute('aria-selected', b.dataset.tab === t); });
  $$('.pane').forEach(p => p.hidden = p.dataset.pane !== t);
  if (t === 'thumbs') markThumb(viewer.current);
}
let thumbIO = null;
function buildThumbs() {
  const box = $('#thumbs');
  box.innerHTML = '';
  thumbIO?.disconnect();
  thumbIO = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { drawThumb(e.target); thumbIO.unobserve(e.target); } }), { root: $('.side-body'), rootMargin: '300px 0px' });
  const p1 = viewer.pages[0];
  for (const p of viewer.pages) {
    const b = document.createElement('button');
    b.className = 'th';
    b.dataset.n = p.n;
    b.innerHTML = `<span class="th-img" style="aspect-ratio:${p.w}/${p.h}"></span><span class="th-n">${p.n}</span>`;
    b.addEventListener('click', () => viewer.goTo(p.n));
    box.append(b);
    thumbIO.observe(b);
  }
  markThumb(viewer.current);
}
async function drawThumb(b) {
  const doc = S.doc;
  try {
    const pg = await doc.getPage(+b.dataset.n);
    const v = pg.getViewport({ scale: 1 }), vp = pg.getViewport({ scale: 220 / v.width });
    const c = document.createElement('canvas');
    c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
    await pg.render({ canvasContext: c.getContext('2d', { alpha: false }), viewport: vp }).promise;
    if (S.doc !== doc) return;
    const img = $('.th-img', b);
    img.style.aspectRatio = v.width + '/' + v.height;
    img.innerHTML = '';
    img.append(c);
  } catch (e) { }
}
function markThumb(n) {
  $$('.th.on').forEach(x => x.classList.remove('on'));
  const b = $(`.th[data-n="${n}"]`);
  if (b) { b.classList.add('on'); if (S.tab === 'thumbs' && prefs.sidebar) b.scrollIntoView({ block: 'nearest' }); }
}
async function buildOutline() {
  const box = $('#outline');
  box.innerHTML = '';
  let ol = null;
  try { ol = await S.doc.getOutline(); } catch (e) { }
  S.outline = ol;
  if (!ol || !ol.length) { box.innerHTML = '<p class="empty">This PDF has no table of contents.</p>'; return; }
  const add = (items, parent, depth) => {
    for (const it of items) {
      const row = document.createElement('div');
      row.className = 'ol';
      const kids = it.items && it.items.length;
      row.innerHTML = `${kids ? `<button class="ol-tw" aria-label="Expand">${icon('chevron')}</button>` : '<span class="ol-tw"></span>'}<button class="ol-t" style="padding-left:${depth * 14}px">${esc(it.title || '(untitled)')}</button>`;
      const sub = document.createElement('div');
      sub.className = 'ol-kids';
      sub.hidden = depth > 0;
      if (kids) {
        const tw = $('.ol-tw', row);
        if (depth === 0) tw.classList.add('open');
        tw.addEventListener('click', () => { sub.hidden = !sub.hidden; tw.classList.toggle('open', !sub.hidden); });
        add(it.items, sub, depth + 1);
      }
      $('.ol-t', row).addEventListener('click', () => { if (it.dest) viewer.goToDest(it.dest); else if (it.url) window.open(it.url, '_blank', 'noopener'); });
      parent.append(row, sub);
    }
  };
  add(ol, box, 0);
}

// bookmarks of your own, plus a list of every marking
$('#bMark').addEventListener('click', toggleBookmark);
function toggleBookmark() {
  if (!S.doc) return;
  const n = viewer.current, i = S.bookmarks.findIndex(b => b.page === n);
  if (i >= 0) { S.bookmarks.splice(i, 1); toast('Bookmark removed', 1400); }
  else { S.bookmarks.push({ page: n, at: Date.now() }); S.bookmarks.sort((a, b) => a.page - b.page); toast('Page ' + n + ' bookmarked', 1400); }
  store.put('marks', S.fp, S.bookmarks);
  paintMarkButton(); paintMarks();
}
function paintMarkButton() {
  const on = S.bookmarks.some(b => b.page === viewer.current);
  $('#bMark').classList.toggle('on', on);
  $('#bMark').title = on ? 'Remove bookmark (Ctrl+D)' : 'Bookmark this page (Ctrl+D)';
}
function paintMarks() {
  const box = $('#marks');
  if (!S.doc) { box.innerHTML = ''; return; }
  let h = '<h4>Bookmarks</h4>';
  if (!S.bookmarks.length) h += '<p class="empty">Press Ctrl+D, or the bookmark button, to keep your place on a page.</p>';
  else h += S.bookmarks.map(b => `<div class="bm"><button class="bm-go" data-p="${b.page}">${icon('bookmark')}<span>Page ${b.page}</span></button><button class="ib sm bm-x" data-p="${b.page}" aria-label="Remove">${icon('close')}</button></div>`).join('');
  const kinds = { hl: 'Highlight', pen: 'Drawing', text: 'Text' };
  h += '<h4>Markings</h4>';
  if (!marks.items.length) h += '<p class="empty">Highlights, drawings and text you add show up here.</p>';
  else h += marks.items.slice().sort((a, b) => a.page - b.page).map(a => `<button class="mk" data-p="${a.page}" data-id="${a.id}"><i style="background:${a.color}"></i><span>${kinds[a.type]}${a.type === 'text' ? ': ' + esc(a.text.slice(0, 40)) : ''}</span><small>p. ${a.page}</small></button>`).join('')
    + '<button class="btn ghost sm wide" id="clearMarks">Remove all markings</button>';
  box.innerHTML = h;
  $$('.bm-go', box).forEach(b => b.addEventListener('click', () => viewer.goTo(+b.dataset.p)));
  $$('.bm-x', box).forEach(b => b.addEventListener('click', () => { S.bookmarks = S.bookmarks.filter(x => x.page !== +b.dataset.p); store.put('marks', S.fp, S.bookmarks); paintMarkButton(); paintMarks(); }));
  $$('.mk', box).forEach(b => b.addEventListener('click', () => {
    const a = marks.items.find(x => x.id === b.dataset.id);
    if (!a) return;
    const pt = a.type === 'hl' ? [a.rects[0][0], a.rects[0][3]] : a.type === 'pen' ? a.pts[0] : a.at;
    viewer.goToPoint(a.page, pt[0], pt[1]);
  }));
  const cm = $('#clearMarks', box);
  if (cm) cm.addEventListener('click', async () => { if (await dialog('Remove all markings?', '<p>Every highlight, drawing and text box in this PDF is removed. You can undo this.</p>', [['', 'Cancel'], ['ok', 'Remove all', 'danger']]) === 'ok') marks.clearAll(); });
}

// ------------------------------------------------------------------ find
let searchIndex = null, hits = [], hitAt = -1, matchCase = false;
$('#bFind').addEventListener('click', () => startFind());
function startFind() {
  if (!S.doc) return;
  $('#find').hidden = false;
  const i = $('#findIn');
  const sel = window.getSelection().toString().trim();
  if (sel && sel.length < 80) i.value = sel;
  i.focus(); i.select();
  if (i.value) runFind();
}
function stopFind() {
  $('#find').hidden = true;
  hits = []; hitAt = -1;
  clearHighlights();
  $('#findCount').textContent = '';
}
$('#findClose').addEventListener('click', stopFind);
$('#findCase').addEventListener('click', () => { matchCase = !matchCase; $('#findCase').classList.toggle('on', matchCase); runFind(); });
$('#findIn').addEventListener('input', debounce(runFind, 220));
$('#findIn').addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
  if (e.key === 'Escape') { e.preventDefault(); stopFind(); viewer.el.focus(); }
});
$('#findNext').addEventListener('click', () => step(1));
$('#findPrev').addEventListener('click', () => step(-1));

async function index() {
  if (searchIndex) return searchIndex;
  const doc = S.doc, out = [];
  for (let n = 1; n <= doc.numPages; n++) {
    if (S.doc !== doc) return [];
    const p = viewer.pages[n - 1];
    let tc = p && p.text;
    if (!tc) { try { tc = await (await doc.getPage(n)).getTextContent(); if (p) p.text = tc; } catch (e) { tc = { items: [] }; } }
    let text = '';
    const starts = [];
    for (const it of tc.items) {
      if (it.str === undefined) continue;
      starts.push(text.length);
      text += it.str + (it.hasEOL ? '\n' : '');
    }
    out.push({ text, starts });
    if (n % 40 === 0) $('#findCount').textContent = 'Reading… ' + Math.round(n / doc.numPages * 100) + '%';
  }
  return (searchIndex = out);
}
let findSeq = 0;
async function runFind() {
  const q = $('#findIn').value.trim(), my = ++findSeq;
  clearHighlights();
  hits = []; hitAt = -1;
  if (!q || !S.doc) { $('#findCount').textContent = ''; $('#results').innerHTML = ''; return; }
  const idx = await index();
  if (my !== findSeq) return;
  const norm = s => (matchCase ? s : s.toLowerCase()).replace(/\s/g, ' ');
  const needle = norm(q).replace(/\s+/g, ' ');
  idx.forEach((pg, i) => {
    const hay = norm(pg.text);
    let at = hay.indexOf(needle);
    while (at >= 0 && hits.length < 5000) {
      hits.push({ page: i + 1, start: at, end: at + needle.length });
      at = hay.indexOf(needle, at + Math.max(1, needle.length));
    }
  });
  $('#findCount').textContent = hits.length ? '' : 'No matches';
  paintResults(q, idx);
  if (hits.length) {
    const first = hits.findIndex(h => h.page >= viewer.current);
    goHit(first >= 0 ? first : 0);
  }
}
function paintResults(q, idx) {
  const box = $('#results');
  if (!hits.length) { box.innerHTML = `<p class="empty">No matches for “${esc(q)}”.</p>`; return; }
  box.innerHTML = `<h4>${hits.length >= 5000 ? '5,000+' : hits.length.toLocaleString()} matches</h4>` + hits.slice(0, 400).map((h, i) => {
    const t = idx[h.page - 1].text, a = Math.max(0, h.start - 36), b = Math.min(t.length, h.end + 46);
    return `<button class="res" data-i="${i}"><small>Page ${h.page}</small><span>${a > 0 ? '…' : ''}${esc(t.slice(a, h.start))}<mark>${esc(t.slice(h.start, h.end))}</mark>${esc(t.slice(h.end, b))}${b < t.length ? '…' : ''}</span></button>`;
  }).join('');
  $$('.res', box).forEach(b => b.addEventListener('click', () => goHit(+b.dataset.i)));
}
function step(d) { if (!hits.length) return; goHit((hitAt + d + hits.length) % hits.length); }
function goHit(i) {
  hitAt = i;
  const h = hits[i];
  $('#findCount').textContent = (i + 1) + ' of ' + (hits.length >= 5000 ? '5,000+' : hits.length);
  $$('.res.on').forEach(x => x.classList.remove('on'));
  const rb = $(`.res[data-i="${i}"]`); if (rb) { rb.classList.add('on'); rb.scrollIntoView({ block: 'nearest' }); }
  if (viewer.current !== h.page || !markHits(viewer.pages[h.page - 1], true)) viewer.goTo(h.page);
  const p = viewer.pages[h.page - 1];
  if (p && p.textKey) markHits(p, true);
}
viewer.addEventListener('text', e => { if (hits.length) markHits(e.detail, true); });
function clearHighlights() {
  $$('.textLayer mark').forEach(m => { const parent = m.parentNode; if (parent && parent.dataset.orig != null) { parent.textContent = parent.dataset.orig; delete parent.dataset.orig; } });
}
/** Marks this page's matches in its text layer; scrolls to the current one. */
function markHits(p, scroll) {
  if (!p || !p.textLayer || !searchIndex) return false;
  const divs = p.textLayer.textDivs, strs = p.textLayer.textContentItemsStr, starts = searchIndex[p.n - 1].starts;
  for (const d of divs) if (d.dataset.orig != null) { d.textContent = d.dataset.orig; delete d.dataset.orig; }
  const mine = hits.map((h, i) => [h, i]).filter(([h]) => h.page === p.n);
  if (!mine.length) return false;
  const parts = new Map();
  for (const [h, i] of mine) {
    for (let k = 0; k < starts.length; k++) {
      const s = starts[k], e = s + (strs[k] || '').length;
      if (e <= h.start || s >= h.end) continue;
      if (!parts.has(k)) parts.set(k, []);
      parts.get(k).push([Math.max(0, h.start - s), Math.min(e, h.end) - s, i === hitAt]);
    }
  }
  let cur = null;
  for (const [k, list] of parts) {
    const d = divs[k], str = strs[k];
    if (!d) continue;
    d.dataset.orig = str;
    list.sort((a, b) => a[0] - b[0]);
    let html = '', at = 0;
    for (const [a, b, on] of list) { if (a < at) continue; html += esc(str.slice(at, a)) + `<mark class="${on ? 'cur' : ''}">${esc(str.slice(a, b))}</mark>`; at = b; }
    d.innerHTML = html + esc(str.slice(at));
    if (list.some(x => x[2])) cur = cur || d.querySelector('mark.cur');
  }
  if (scroll && cur) {
    const r = cur.getBoundingClientRect(), vr = viewer.el.getBoundingClientRect();
    if (r.top < vr.top + 60 || r.bottom > vr.bottom - 40) viewer.el.scrollTop += r.top - vr.top - vr.height / 3;
    if (r.left < vr.left || r.right > vr.right) viewer.el.scrollLeft += r.left - vr.left - vr.width / 3;
  }
  return !!cur;
}

// ------------------------------------------------------------------ saving, printing, details
$('#bSave').addEventListener('click', saveCopy);
async function saveCopy() {
  if (!S.doc) return;
  marks.finishText();
  const base = S.name.replace(/\.pdf$/i, '');
  if (!marks.items.length) {
    const v = await dialog('No markings yet', '<p>There’s nothing to add to this PDF. Save a plain copy of it instead?</p>', [['', 'Cancel'], ['ok', 'Save a copy', 'primary']]);
    if (v !== 'ok') return;
    return writeFile(base + ' (copy).pdf', S.bytes);
  }
  status('Saving a copy with your markings…');
  try {
    const out = await exportMarked(S.bytes.slice(), marks.items, S.doc, (n, t) => status(`Saving page ${n} of ${t}…`));
    status('');
    if (out.flattened) toast('This PDF is locked, so the copy is saved as page images with your markings', 4200);
    await writeFile(base + ' (marked).pdf', out.bytes);
  } catch (e) {
    status('');
    console.warn(e);
    dialog('Couldn’t save the copy', '<p>Something in this PDF stopped Inkleaf from writing a copy. Your markings are still kept in Inkleaf.</p>');
  }
}
async function writeFile(name, bytes) {
  const blob = new Blob([bytes], { type: 'application/pdf' });
  if (window.showSaveFilePicker) {
    try {
      const h = await showSaveFilePicker({ suggestedName: name, types: [{ description: 'PDF document', accept: { 'application/pdf': ['.pdf'] } }] });
      const w = await h.createWritable();
      await w.write(blob); await w.close();
      toast('Saved ' + h.name);
      return true;
    } catch (e) {
      if (e.name === 'AbortError') return false;
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast('Saved to your Downloads folder');
  return true;
}

async function printDoc() {
  if (!S.doc) return;
  marks.finishText();
  let bytes = S.bytes;
  if (marks.items.length) {
    const v = await dialog('Print with your markings?', '<p>Include the highlights, drawings and text you added?</p>', [['', 'Cancel'], ['plain', 'Print without'], ['with', 'Print with markings', 'primary']]);
    if (!v) return;
    if (v === 'with') { status('Preparing…'); try { bytes = (await exportMarked(S.bytes.slice(), marks.items, S.doc)).bytes; } catch (e) { } status(''); }
  }
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
  const f = document.createElement('iframe');
  f.className = 'print-frame';
  f.src = url;
  document.body.append(f);
  f.onload = () => {
    setTimeout(() => {
      try { f.contentWindow.focus(); f.contentWindow.print(); } catch (e) { window.open(url, '_blank'); }
      setTimeout(() => { f.remove(); URL.revokeObjectURL(url); }, 60000);
    }, 400);
  };
}

async function details() {
  if (!S.doc) return;
  let info = {};
  try { info = (await S.doc.getMetadata()).info || {}; } catch (e) { }
  const p1 = viewer.pages[0], mm = x => Math.round(x / 72 * 25.4);
  const d = s => { if (!s) return ''; const m = /D:(\d{4})(\d{2})?(\d{2})?/.exec(s); return m ? new Date(+m[1], (+m[2] || 1) - 1, +m[3] || 1).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }) : s; };
  const rows = [['File', S.name], ['Size', fmtSize(S.size)], ['Pages', S.doc.numPages], ['Page size', p1 ? `${mm(p1.w)} × ${mm(p1.h)} mm` : ''],
    ['Title', info.Title], ['Author', info.Author], ['Subject', info.Subject], ['Created', d(info.CreationDate)], ['Modified', d(info.ModDate)],
    ['Made with', [info.Creator, info.Producer].filter(Boolean).join(' · ')], ['PDF version', info.PDFFormatVersion], ['Locked', info.IsEncrypted ? 'Yes' : 'No']];
  dialog('Document details', `<table class="props">${rows.filter(r => r[1] !== undefined && r[1] !== '').map(r => `<tr><th>${r[0]}</th><td>${esc(r[1])}</td></tr>`).join('')}</table>`);
}
function fmtSize(b) { return b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB'; }

function shortcuts() {
  const k = [['Open a PDF', 'Ctrl+O'], ['Save a copy with markings', 'Ctrl+S'], ['Print', 'Ctrl+P'], ['Find', 'Ctrl+F'], ['Go to page', 'Ctrl+G'], ['Bookmark page', 'Ctrl+D'],
    ['Zoom in / out', 'Ctrl + plus / minus, Ctrl + wheel'], ['Fit width / whole page / actual size', 'Ctrl+0 / Ctrl+9 / Ctrl+1'], ['Rotate', 'Ctrl+R'],
    ['Next / previous page', 'PgDn / PgUp, → / ←'], ['First / last page', 'Home / End'], ['Select, hand, highlighter, pen, text, eraser', 'V, Space (hold), H, P, T, E'],
    ['Undo / redo', 'Ctrl+Z / Ctrl+Y'], ['Night reading', 'Ctrl+Shift+N'], ['Side panel', 'F4'], ['Full screen', 'F11'], ['Close the PDF', 'Ctrl+W']];
  dialog('Keyboard shortcuts', `<table class="props keys">${k.map(r => `<tr><th>${r[0]}</th><td><kbd>${esc(r[1])}</kbd></td></tr>`).join('')}</table>`);
}
function about() {
  dialog('About Inkleaf', `<div class="about"><div class="hero-mark sm"></div><p><b>Inkleaf ${VERSION}</b><br>A fast, private PDF reader.</p>
    <p><b>Private by design.</b> Inkleaf opens files right here on your PC. It has no account, no ads and no tracking, and never uploads your documents. Your recent files, markings and bookmarks are stored only on this PC.</p>
    <p class="muted">PDF display uses PDF.js (Mozilla, Apache License 2.0). Saving markings uses pdf-lib (MIT License).</p></div>`);
}
function settings() {
  const t = prefs.theme;
  dialog('Settings', `<div class="set">
    <label>Appearance <select id="sTheme" class="field"><option value="system"${t === 'system' ? ' selected' : ''}>Match Windows</option><option value="light"${t === 'light' ? ' selected' : ''}>Light</option><option value="dark"${t === 'dark' ? ' selected' : ''}>Dark</option></select></label>
    <label>Open PDFs at <select id="sFit" class="field"><option value="width"${prefs.fit === 'width' ? ' selected' : ''}>Fit width</option><option value="page"${prefs.fit === 'page' ? ' selected' : ''}>Whole page</option></select></label>
    <p class="muted">To open PDFs with Inkleaf when you double-click them: right-click a PDF in File Explorer › Open with › Choose another app › Inkleaf, and tick “Always”.</p>
    <button type="button" class="btn ghost" id="sForget">Forget recent files, markings and bookmarks</button></div>`, [['ok', 'Done', 'primary']], f => {
    $('#sTheme', f).addEventListener('change', e => { prefs.theme = e.target.value; savePrefs(); applyTheme(); });
    $('#sFit', f).addEventListener('change', e => { prefs.fit = e.target.value; savePrefs(); });
    $('#sForget', f).addEventListener('click', async () => {
      $('#dlg').close();
      if (await dialog('Forget everything?', '<p>Inkleaf forgets your recent files, and removes all markings and bookmarks it has kept. Your PDF files themselves aren’t touched.</p>', [['', 'Cancel'], ['ok', 'Forget everything', 'danger']]) !== 'ok') return;
      for (const s of ['recents', 'annots', 'marks', 'handles']) await store.clear(s);
      if (S.doc) { marks.load([]); S.bookmarks = []; paintMarkButton(); paintMarks(); }
      paintRecents();
      toast('Inkleaf has forgotten everything');
    });
  });
}
function goToPage() {
  if (!S.doc) return;
  dialog('Go to page', `<input id="gp" class="field" inputmode="numeric" placeholder="1 to ${S.doc.numPages}" aria-label="Page number">`, [['', 'Cancel'], ['ok', 'Go', 'primary']], f => setTimeout(() => $('#gp', f).focus(), 30))
    .then(v => { const n = parseInt($('#gp')?.value, 10); if (v === 'ok' && n >= 1 && n <= S.doc.numPages) viewer.goTo(n); });
}
function moreMenu(btn) {
  menu(btn, [
    S.doc && { icon: 'print', label: 'Print', key: 'Ctrl+P', action: printDoc },
    S.doc && { icon: 'save', label: 'Save a copy without markings', action: () => writeFile(S.name.replace(/\.pdf$/i, '') + ' (copy).pdf', S.bytes) },
    S.doc && { icon: 'rotate', label: 'Rotate clockwise', key: 'Ctrl+R', action: () => viewer.rotate(90) },
    S.doc && { icon: 'full', label: 'Full screen', key: 'F11', action: fullScreen },
    S.doc && { icon: 'info', label: 'Document details', action: details },
    S.doc && '-',
    { icon: 'keyboard', label: 'Keyboard shortcuts', action: shortcuts },
    { icon: 'leaf', label: 'Settings', action: settings },
    { icon: 'shield', label: 'About and privacy', action: about },
    S.doc && '-',
    S.doc && { icon: 'close', label: 'Close PDF', key: 'Ctrl+W', action: () => closeDoc() }
  ]);
}
$('#bMore').addEventListener('click', e => moreMenu(e.currentTarget));
$('#bMore2').addEventListener('click', e => moreMenu(e.currentTarget));

function status(t) { const s = $('#status'); s.textContent = t; s.classList.toggle('on', !!t); }

// ------------------------------------------------------------------ keyboard
let spaceHeld = false, toolBefore = null;
document.addEventListener('keydown', e => {
  const inField = e.target.matches('input, textarea, select, [contenteditable]');
  const ctrl = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
  if ($('#dlg').open) return;
  if (ctrl && k === 'o') { e.preventDefault(); pick(); return; }
  if (!S.doc) return;
  if (ctrl && k === 's') { e.preventDefault(); saveCopy(); return; }
  if (ctrl && k === 'p') { e.preventDefault(); printDoc(); return; }
  if (ctrl && k === 'f') { e.preventDefault(); startFind(); return; }
  if (ctrl && k === 'g') { e.preventDefault(); goToPage(); return; }
  if (ctrl && k === 'd') { e.preventDefault(); toggleBookmark(); return; }
  if (ctrl && k === 'w') { e.preventDefault(); closeDoc(); return; }
  if (ctrl && k === 'r') { e.preventDefault(); viewer.rotate(e.shiftKey ? -90 : 90); return; }
  if (ctrl && e.shiftKey && k === 'n') { e.preventDefault(); toggleNight(); return; }
  if (ctrl && (k === '=' || k === '+')) { e.preventDefault(); viewer.zoom(1.15); return; }
  if (ctrl && (k === '-' || k === '_')) { e.preventDefault(); viewer.zoom(1 / 1.15); return; }
  if (ctrl && k === '0') { e.preventDefault(); viewer.setFit('width'); return; }
  if (ctrl && k === '9') { e.preventDefault(); viewer.setFit('page'); return; }
  if (ctrl && k === '1') { e.preventDefault(); viewer.setFit('actual'); return; }
  if (inField) return;
  if (ctrl && k === 'z' && !e.shiftKey) { e.preventDefault(); marks.undo(); return; }
  if (ctrl && (k === 'y' || (k === 'z' && e.shiftKey))) { e.preventDefault(); marks.redo(); return; }
  if (e.key === 'F4') { e.preventDefault(); toggleSide(); return; }
  if (e.key === 'F11') { e.preventDefault(); fullScreen(); return; }
  if (ctrl || e.altKey) return;
  const tools = { v: 'select', h: 'highlight', p: 'pen', t: 'text', e: 'eraser' };
  if (tools[k]) { setTool(tools[k]); return; }
  if (e.key === ' ' && !spaceHeld) { spaceHeld = true; toolBefore = marks.tool; setTool('hand'); e.preventDefault(); return; }
  if (e.key === 'Escape') { if (!$('#find').hidden) stopFind(); else if (marks.tool !== 'select') setTool('select'); return; }
  const pageStep = d => { viewer.goTo(viewer.current + d); };
  if (e.key === 'ArrowRight' && viewer.el.scrollWidth <= viewer.el.clientWidth) { e.preventDefault(); pageStep(1); }
  if (e.key === 'ArrowLeft' && viewer.el.scrollWidth <= viewer.el.clientWidth) { e.preventDefault(); pageStep(-1); }
  if (e.key === 'Home') { e.preventDefault(); viewer.goTo(1); }
  if (e.key === 'End') { e.preventDefault(); viewer.goTo(S.doc.numPages); }
});
document.addEventListener('keyup', e => { if (e.key === ' ' && spaceHeld) { spaceHeld = false; setTool(toolBefore || 'select'); } });
addEventListener('beforeunload', () => { saveNow(); rememberPage(); });

// ------------------------------------------------------------------ works offline, and updates itself
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => { });
}
