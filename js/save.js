// Saving a copy of the PDF with your markings drawn into the pages, so they show in any PDF app.
// Locked (encrypted) PDFs can't be rewritten, so those are saved as a new PDF of page images instead.
let libP = null;
function lib() {
  if (libP) return libP;
  libP = new Promise((res, rej) => {
    if (window.PDFLib) { res(window.PDFLib); return; }
    const s = document.createElement('script');
    s.src = new URL('../vendor/pdf-lib.min.js', import.meta.url).href;
    s.onload = () => res(window.PDFLib);
    s.onerror = () => { libP = null; rej(new Error('Couldn’t load the PDF writer')); };
    document.head.append(s);
  });
  return libP;
}

function hex(h) {
  const n = parseInt(h.replace('#', ''), 16);
  return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255];
}

/**
 * bytes: the original file. items: markings. pdf: the open pdf.js document (for page geometry).
 * onProgress(done, total) for the image fallback. Returns { bytes, flattened }.
 */
export async function exportMarked(bytes, items, pdf, onProgress) {
  const L = await lib();
  let doc = null, encrypted = false;
  try {
    doc = await L.PDFDocument.load(bytes, { updateMetadata: false });
  } catch (e) {
    if (/encrypt/i.test(e && e.message)) encrypted = true; else throw e;
  }
  if (encrypted) return { bytes: await imageCopy(L, items, pdf, onProgress), flattened: true };
  const font = await doc.embedFont(L.StandardFonts.Helvetica);
  const pages = doc.getPages();
  const views = new Map();
  for (const a of items) {
    const page = pages[a.page - 1];
    if (!page) continue;
    if (!views.has(a.page)) views.set(a.page, (await pdf.getPage(a.page)).getViewport({ scale: 1 }));
    draw(L, page, a, font, views.get(a.page), q => q, page.getRotation().angle || 0);
  }
  return { bytes: await doc.save({ useObjectStreams: true }), flattened: false };
}

/** The original file, unchanged. */
export function original(bytes) { return bytes; }

function draw(L, page, a, font, vp, map, rot) {
  const [r, g, b] = hex(a.color || '#000000');
  const color = L.rgb(r, g, b);
  if (a.type === 'hl') {
    for (const box of a.rects) {
      const p1 = map([box[0], box[1]]), p2 = map([box[2], box[3]]);
      page.drawRectangle({ x: Math.min(p1[0], p2[0]), y: Math.min(p1[1], p2[1]), width: Math.abs(p2[0] - p1[0]), height: Math.abs(p2[1] - p1[1]), color, opacity: 0.4, blendMode: L.BlendMode.Multiply });
    }
  } else if (a.type === 'pen') {
    const pts = a.pts.map(map);
    // drawSvgPath flips y, so feed it -y to land on the real coordinates
    let d = `M${pts[0][0]} ${-pts[0][1]}`;
    for (let i = 1; i < pts.length - 1; i++) {
      const mx = (pts[i][0] + pts[i + 1][0]) / 2, my = (pts[i][1] + pts[i + 1][1]) / 2;
      d += ` Q${pts[i][0]} ${-pts[i][1]} ${mx} ${-my}`;
    }
    const l = pts[pts.length - 1];
    d += ` L${l[0]} ${-l[1]}`;
    page.drawSvgPath(d, { x: 0, y: 0, borderColor: color, borderWidth: a.width, borderLineCap: L.LineCapStyle.Round });
  } else if (a.type === 'text') {
    const [vx, vy] = vp.convertToViewportPoint(a.at[0], a.at[1]);
    a.text.split('\n').forEach((line, i) => {
      const t = safe(font, line);
      if (!t.trim()) return;
      const base = map(vp.convertToPdfPoint(vx, vy + (i * 1.25 + 0.85) * a.size));
      page.drawText(t, { x: base[0], y: base[1], size: a.size, font, color, rotate: L.degrees(rot) });
    });
  }
}

/** Helvetica in PDFs covers Western European letters; anything else becomes "?" rather than failing the save. */
function safe(font, s) {
  let out = '';
  for (const ch of s) {
    try { font.encodeText(ch); out += ch; } catch (e) { out += '?'; }
  }
  return out;
}

async function imageCopy(L, items, pdf, onProgress) {
  const out = await L.PDFDocument.create();
  const font = await out.embedFont(L.StandardFonts.Helvetica);
  for (let n = 1; n <= pdf.numPages; n++) {
    const pg = await pdf.getPage(n);
    const vp1 = pg.getViewport({ scale: 1 }), vp = pg.getViewport({ scale: 2 });
    const c = document.createElement('canvas');
    c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
    await pg.render({ canvasContext: c.getContext('2d', { alpha: false }), viewport: vp }).promise;
    const jpg = await new Promise(r => c.toBlob(b => b.arrayBuffer().then(r), 'image/jpeg', 0.88));
    const img = await out.embedJpg(jpg);
    const page = out.addPage([vp1.width, vp1.height]);
    page.drawImage(img, { x: 0, y: 0, width: vp1.width, height: vp1.height });
    // the new page has no rotation: map PDF points through the page view
    const map = q => { const [x, y] = vp1.convertToViewportPoint(q[0], q[1]); return [x, vp1.height - y]; };
    for (const a of items.filter(x => x.page === n)) draw(L, page, a, font, vp1, map, 0);
    c.width = c.height = 0;
    onProgress && onProgress(n, pdf.numPages);
  }
  return out.save();
}
