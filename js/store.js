// Zugriff auf Bücher, Setlisten und Einstellungen.
import { db } from './db.js';
import { normNum } from './ui.js';
import { posCmp } from './stream.js';

const DEFAULT_SETTINGS = {
  mode: 'two',            // 'page' | 'two' | 'line'
  spielfolge: true,
  keysNext: ['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter'],
  keysPrev: ['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace'],
  tapZones: true,
  swipe: true,
  mainBook: null,
};

let settingsCache = null;
export async function getSettings() {
  if (!settingsCache) {
    const s = (await db.get('settings', 'app')) || {};
    settingsCache = { ...DEFAULT_SETTINGS, ...s };
  }
  return settingsCache;
}
export async function saveSettings(patch) {
  const s = await getSettings();
  Object.assign(s, patch);
  await db.put('settings', 'app', s);
  return s;
}

export function newId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export function emptyBook(id, name, pages) {
  return { id, name, pages, addedAt: Date.now(), register: [], marks: [], brackets: [], notes: [], lastPos: null };
}

export async function listBooks() {
  return (await db.all('books')).map((r) => r.value).sort((a, b) => a.name.localeCompare(b.name, 'de'));
}
export const getBook = (id) => db.get('books', id);

// Prüfwert der Buchdaten (ohne Leseposition und Coverbild): zeigt, ob seit einer Sicherung bzw.
// Übertragung etwas geändert wurde (Feeder-Archiv und Tablet-Verbindung)
export async function bookHash(b) {
  const { lastPos, cover, missing, ...rest } = b;
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(rest)));
  return [...new Uint8Array(buf)].slice(0, 12).map((x) => x.toString(16).padStart(2, '0')).join('');
}
export const saveBook = (book) => db.put('books', book.id, book);

export async function listSetlists() {
  return (await db.all('setlists')).map((r) => r.value).sort((a, b) => (b.updated || 0) - (a.updated || 0));
}
export const getSetlist = (id) => db.get('setlists', id);
export const saveSetlist = (sl) => { sl.updated = Date.now(); return db.put('setlists', sl.id, sl); };

// Register sortiert nach Position
export function sortRegister(book) {
  book.register.sort((a, b) => posCmp(a, b));
}
// Falsche Register-Einträge entfernen ([{num, page}]) und merken – damit sie auch über ein älteres
// Teilen-Paket nicht wiederkommen. Liefert true, wenn sich etwas geändert hat.
export function removeRegisterEntries(book, list) {
  const k = (x) => String(x.num).toLowerCase() + '|' + x.page;
  const rm = new Set(list.map(k));
  const before = book.register.length;
  book.register = book.register.filter((r) => !rm.has(k(r)));
  const known = new Set((book.regEntfernt || []).map(k));
  const add = list.filter((x) => !known.has(k(x))).map((x) => ({ num: String(x.num), page: x.page }));
  if (add.length) book.regEntfernt = [...(book.regEntfernt || []), ...add];
  return book.register.length !== before || add.length > 0;
}
export function findEntry(book, num) {
  const n = normNum(num);
  return book.register.find((e) => normNum(e.num) === n)
    // „36“ findet auch „36a“ bzw. „36 I“, wenn es kein reines „36“ gibt
    || book.register.find((e) => normNum(e.num).replace(/([a-d]|i{1,3})$/, '') === n)
    // „316“ findet auch „316/317“
    || book.register.find((e) => normNum(e.num).split('/').includes(n)) || null;
}

// Gedruckte Seitenzahl ↔ PDF-Seite (book.pageOffset = gedruckt − PDF, aus der Texterkennung)
export function pdfPageFor(book, printed) {
  const p = Number(printed) - (Number(book.pageOffset) || 0);
  return Math.min(Math.max(1, p), book.pages);
}
export function printedPage(book, pdfPage) {
  return book.pageOffset != null ? pdfPage + Number(book.pageOffset) : pdfPage;
}
// Stück, in dem eine Position liegt (letzter Registereintrag davor)
export function pieceAt(book, pos) {
  let hit = null;
  for (const e of book.register) if (posCmp(e, pos) <= 0) hit = e;
  return hit;
}
// Ende eines Stücks = Anfang des nächsten Registereintrags (oder Buchende)
export function pieceEnd(book, entry) {
  let end = null;
  for (const e of book.register) {
    if (posCmp(e, entry) > 0 && (!end || posCmp(e, end) < 0)) end = e;
  }
  return end ? { page: end.page, y: end.y } : { page: book.pages + 1, y: 0 };
}

// Ende eines Stücks, das bei pos beginnt: nächster Registereintrag oder nächster Eintrag
// im Inhaltsverzeichnis (beginnt dort eine neue Seite) – sonst Seitenende.
export function rangeEndAfter(book, pos) {
  let end = null;
  const cand = [...book.register.map((e) => ({ page: e.page, y: e.y || 0 })), ...(book.toc || []).map((e) => ({ page: e.page, y: e.y || 0 }))];
  for (const c of cand) if (posCmp(c, pos) > 0 && (!end || posCmp(c, end) < 0)) end = c;
  if (end && end.page > pos.page + 12) end = null;   // unplausibel weit weg
  return end || { page: Math.min(pos.page + 1, book.pages + 1), y: 0 };
}

// Titel aus dem Inhaltsverzeichnis für eine Position: letzter Stückanfang davor (Seite und Höhe).
// Einträge ohne Höhe zählen als Seitenanfang – ein genauer Anfang auf derselben Seite geht vor.
export function tocAt(book, pos) {
  const py = pos.y || 0;
  let hit = null;
  for (const e of book.toc || []) {
    const ey = e.y || 0;
    if (e.page > pos.page || (e.page === pos.page && ey > py + 0.01)) continue;
    if (!hit || e.page > hit.page || (e.page === hit.page && ey >= (hit.y || 0))) hit = e;
  }
  return hit;
}
