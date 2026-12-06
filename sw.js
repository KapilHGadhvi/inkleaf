// Inkleaf works fully offline: everything it needs is kept on this PC after the first run.
const VERSION = '9aacc9ffb9';
const CORE = 'inkleaf-core-' + VERSION;
const EXTRA = 'inkleaf-extra-1';   // CJK character maps and standard fonts, kept as they're first needed
const FILES = ['./', "app.css", "icons/icon-192.png", "icons/icon-512.png", "icons/icon.svg", "js/annot.js", "js/app.js", "js/icons.js", "js/save.js", "js/store.js", "js/viewer.js", "manifest.webmanifest", "privacy.html", "vendor/pdf-lib.min.js", "vendor/pdfjs/pdf.min.mjs", "vendor/pdfjs/pdf.worker.min.mjs"];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CORE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('inkleaf-core-') && k !== CORE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (req.mode === 'navigate' && /\/(index\.html)?$/.test(url.pathname)) {
    // the app shell, whatever the query string
    e.respondWith(caches.match('./', { cacheName: CORE }).then(r => r || fetch(req)));
    return;
  }
  e.respondWith(caches.match(req, { ignoreSearch: true }).then(hit => hit || fetch(req).then(res => {
    if (res.ok && /\/vendor\/pdfjs\/(cmaps\.bin|standard_fonts\/)/.test(url.pathname)) {
      const copy = res.clone();
      caches.open(EXTRA).then(c => c.put(req, copy));
    }
    return res;
  })));
});
