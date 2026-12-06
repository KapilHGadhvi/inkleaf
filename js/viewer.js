// The page view: every page laid out at the right size from the start, drawn only when it's near the screen,
// with selectable text, working links, and room for your markings on top.
import * as pdfjs from '../vendor/pdfjs/pdf.min.mjs';

const BASE = new URL('../vendor/pdfjs/', import.meta.url).href;
pdfjs.GlobalWorkerOptions.workerSrc = BASE + 'pdf.worker.min.mjs';
export { pdfjs };

// All of PDF.js's character maps (needed for some Chinese, Japanese and Korean PDFs) travel as one file, read once.
let packed = null;
function cmapPack() {
  return packed || (packed = fetch(BASE + 'cmaps.bin').then(r => { if (!r.ok) throw new Error('cmaps'); return r.arrayBuffer(); }).then(buf => {
    const n = new DataView(buf).getUint32(0, true);
    const index = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n)));
    return { index, bytes: new Uint8Array(buf, 4 + n) };
  }).catch(e => { packed = null; throw e; }));
}
class PackedCMaps {
  constructor() { }
  async fetch({ name }) {
    const pack = await cmapPack(), at = pack.index[name];
    if (!at) throw new Error('Unknown character map: ' + name);
    return { cMapData: pack.bytes.slice(at[0], at[0] + at[1]), isCompressed: true };
  }
}

/** Opens PDF bytes. askPassword(reason) resolves the password, or null to give up. */
export function loadPdf(bytes, askPassword) {
  const task = pdfjs.getDocument({
    data: bytes, CMapReaderFactory: PackedCMaps, useWorkerFetch: false, standardFontDataUrl: BASE + 'standard_fonts/',
    isEvalSupported: false, enableXfa: false, disableAutoFetch: false
  });
  let cancelled = false;
  task.onPassword = (update, reason) => {
    askPassword(reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD ? 'wrong' : 'need').then(pw => {
      if (pw == null) { cancelled = true; task.destroy(); } else update(pw);
    });
  };
  return task.promise.catch(e => { if (cancelled) { const x = new Error('cancelled'); x.cancelled = true; throw x; } throw e; });
}

const GAP = 14, MAX_PIXELS = 16_000_000;

export class Viewer extends EventTarget {
  constructor(scroller) {
    super();
    this.el = scroller;
    this.inner = document.createElement('div');
    this.inner.className = 'pages';
    this.el.append(this.inner);
    this.pages = [];
    this.scale = 1;
    this.fit = 'width';
    this.rotation = 0;
    this.doc = null;
    this.current = 1;
    this.visible = new Set();
    this.io = new IntersectionObserver(es => {
      for (const e of es) {
        const p = this.pages[+e.target.dataset.n - 1];
        if (!p) continue;
        if (e.isIntersecting) this.visible.add(p); else this.visible.delete(p);
      }
      this.schedule();
    }, { root: this.el, rootMargin: '120% 0px' });
    let raf = 0;
    this.el.addEventListener('scroll', () => {
      if (raf) return;
      raf = requestAnimationFrame(() => { raf = 0; this.track(); });
    }, { passive: true });
    let lastW = 0;
    this.ro = new ResizeObserver(() => {
      const w = this.el.clientWidth;
      if (!this.doc || Math.abs(w - lastW) < 2) return;
      lastW = w;
      if (this.fit !== 'custom') this.setFit(this.fit, true);
    });
    this.ro.observe(this.el);
  }

  async open(doc) {
    this.close();
    this.doc = doc;
    const first = await doc.getPage(1);
    const v1 = first.getViewport({ scale: 1 });
    for (let n = 1; n <= doc.numPages; n++) {
      const el = document.createElement('div');
      el.className = 'page';
      el.dataset.n = n;
      el.innerHTML = '<div class="pg-canvas"></div><div class="textLayer"></div><div class="links"></div>';
      const p = { n, el, page: n === 1 ? first : null, w: v1.width, h: v1.height, rot: first.rotate, sized: n === 1, rendered: null, task: null, text: null, textLayer: null, links: false };
      this.pages.push(p);
      this.inner.append(el);
      this.io.observe(el);
    }
    this.layout();
    this.setFit(this.fit, true);
    // real sizes for every page (documents mix sizes and orientations)
    this.sizing = (async () => {
      for (const p of this.pages) {
        if (this.doc !== doc) return;
        if (p.sized) continue;
        try {
          const pg = await doc.getPage(p.n);
          const v = pg.getViewport({ scale: 1 });
          p.page = pg; p.w = v.width; p.h = v.height; p.rot = pg.rotate; p.sized = true;
        } catch (e) { p.sized = true; }
        if (p.n % 50 === 0) { this.keepPlace(() => this.layout()); await new Promise(r => setTimeout(r)); }
      }
      if (this.doc === doc) { this.keepPlace(() => this.layout()); if (this.fit !== 'custom') this.setFit(this.fit, true); }
    })();
  }

