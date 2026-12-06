// Markings: highlighter (over text, or a box anywhere), pen, text boxes and an eraser, with undo.
// Positions are kept in the PDF's own coordinates, so they stay put at any zoom or rotation and save exactly.
const NS = 'http://www.w3.org/2000/svg';
let seq = 0;
const uid = () => Date.now().toString(36) + (seq++).toString(36);

export class Markings extends EventTarget {
  constructor(viewer) {
    super();
    this.v = viewer;
    this.items = [];
    this.undoStack = [];
    this.redoStack = [];
    this.tool = 'select';
    this.style = { hl: '#ffd84d', pen: '#1d2b26', penWidth: 2, text: '#1d2b26', textSize: 12 };
    this.drag = null;
    this.editing = null;
    viewer.addEventListener('rendered', e => this.draw(e.detail));
    viewer.addEventListener('rotate', () => this.redrawAll());
    viewer.addEventListener('layout', () => this.positionEditor());
    const el = viewer.inner;
    el.addEventListener('pointerdown', e => this.down(e));
    el.addEventListener('pointermove', e => this.move(e));
    el.addEventListener('pointerup', e => this.up(e));
    el.addEventListener('pointercancel', e => this.cancel(e));
    document.addEventListener('mouseup', e => { if (this.tool === 'highlight') setTimeout(() => this.fromSelection(), 0); });
  }

  load(list) { this.items = Array.isArray(list) ? list : []; this.undoStack = []; this.redoStack = []; this.redrawAll(); this.changed(true); }
  setTool(t) {
    this.finishText();
    this.tool = t;
    const c = this.v.inner.classList;
    for (const x of [...c]) if (x.startsWith('tool-')) c.remove(x);
    c.add('tool-' + t);
    if (t !== 'select' && t !== 'highlight') window.getSelection()?.removeAllRanges();
    this.dispatchEvent(new Event('tool'));
  }
  forPage(n) { return this.items.filter(a => a.page === n); }
  count() { return this.items.length; }

  // ------------------------------------------------------------------ coordinates
  toPdf(p, cx, cy) {
    const r = p.el.getBoundingClientRect(), v = this.v.vp1(p);
    return v.convertToPdfPoint((cx - r.left) / r.width * v.width, (cy - r.top) / r.height * v.height);
  }
  pageOf(target) { const el = target.closest && target.closest('.page'); return el ? this.v.pages[+el.dataset.n - 1] : null; }

  // ------------------------------------------------------------------ drawing
  svgFor(p) {
    let s = p.el.querySelector('svg.ann');
    const v = this.v.vp1(p);
    if (!v) return null;
    if (!s) { s = document.createElementNS(NS, 'svg'); s.setAttribute('class', 'ann'); p.el.append(s); }
    s.setAttribute('viewBox', `0 0 ${v.width} ${v.height}`);
    s.setAttribute('preserveAspectRatio', 'none');
    return s;
  }
  redrawAll() { for (const p of this.v.pages) if (p.page) this.draw(p); }
  draw(p) {
    const s = this.svgFor(p);
    if (!s) return;
    s.innerHTML = '';
    const v = this.v.vp1(p);
    for (const a of this.forPage(p.n)) s.append(this.shape(a, v));
  }
  shape(a, v) {
    const g = document.createElementNS(NS, 'g');
    g.dataset.id = a.id;
    if (a.type === 'hl') {
      g.setAttribute('class', 'hl');
      for (const r of a.rects) {
        const [x1, y1, x2, y2] = v.convertToViewportRectangle(r);
        const e = document.createElementNS(NS, 'rect');
        e.setAttribute('x', Math.min(x1, x2)); e.setAttribute('y', Math.min(y1, y2));
        e.setAttribute('width', Math.abs(x2 - x1)); e.setAttribute('height', Math.abs(y2 - y1));
        e.setAttribute('fill', a.color);
        g.append(e);
      }
    } else if (a.type === 'pen') {
      g.setAttribute('class', 'ink');
      const e = document.createElementNS(NS, 'path');
      e.setAttribute('d', pathD(a.pts.map(q => v.convertToViewportPoint(q[0], q[1]))));
      e.setAttribute('stroke', a.color); e.setAttribute('stroke-width', a.width);
      e.setAttribute('fill', 'none'); e.setAttribute('stroke-linecap', 'round'); e.setAttribute('stroke-linejoin', 'round');
      g.append(e);
    } else if (a.type === 'text') {
      g.setAttribute('class', 'tx');
      const [x, y] = v.convertToViewportPoint(a.at[0], a.at[1]);
      const t = document.createElementNS(NS, 'text');
      t.setAttribute('x', x); t.setAttribute('font-size', a.size); t.setAttribute('fill', a.color);
      t.setAttribute('font-family', 'Helvetica, Arial, sans-serif');
      a.text.split('\n').forEach((line, i) => {
        const s = document.createElementNS(NS, 'tspan');
        s.setAttribute('x', x); s.setAttribute('y', y + (i * 1.25 + 0.85) * a.size);
        s.textContent = line || ' ';
        t.append(s);
      });
      if (this.v.rotation) g.setAttribute('transform', `rotate(${this.v.rotation} ${x} ${y})`);
      // a hit area for the eraser and editing
      g.append(t);
      requestAnimationFrame(() => {
        try {
          const b = t.getBBox();
          const r = document.createElementNS(NS, 'rect');
          r.setAttribute('x', b.x - 2); r.setAttribute('y', b.y - 2); r.setAttribute('width', b.width + 4); r.setAttribute('height', b.height + 4);
          r.setAttribute('class', 'hit');
          g.insertBefore(r, t);
        } catch (e) { }
      });
    }
    return g;
  }

