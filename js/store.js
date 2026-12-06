// Everything Inkleaf remembers lives on this PC, in the browser's own storage for the app:
// recent files (and permission handles to reopen them), your markings and bookmarks, and settings.
const DB = 'inkleaf', VER = 1;
let dbp = null;
function db() {
  if (dbp) return dbp;
  dbp = new Promise((res, rej) => {
    let r;
    try { r = indexedDB.open(DB, VER); } catch (e) { rej(e); return; }
    r.onupgradeneeded = () => {
      const d = r.result;
      for (const s of ['recents', 'annots', 'marks', 'handles']) if (!d.objectStoreNames.contains(s)) d.createObjectStore(s);
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
function tx(store, mode, fn) {
  return db().then(d => new Promise((res, rej) => {
    const t = d.transaction(store, mode), os = t.objectStore(store);
    let out;
    const r = fn(os);
    if (r) r.onsuccess = () => { out = r.result; };
    t.oncomplete = () => res(out);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error);
  }));
}
export const store = {
  get: (s, k) => tx(s, 'readonly', os => os.get(k)).catch(() => undefined),
  put: (s, k, v) => tx(s, 'readwrite', os => os.put(v, k)).catch(e => console.warn('save failed', e)),
  del: (s, k) => tx(s, 'readwrite', os => os.delete(k)).catch(() => {}),
  all: s => tx(s, 'readonly', os => os.getAll()).catch(() => []),
  clear: s => tx(s, 'readwrite', os => os.clear()).catch(() => {})
};

const PREFS = 'inkleaf.prefs';
const defaults = { theme: 'system', night: false, sidebar: true, fit: 'width', hl: '#ffd84d', pen: '#1d2b26', penWidth: 2, textColor: '#1d2b26', textSize: 12, welcome: false };
export const prefs = (() => {
  let p = {};
  try { p = JSON.parse(localStorage.getItem(PREFS) || '{}'); } catch (e) { }
  return Object.assign({}, defaults, p);
})();
export function savePrefs() { try { localStorage.setItem(PREFS, JSON.stringify(prefs)); } catch (e) { } }