  close() {
    for (const p of this.pages) { p.task?.cancel(); p.textLayer?.cancel?.(); this.io.unobserve(p.el); }
    this.pages = [];
    this.visible.clear();
    this.inner.innerHTML = '';
    this.doc = null;
    this.rotation = 0;
    this.current = 1;
  }

  /** Viewport at scale 1 with the current rotation: the coordinate system markings are drawn in. */
  vp1(p) { return p.page ? p.page.getViewport({ scale: 1, rotation: (p.rot + this.rotation) % 360 }) : null; }
  dims(p) {
    const turned = this.rotation % 180 !== 0;
    return turned ? [p.h, p.w] : [p.w, p.h];
  }

  layout() {
    this.inner.style.setProperty('--scale-factor', this.scale);
    for (const p of this.pages) {
      const [w, h] = this.dims(p);
      p.el.style.width = Math.floor(w * this.scale) + 'px';
      p.el.style.height = Math.floor(h * this.scale) + 'px';
      p.el.dataset.rot = this.rotation;
    }
    this.dispatchEvent(new Event('layout'));
    this.schedule();
  }

  /** Runs a layout change while keeping the same spot of the same page under the top of the window. */
  keepPlace(fn, anchorY = 0) {
    const top = this.el.scrollTop + anchorY;
    const p = this.pageAt(top);
    let frac = 0, xfrac = 0.5;
    if (p) frac = (top - p.el.offsetTop) / Math.max(1, p.el.offsetHeight);
    const sw = this.el.scrollWidth - this.el.clientWidth;
    if (sw > 0) xfrac = this.el.scrollLeft / sw;
    fn();
    if (p) this.el.scrollTop = p.el.offsetTop + frac * p.el.offsetHeight - anchorY;
    const sw2 = this.el.scrollWidth - this.el.clientWidth;
    if (sw2 > 0) this.el.scrollLeft = xfrac * sw2;
  }