  // ------------------------------------------------------------------ changes and undo
  add(a, record = true) { this.items.push(a); if (record) this.push({ op: 'add', a }); this.redrawPage(a.page); this.changed(); }
  remove(id, record = true) {
    const i = this.items.findIndex(x => x.id === id);
    if (i < 0) return;
    const [a] = this.items.splice(i, 1);
    if (record) this.push({ op: 'del', a });
    this.redrawPage(a.page);
    this.changed();
  }
  replace(a, b, record = true) {
    const i = this.items.findIndex(x => x.id === a.id);
    if (i < 0) return;
    this.items[i] = b;
    if (record) this.push({ op: 'edit', a, b });
    this.redrawPage(b.page);
    this.changed();
  }
  push(op) { this.undoStack.push(op); if (this.undoStack.length > 300) this.undoStack.shift(); this.redoStack = []; }
  undo() {
    this.finishText();
    const op = this.undoStack.pop();
    if (!op) return false;
    if (op.op === 'add') this.remove(op.a.id, false);
    else if (op.op === 'del') this.add(op.a, false);
    else if (op.op === 'del-many') { this.items = this.items.concat(op.list); this.redrawAll(); }
    else this.replace(op.b, op.a, false);
    this.redoStack.push(op);
    this.changed();
    return true;
  }
  redo() {
    const op = this.redoStack.pop();
    if (!op) return false;
    if (op.op === 'add') this.add(op.a, false);
    else if (op.op === 'del') this.remove(op.a.id, false);
    else if (op.op === 'del-many') { const ids = new Set(op.list.map(a => a.id)); this.items = this.items.filter(a => !ids.has(a.id)); this.redrawAll(); }
    else this.replace(op.a, op.b, false);
    this.undoStack.push(op);
    this.changed();
    return true;
  }
  clearAll() {
    this.finishText();
    if (!this.items.length) return;
    const list = this.items.slice();
    this.items = [];
    this.push({ op: 'del-many', list });
    this.redrawAll();
    this.changed();
  }
  redrawPage(n) { const p = this.v.pages[n - 1]; if (p && p.page) this.draw(p); }
  changed(quiet) { this.dispatchEvent(new CustomEvent('change', { detail: { quiet: !!quiet } })); }

