// Speicherung im Browser (IndexedDB).
// Stores:
//   files     – PDF-Dateien als Blob (in Safari als ArrayBuffer), Schlüssel = Buch-ID
//   books     – Buchdaten: Name, Seitenzahl, Register, Marken, Klammern …
//   bands     – erkannte Notenzeilen pro Buch (Cache, jederzeit neu berechenbar)
//   setlists  – Setlisten
//   settings  – Einstellungen (Schlüssel/Wert)

const DB_NAME = 'posaunenchor-noten';
const DB_VERSION = 1;

let dbPromise = null;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of ['files', 'books', 'bands', 'setlists', 'settings']) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function tx(store, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let result;
    const r = fn(s);
    if (r && 'onsuccess' in r) r.onsuccess = () => { result = r.result; };
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

// Safari (iPad/iPhone/Mac) vertauscht in IndexedDB gespeicherte Blobs: beim Lesen kommt der Inhalt
// einer anderen Datei zurück. Dort werden Dateien deshalb als reine Daten (ArrayBuffer) abgelegt.
const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
export const appleWebKit = /iPad|iPhone|iPod|Macintosh/.test(ua) && /AppleWebKit/.test(ua) && !/Chrome\/|Chromium\/|Firefox\/|Edg\//.test(ua);

async function pack(store, value) {
  if (store === 'files' && appleWebKit && value instanceof Blob) return { __ab: await value.arrayBuffer(), type: value.type };
  return value;
}
function unpack(value) {
  return value && value.__ab instanceof ArrayBuffer ? new Blob([value.__ab], { type: value.type || '' }) : value;
}

export const db = {
  get: async (store, key) => unpack(await tx(store, 'readonly', (s) => s.get(key))),
  // gespeichert als Blob (false) oder als reine Daten (true)?
  isRaw: async (store, key) => { const v = await tx(store, 'readonly', (s) => s.get(key)); return !!(v && v.__ab); },
  put: async (store, key, value) => { const v = await pack(store, value); return tx(store, 'readwrite', (s) => s.put(v, key)); },
  del: (store, key) => tx(store, 'readwrite', (s) => s.delete(key)),
  // vorhanden? (ohne den Inhalt zu laden – PDFs können groß sein)
  has: async (store, key) => (await tx(store, 'readonly', (s) => s.count(key))) > 0,
  async all(store) {
    const dbi = await open();
    return new Promise((resolve, reject) => {
      const out = [];
      const t = dbi.transaction(store, 'readonly');
      const req = t.objectStore(store).openCursor();
      req.onsuccess = () => {
        const c = req.result;
        if (c) { out.push({ key: c.key, value: c.value }); c.continue(); }
      };
      t.oncomplete = () => resolve(out);
      t.onerror = () => reject(t.error);
    });
  },
};

// Browser bitten, die Daten nicht automatisch zu löschen.
export async function requestPersistence() {
  try {
    if (navigator.storage && navigator.storage.persist) {
      return await navigator.storage.persist();
    }
  } catch (_) { /* egal */ }
  return false;
}