  pageAt(y) {
    let lo = 0, hi = this.pages.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.pages[mid].el.offsetTop <= y + GAP / 2) lo = mid; else hi = mid - 1;
    }
    return this.pages[lo];
  }

  track() {
    if (!this.pages.length) return;
    const p = this.pageAt(this.el.scrollTop + this.el.clientHeight * 0.3);
    if (p && p.n !== this.current) {
      this.current = p.n;
      this.dispatchEvent(new CustomEvent('page', { detail: p.n }));
    }
  }

  setScale(s, anchorY) {
    s = Math.max(0.1, Math.min(8, s));
    if (Math.abs(s - this.scale) < 0.001) return;
    this.keepPlace(() => { this.scale = s; this.layout(); }, anchorY ?? 0);
    this.dispatchEvent(new Event('scale'));
  }
  zoom(factor, anchorY) { this.fit = 'custom'; this.setScale(this.scale * factor, anchorY); }
  setFit(mode, quiet) {
    if (!this.pages.length) { this.fit = mode; return; }
    this.fit = mode;
    const W = this.el.clientWidth - 40, H = this.el.clientHeight - 2 * GAP;
    const p = this.pages[this.current - 1] || this.pages[0];
    let s;
    if (mode === 'width') {
      const maxW = Math.max(...this.pages.slice(0, 200).map(x => this.dims(x)[0]));
      s = Math.min(W / maxW, 4);
    } else if (mode === 'page') {
      const [w, h] = this.dims(p);
      s = Math.min(W / w, H / h);
    } else if (mode === 'actual') {
      s = 96 / 72;
    } else return;
    this.setScale(Math.max(0.1, s));
    if (!quiet) this.dispatchEvent(new Event('scale'));
  }
  rotate(delta) {
    this.keepPlace(() => {
      this.rotation = (this.rotation + delta + 360) % 360;
      for (const p of this.pages) { p.rendered = null; p.links = false; }
      this.layout();
    });
    if (this.fit !== 'custom') this.setFit(this.fit, true);
    this.dispatchEvent(new Event('rotate'));
  }

  goTo(n, offsetFrac = 0) {
    const p = this.pages[Math.max(1, Math.min(this.pages.length, n)) - 1];
    if (!p) return;
    this.el.scrollTop = p.el.offsetTop - GAP + offsetFrac * p.el.offsetHeight;
    this.current = p.n;
    this.dispatchEvent(new CustomEvent('page', { detail: p.n }));
  }

  /** Scrolls so a point given in PDF coordinates on page n is in view. */
  goToPoint(n, x, y) {
    const p = this.pages[n - 1];
    if (!p) return;
    if (!p.page || x == null || y == null) { this.goTo(n); return; }
    const v = p.page.getViewport({ scale: this.scale, rotation: (p.rot + this.rotation) % 360 });
    const [vx, vy] = v.convertToViewportPoint(x, y);
    this.el.scrollTop = p.el.offsetTop + vy - 40;
    if (this.el.scrollWidth > this.el.clientWidth) this.el.scrollLeft = p.el.offsetLeft + vx - this.el.clientWidth / 3;
  }

  schedule() {
    if (this.pending) return;
    this.pending = setTimeout(() => { this.pending = 0; this.renderVisible(); }, 30);
  }

  renderVisible() {
    if (!this.doc) return;
    const near = [...this.visible].sort((a, b) => Math.abs(a.n - this.current) - Math.abs(b.n - this.current));
    near.forEach(p => this.render(p));
    // let go of pages far away, so a 1,000-page book doesn't fill memory
    for (const p of this.pages) {
      if (!this.visible.has(p) && p.rendered && Math.abs(p.n - this.current) > 12) {
        p.task?.cancel();
        p.el.querySelector('.pg-canvas').innerHTML = '';
        p.rendered = null;
      }
    }
  }

  async render(p) {
    const key = this.scale.toFixed(3) + '/' + this.rotation;
    if (p.rendered === key || p.busy === key) return;
    p.busy = key;
    try {
      if (!p.page) {
        p.page = await this.doc.getPage(p.n);
        const v = p.page.getViewport({ scale: 1 });
        if (!p.sized) { p.w = v.width; p.h = v.height; p.rot = p.page.rotate; p.sized = true; this.keepPlace(() => this.layout()); }
      }
      const vp = p.page.getViewport({ scale: this.scale, rotation: (p.rot + this.rotation) % 360 });
      let dpr = window.devicePixelRatio || 1;
      if (vp.width * vp.height * dpr * dpr > MAX_PIXELS) dpr = Math.sqrt(MAX_PIXELS / (vp.width * vp.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(vp.width * dpr);
      canvas.height = Math.floor(vp.height * dpr);
      canvas.style.width = Math.floor(vp.width) + 'px';
      canvas.style.height = Math.floor(vp.height) + 'px';
      p.task?.cancel();
      const task = p.task = p.page.render({ canvasContext: canvas.getContext('2d', { alpha: false }), viewport: vp, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null, annotationMode: pdfjs.AnnotationMode.ENABLE });
      await task.promise;
      if (p.busy !== key) return;
      const holder = p.el.querySelector('.pg-canvas');
      holder.innerHTML = '';
      holder.append(canvas);
      p.rendered = key;
      await this.textLayer(p, vp);
      if (!p.links) this.buildLinks(p);
      this.dispatchEvent(new CustomEvent('rendered', { detail: p }));
    } catch (e) {
      if (e && e.name !== 'RenderingCancelledException') console.warn('page', p.n, e);
    } finally {
      if (p.busy === key) p.busy = null;
    }
  }

  async textLayer(p, vp) {
    const div = p.el.querySelector('.textLayer');
    const key = vp.scale.toFixed(3) + '/' + vp.rotation;
    if (p.textKey === key) return;
    p.textLayer?.cancel?.();
    div.innerHTML = '';
    try {
      p.text = p.text || await p.page.getTextContent();
      const tl = new pdfjs.TextLayer({ textContentSource: p.text, container: div, viewport: vp });
      p.textLayer = tl;
      await tl.render();
      p.textKey = key;
      div.insertAdjacentHTML('beforeend', '<div class="endOfContent"></div>');
      this.dispatchEvent(new CustomEvent('text', { detail: p }));
    } catch (e) { }
  }

  async buildLinks(p) {
    p.links = true;
    const box = p.el.querySelector('.links');
    box.innerHTML = '';
    let anns = [];
    try { anns = await p.page.getAnnotations({ intent: 'display' }); } catch (e) { return; }
    const v = this.vp1(p);
    for (const a of anns) {
      if (a.subtype !== 'Link' || !a.rect) continue;
      const [x1, y1, x2, y2] = v.convertToViewportRectangle(a.rect);
      const l = Math.min(x1, x2), t = Math.min(y1, y2), w = Math.abs(x2 - x1), h = Math.abs(y2 - y1);
      const el = document.createElement('a');
      el.className = 'pdf-link';
      el.style.left = (l / v.width * 100) + '%';
      el.style.top = (t / v.height * 100) + '%';
      el.style.width = (w / v.width * 100) + '%';
      el.style.height = (h / v.height * 100) + '%';
      if (a.url || a.unsafeUrl) {
        const url = a.url || a.unsafeUrl;
        if (!/^(https?:|mailto:)/i.test(url)) continue;
        el.href = url; el.target = '_blank'; el.rel = 'noopener noreferrer';
        el.title = url;
      } else if (a.dest) {
        el.href = '#';
        el.title = 'Go to linked page';
        el.addEventListener('click', ev => { ev.preventDefault(); this.goToDest(a.dest); });
      } else continue;
      box.append(el);
    }
  }

  /** Follows a link or outline destination. */
  async goToDest(dest) {
    try {
      const d = typeof dest === 'string' ? await this.doc.getDestination(dest) : dest;
      if (!Array.isArray(d)) return;
      const idx = typeof d[0] === 'object' ? await this.doc.getPageIndex(d[0]) : d[0];
      const kind = d[1] && d[1].name;
      if (kind === 'XYZ' && d[3] != null) this.goToPoint(idx + 1, d[2], d[3]);
      else if ((kind === 'FitH' || kind === 'FitBH') && d[2] != null) this.goToPoint(idx + 1, 0, d[2]);
      else this.goTo(idx + 1);
    } catch (e) { }
  }
}