  // ------------------------------------------------------------------ pointer tools
  down(e) {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const p = this.pageOf(e.target);
    if (this.tool === 'hand') { this.pan = { x: e.clientX, y: e.clientY, sx: this.v.el.scrollLeft, sy: this.v.el.scrollTop }; this.v.inner.setPointerCapture(e.pointerId); e.preventDefault(); return; }
    if (!p || !p.page) return;
    if (this.tool === 'pen') {
      e.preventDefault();
      this.v.inner.setPointerCapture(e.pointerId);
      const s = this.svgFor(p);
      const path = document.createElementNS(NS, 'path');
      path.setAttribute('stroke', this.style.pen); path.setAttribute('stroke-width', this.style.penWidth);
      path.setAttribute('fill', 'none'); path.setAttribute('stroke-linecap', 'round'); path.setAttribute('stroke-linejoin', 'round');
      s.append(path);
      this.drag = { kind: 'pen', p, pts: [this.toPdf(p, e.clientX, e.clientY)], view: [this.viewPt(p, e)], path };
    } else if (this.tool === 'highlight' && !e.target.closest('.textLayer span')) {
      e.preventDefault();
      this.v.inner.setPointerCapture(e.pointerId);
      const s = this.svgFor(p);
      const r = document.createElementNS(NS, 'rect');
      r.setAttribute('fill', this.style.hl); r.setAttribute('class', 'hl-live');
      s.append(r);
      this.drag = { kind: 'box', p, a: this.toPdf(p, e.clientX, e.clientY), v0: this.viewPt(p, e), rect: r };
    } else if (this.tool === 'text') {
      e.preventDefault();
      const hit = e.target.closest('g.tx');
      if (hit) { const a = this.items.find(x => x.id === hit.dataset.id); if (a) { this.editText(p, a); return; } }
      if (this.editing) { this.finishText(); return; }
      this.editText(p, null, this.toPdf(p, e.clientX, e.clientY));
    } else if (this.tool === 'eraser') {
      e.preventDefault();
      this.v.inner.setPointerCapture(e.pointerId);
      this.drag = { kind: 'erase' };
      this.eraseAt(e);
    }
  }
  viewPt(p, e) { const r = p.el.getBoundingClientRect(), v = this.v.vp1(p); return [(e.clientX - r.left) / r.width * v.width, (e.clientY - r.top) / r.height * v.height]; }
  move(e) {
    if (this.pan) { this.v.el.scrollLeft = this.pan.sx - (e.clientX - this.pan.x); this.v.el.scrollTop = this.pan.sy - (e.clientY - this.pan.y); return; }
    const d = this.drag;
    if (!d) return;
    if (d.kind === 'pen') {
      const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
      for (const ev of (evs.length ? evs : [e])) { d.pts.push(this.toPdf(d.p, ev.clientX, ev.clientY)); d.view.push(this.viewPt(d.p, ev)); }
      d.path.setAttribute('d', pathD(d.view));
    } else if (d.kind === 'box') {
      const [x, y] = this.viewPt(d.p, e), [x0, y0] = d.v0;
      d.rect.setAttribute('x', Math.min(x, x0)); d.rect.setAttribute('y', Math.min(y, y0));
      d.rect.setAttribute('width', Math.abs(x - x0)); d.rect.setAttribute('height', Math.abs(y - y0));
      d.b = this.toPdf(d.p, e.clientX, e.clientY);
    } else if (d.kind === 'erase') this.eraseAt(e);
  }
  up(e) {
    if (this.pan) { this.pan = null; return; }
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    if (d.kind === 'pen') {
      d.path.remove();
      if (d.pts.length > 1) this.add({ id: uid(), type: 'pen', page: d.p.n, color: this.style.pen, width: this.style.penWidth, pts: simplify(d.pts, 0.35) });
      else { const q = d.pts[0]; this.add({ id: uid(), type: 'pen', page: d.p.n, color: this.style.pen, width: this.style.penWidth, pts: [q, [q[0] + 0.1, q[1] + 0.1]] }); }
    } else if (d.kind === 'box') {
      d.rect.remove();
      if (d.b) {
        const r = [Math.min(d.a[0], d.b[0]), Math.min(d.a[1], d.b[1]), Math.max(d.a[0], d.b[0]), Math.max(d.a[1], d.b[1])];
        if (r[2] - r[0] > 2 && r[3] - r[1] > 2) this.add({ id: uid(), type: 'hl', page: d.p.n, color: this.style.hl, rects: [r] });
      }
    }
  }
  cancel() { if (this.drag && this.drag.path) this.drag.path.remove(); if (this.drag && this.drag.rect) this.drag.rect.remove(); this.drag = null; this.pan = null; }
  eraseAt(e) {
    const el = document.elementFromPoint(e.clientX, e.clientY);
    const g = el && el.closest && el.closest('svg.ann g[data-id]');
    if (g) this.remove(g.dataset.id);
  }

  /** Highlighter over text: turns the selection into highlight boxes, one per line, on each page it touches. */
  fromSelection() {
    if (this.tool !== 'highlight') return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return;
    const byPage = new Map();
    for (let i = 0; i < sel.rangeCount; i++) {
      const range = sel.getRangeAt(i);
      for (const r of range.getClientRects()) {
        if (r.width < 1 || r.height < 1) continue;
        const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        const p = el && this.pageOf(el);
        if (!p || !p.page || !this.v.inner.contains(p.el)) continue;
        const a = this.toPdf(p, r.left, r.top), b = this.toPdf(p, r.right, r.bottom);
        const box = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
        if (!byPage.has(p.n)) byPage.set(p.n, []);
        byPage.get(p.n).push(box);
      }
    }
    sel.removeAllRanges();
    for (const [n, rects] of byPage) {
      const merged = mergeRects(rects);
      if (merged.length) this.add({ id: uid(), type: 'hl', page: n, color: this.style.hl, rects: merged });
    }
  }

  // ------------------------------------------------------------------ text boxes
  editText(p, existing, at) {
    this.finishText();
    const a = existing || { id: uid(), type: 'text', page: p.n, at, text: '', size: this.style.textSize, color: this.style.text };
    const box = document.createElement('textarea');
    box.className = 'text-edit';
    box.value = a.text;
    box.spellcheck = true;
    box.setAttribute('aria-label', 'Text on the page');
    p.el.append(box);
    this.editing = { p, a, box, existing: !!existing };
    if (existing) { const g = p.el.querySelector(`svg.ann g[data-id="${a.id}"]`); if (g) g.style.display = 'none'; }
    this.positionEditor();
    const grow = () => { box.style.height = 'auto'; box.style.height = box.scrollHeight + 'px'; box.style.width = 'auto'; box.style.width = Math.max(120, Math.min(p.el.clientWidth, box.scrollWidth + 12)) + 'px'; };
    box.addEventListener('input', grow);
    box.addEventListener('keydown', ev => {
      ev.stopPropagation();
      if (ev.key === 'Escape') { ev.preventDefault(); this.finishText(!existing && !box.value.trim()); }
      if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); this.finishText(); }
    });
    box.addEventListener('blur', () => setTimeout(() => { if (this.editing && this.editing.box === box) this.finishText(); }, 120));
    setTimeout(() => { box.focus(); grow(); }, 0);
  }
  positionEditor() {
    const ed = this.editing;
    if (!ed) return;
    const v = this.v.vp1(ed.p), [x, y] = v.convertToViewportPoint(ed.a.at[0], ed.a.at[1]);
    const k = ed.p.el.clientWidth / v.width;
    ed.box.style.left = (x * k - 4) + 'px';
    ed.box.style.top = (y * k - 3) + 'px';
    ed.box.style.fontSize = (ed.a.size * k) + 'px';
    ed.box.style.color = ed.a.color;
  }
  finishText(discard) {
    const ed = this.editing;
    if (!ed) return;
    this.editing = null;
    const text = ed.box.value.replace(/\s+$/, '');
    ed.box.remove();
    if (discard) { this.redrawPage(ed.p.n); return; }
    if (ed.existing) {
      if (!text) this.remove(ed.a.id);
      else if (text !== ed.a.text) this.replace(ed.a, Object.assign({}, ed.a, { text }));
      else this.redrawPage(ed.p.n);
    } else if (text) this.add(Object.assign({}, ed.a, { text }));
  }
}

function pathD(pts) {
  if (!pts.length) return '';
  if (pts.length < 3) return 'M' + pts.map(q => q[0].toFixed(2) + ' ' + q[1].toFixed(2)).join(' L');
  let d = `M${pts[0][0].toFixed(2)} ${pts[0][1].toFixed(2)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) / 2, my = (pts[i][1] + pts[i + 1][1]) / 2;
    d += ` Q${pts[i][0].toFixed(2)} ${pts[i][1].toFixed(2)} ${mx.toFixed(2)} ${my.toFixed(2)}`;
  }
  const l = pts[pts.length - 1];
  return d + ` L${l[0].toFixed(2)} ${l[1].toFixed(2)}`;
}
export { pathD };

/** Drops points closer than `tol` (PDF points) to the previous one. */
function simplify(pts, tol) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const a = out[out.length - 1], b = pts[i];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) >= tol || i === pts.length - 1) out.push(b);
  }
  return out;
}

/** Joins selection boxes on the same line, so a highlighted sentence is one clean band per line. */
function mergeRects(rects) {
  const out = [];
  rects.sort((a, b) => b[3] - a[3] || a[0] - b[0]);
  for (const r of rects) {
    const last = out[out.length - 1];
    const h = r[3] - r[1];
    if (last && Math.abs(last[1] - r[1]) < h * 0.5 && Math.abs(last[3] - r[3]) < h * 0.5 && r[0] <= last[2] + h) {
      last[0] = Math.min(last[0], r[0]); last[2] = Math.max(last[2], r[2]);
      last[1] = Math.min(last[1], r[1]); last[3] = Math.max(last[3], r[3]);
    } else out.push(r.slice());
  }
  return out;
}
