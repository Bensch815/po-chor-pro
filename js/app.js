// Hauptprogramm: Bibliothek, Setlisten, Einstellungen, Sicherung.
import { db, requestPersistence } from './db.js';
import { openPdfData, forgetDoc, renderPage } from './pdf.js';
import { forgetBands } from './lines.js';
import { Viewer } from './viewer.js';
import {
  getSettings, saveSettings, listBooks, getBook, saveBook, emptyBook, newId,
  listSetlists, getSetlist, saveSetlist, findEntry, pieceEnd, sortRegister, rangeEndAfter, printedPage, removeRegisterEntries, tocAt,
} from './store.js';

// ---------- Register-Paket (vom PC erzeugt, ordnet Register den Büchern über den Namen zu) ----------
const normName = (s) => String(s || '').normalize('NFC').toLowerCase().replace(/\.pdf$/, '').replace(/[^a-z0-9äöüß]+/g, '');

function packEntryFor(pack, book) {
  if (!pack || !pack.buecher) return null;
  const n = normName(book.name);
  for (const [name, e] of Object.entries(pack.buecher)) {
    if (normName(name) === n && (!e.seiten || e.seiten === book.pages)) return e;
  }
  // umbenanntes Buch: gleiche Seitenzahl und mindestens zwei gemeinsame Wörter (eindeutig)
  const words = (s) => new Set(String(s).toLowerCase().replace(/\.pdf$/, '').split(/[^a-z0-9äöüß]+/).filter((w) => w.length >= 4));
  const mine = words(book.name);
  const cands = Object.entries(pack.buecher).filter(([name, e]) =>
    e.seiten === book.pages && [...words(name)].filter((w) => mine.has(w)).length >= 2);
  return cands.length === 1 ? cands[0][1] : null;
}

// Register und Seitenzahlen aus dem Paket übernehmen. Schon vorhandene (z. B. selbst gelernte)
// Einträge bleiben, fehlende Nummern und Titel werden ergänzt.
async function applyPack(book, pack) {
  pack = pack || (await db.get('settings', 'registerPack'));
  const e = packEntryFor(pack, book);
  if (!e) return false;
  if (e.ohneRegister || book.ohneRegister) return clearRegister(book);
  let changed = false;
  if (e.register && e.register.length) {
    const have = new Set(book.register.map((r) => String(r.num).toLowerCase()));
    const add = parseRegister(JSON.stringify(e.register), book.pages).filter((r) => !have.has(String(r.num).toLowerCase()));
    // Titel nachtragen, wo ein gelernter Eintrag noch keinen hat
    for (const r of book.register) {
      const m = e.register.find((x) => String(x.num).toLowerCase() === String(r.num).toLowerCase());
      if (!m) continue;
      if (!r.title && m.title) { r.title = m.title; changed = true; }
      // EG-Angabe unter dem Liedkopf (Hefte mit eigener Zählung)
      if (m.eg && r.eg !== String(m.eg) && r.page === Number(m.page)) { r.eg = String(m.eg); changed = true; }
    }
    if (add.length) { book.register.push(...add); sortRegister(book); changed = true; }
  }
  // Fehlerkennungen aus früheren Paketen (z. B. Zeilen einer Verzeichnis-Seite) entfernen
  if (Array.isArray(e.registerEntfernen) && e.registerEntfernen.length) {
    if (removeRegisterEntries(book, e.registerEntfernen)) changed = true;
  }
  if (book.pageOffset == null && Number.isFinite(e.seitenOffset)) { book.pageOffset = e.seitenOffset; changed = true; }
  // inhaltGeprueft: Stand der Prüfung (true = 1); ein neuerer Stand ersetzt einen älteren
  if (+e.inhaltGeprueft > +(book.tocGeprueft || 0) && Array.isArray(e.inhalt) && e.inhalt.length) {
    // geprüftes Inhaltsverzeichnis (Seite und Stückanfang am Seitentext abgeglichen) ersetzt das alte
    book.toc = e.inhalt.filter((x) => x.page >= 1 && x.page <= book.pages)
      .map((x) => ({ t: String(x.t), page: Number(x.page), ...(x.y != null ? { y: Number(x.y) } : {}), ...(x.eg ? { eg: String(x.eg) } : {}) }));
    book.tocGeprueft = +e.inhaltGeprueft;
    changed = true;
  } else if (Array.isArray(e.inhalt) && e.inhalt.length) {
    const toc = book.toc || [];
    const key = (x) => x.page + '|' + String(x.t).toLowerCase();
    const have = new Set(toc.map(key));
    const add = e.inhalt.filter((x) => x.page >= 1 && x.page <= book.pages).map((x) => ({ t: String(x.t), page: Number(x.page), ...(x.y ? { y: Number(x.y) } : {}) }))
      .filter((x) => !have.has(key(x)));
    if (add.length) { book.toc = [...toc, ...add]; changed = true; }
  }
  if (changed) await saveBook(book);
  return changed;
}

// Heft ganz ohne Register (z. B. fremdsprachiges Liederbuch): Nummern und Verzeichnis
// einmal leeren und künftig nichts mehr annehmen; das PDF bleibt
async function clearRegister(book) {
  if (book.ohneRegister && !book.register.length && !(book.toc || []).length) return false;
  book.ohneRegister = true;
  book.register = [];
  book.toc = [];
  delete book.tocGeprueft;
  await saveBook(book);
  return true;
}

// Reste der früheren PC-Notenerkennung (Audiveris) aus dem Speicher entfernen
async function dropOldOmr() {
  try {
    for (const r of await db.all('settings')) if (String(r.key).startsWith('audiveris:')) await db.del('settings', r.key);
  } catch (_) {}
}

async function importPack() {
  const input = el('input', { type: 'file', accept: '.json', hidden: true });
  document.body.append(input);
  const file = await pickFile(input);
  input.remove();
  if (!file) return;
  let pack;
  try { pack = JSON.parse(await file.text()); } catch (_) { pack = null; }
  if (!pack || !pack.buecher) { toast('Das ist kein Register-Paket.'); return; }
  await db.put('settings', 'registerPack', pack);
  let n = 0;
  for (const b of await listBooks()) if (await applyPack(b, pack)) n++;
  toast(`Register-Paket mit ${Object.keys(pack.buecher).length} Büchern gespeichert. ${n} vorhandene Bücher ergänzt; neue Bücher bekommen ihr Register beim Import automatisch.`, 5000);
  await refresh();
}
import { el, toast, dialog, ask, promptText, keypad } from './ui.js';
import { exportPdf, exportLayout, layoutParts, shareOrDownload, grayPagesToPdf } from './export.js';
import { buildScannerPages, canvasToGray } from './spielfolge.js';
import { egIndex, egHits, egDialog, baseNum, egOfTitle } from './eg.js';
import { openPageManager } from './pages.js';
import { forgetAudios, addRecording } from './audio.js';
import { exportShareDialog, importShare, applyPending, checkPdfsDialog, crc32 } from './share.js';
import { titleSearchDialog } from './search.js';
import { checkApkUpdate, canUpdate } from './update.js';
import { openScanner } from './scan.js';
import { initTabletLink, linkSettings } from './tablet-link.js';

const $ = (s) => document.querySelector(s);

const viewer = new Viewer($('#viewer'), {
  onClose: () => refresh(),
  onAddToSetlist: (range) => addToSetlistDialog(range),
  onRelated: (book, piece) => relatedSettings(book, piece),
  onScannerPdf: (range) => scannerPdf([range], range.label || 'Stück'),
  onMakeHeft: (setlistId) => heftFromSetlist(setlistId, true),
});

// ---------- Start ----------
async function init() {
  // In der Android-App stecken alle Dateien schon in der APK: kein Offline-Speicher nötig
  // Im Feeder (PC) liefert der lokale Server die Dateien: auch dort kein Offline-Speicher
  if ('serviceWorker' in navigator && location.protocol !== 'file:' && !window.PoChorNative && !window.PoChorFeeder) {
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch((e) => console.warn('SW', e));
  }
  requestPersistence();
  for (const t of document.querySelectorAll('.tab')) t.onclick = () => showTab(t.dataset.tab);
  $('#file-input').onchange = async (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    if (!files.length) return;
    const kind = await askKind(files.length);
    if (!kind) return;
    for (const f of files) await importPdf(f, f.name, kind);
  };
  $('#btn-scan').onclick = () => openScanner({ save: saveScan });
  $('#btn-jump').onclick = () => globalJump();
  $('#btn-search').onclick = () => titleSearchDialog(({ bookId, page, y }) => openBook(bookId, { page, y }));
  $('#btn-settings').onclick = () => settingsDialog();
  $('#btn-help').onclick = () => showHelp();
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('#help')) closeHelp(); });
  $('#btn-new-setlist').onclick = () => newSetlist();
  await refresh();
  dropOldOmr();
  if (window.PoChorNative) { PoChorNative.ready(); setTimeout(() => checkApkUpdate(true), 4000); }
  // Po-Chor-Pro-Feeder (Windows): Archiv und Register erstellen – nur dort geladen
  if (!window.PoChorFeeder) initTabletLink({ applyPack, refresh }).catch((e) => console.warn('Feeder-Verbindung', e));
  if (window.PoChorFeeder) import('./feeder.js').then((m) => m.initFeeder({ importPdf, applyPack, refresh })).catch((e) => toast('Feeder: ' + e.message, 5000));
}

// ---------- Android-App: Zurück-Taste und geteilte Dateien ----------
// Zurück: offenen Dialog schließen, sonst Notenansicht bzw. Setlist-Bearbeitung verlassen; false = App schließen
// Hilfe: das Handbuch (ohne Bilder) in einer Ebene über der App – kommt mit der App, geht also auch offline
function showHelp() {
  if ($('#help')) return;
  document.body.append(el('div', { id: 'help', class: 'help' },
    el('div', { class: 'help-bar' },
      el('b', {}, 'Hilfe · Handbuch'),
      el('button', { class: 'btn', onclick: () => closeHelp() }, '✕ Schließen')),
    el('iframe', { src: 'hilfe/index.html', title: 'Hilfe' })));
}
function closeHelp() { const h = $('#help'); if (h) h.remove(); }

window.poChorBack = () => {
  if ($('#help')) { closeHelp(); return true; }
  if (document.querySelector('.dlg-back')) {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return true;
  }
  if (viewer.isOpen()) { viewer.close(); return true; }
  if (!$('#setlist-edit').hidden) { showTab('setlists'); renderSetlists(); return true; }
  return false;
};

// „Teilen an Po-Chor-Pro“: PDF → importieren, ZIP → Teilen-Paket, Audio → Aufnahme
window.poChorReceive = async (files) => {
  const pdfs = [];
  for (const f of files) {
    try {
      const blob = await (await fetch(f.url)).blob();
      const name = f.name || 'Datei';
      const low = name.toLowerCase(), mime = (f.mime || blob.type || '').toLowerCase();
      if (mime.includes('pdf') || low.endsWith('.pdf')) pdfs.push({ blob, name });
      else if (mime.includes('zip') || low.endsWith('.zip')) { if (await importShare(new File([blob], name), { applyPack })) await refresh(); }
      else if (mime.startsWith('audio/') || /\.(mp3|m4a|wav|ogg)$/.test(low)) {
        const rec = await addRecording(blob, name);
        toast(`Aufnahme „${rec.name}“ gespeichert – im Stück unter „♫ Aufnahme“ → „Aufnahmen …“ → „Andere Aufnahmen“ verknüpfen`, 6000);
      } else toast(`„${name}“: dieser Dateityp wird nicht unterstützt`, 3500);
    } catch (e) { console.error(e); toast('Datei konnte nicht gelesen werden: ' + e.message, 4000); }
  }
  if (pdfs.length) {
    const kind = await askKind(pdfs.length);
    if (kind) for (const p of pdfs) await importPdf(p.blob, p.name, kind);
  }
};

function showTab(name) {
  for (const t of document.querySelectorAll('.tab')) t.classList.toggle('on', t.dataset.tab === name);
  $('#tab-books').hidden = name !== 'books';
  $('#tab-setlists').hidden = name !== 'setlists';
  $('#setlist-edit').hidden = true;
}

async function refresh() {
  await renderBooks();
  await renderSetlists();
}

// ---------- Bücher ----------
// Beim Import fragen: Notenbuch (dauerhaft, mit Register) oder Heft/Programm (vorübergehend)
async function askKind(count) {
  return dialog({
    title: count > 1 ? `${count} PDFs importieren` : 'PDF importieren',
    body: el('div', {},
      el('p', {}, 'Wohin ins Regal?'),
      el('p', { class: 'meta' }, 'Notenbuch: dauerhaft, z. B. Choralbuch, mit Liednummern. Heft/Programm: für einen Termin, z. B. „Welterbetag 2026“.')),
    buttons: [
      { label: 'Abbrechen', value: null },
      { label: 'Heft / Programm', value: 'heft' },
      { label: 'Notenbuch', value: 'book', primary: true },
    ],
  });
}

async function importPdf(blob, filename, kind = 'book') {
  try {
    toast('Importiere „' + filename + '“ …');
    const data = new Uint8Array(await blob.arrayBuffer());
    const doc = await openPdfData(data.slice());
    const id = 'b_' + (doc.fingerprints[0] || newId());
    const pages = doc.numPages;
    doc.destroy();
    let book = await getBook(id);
    const old = await db.get('files', id);
    const hadFile = !!old;
    if (book && hadFile) {
      const fresh = new Blob([data], { type: 'application/pdf' });
      if (old.size === data.length && await crc32(old) === await crc32(fresh)) { toast('Dieses Buch ist schon vorhanden.'); return id; }
      // gleiches Buch, aber gespeicherte Datei weicht ab (z. B. beschädigt): ersetzen, Register usw. bleiben
      await db.put('files', id, new Blob([data], { type: 'application/pdf' }));
      forgetDoc(id); await forgetBands(id);
      toast(`„${book.name}“: PDF-Datei erneuert (Register und Zeichen bleiben)`, 3500);
      await refresh();
      return id;
    }
    await db.put('files', id, new Blob([data], { type: 'application/pdf' }));
    if (!book) { book = emptyBook(id, filename.replace(/\.pdf$/i, ''), pages); book.kind = kind; }
    book.pages = pages;
    book.missing = false;
    await saveBook(book);
    if (await applyPack(book)) toast(`Register für „${book.name}“ automatisch übernommen`);
    if (await applyPending(book)) toast(`Register aus dem Teilen-Paket für „${book.name}“ übernommen`, 3500);
    const s = await getSettings();
    if (!s.mainBook && book.kind !== 'heft') await saveSettings({ mainBook: id });
    toast(`„${book.name}“ importiert (${pages} Seiten)`);
    await refresh();
    return id;
  } catch (e) {
    console.error(e);
    toast('Import fehlgeschlagen: ' + e.message, 4000);
    return null;
  }
}

// Fotografierte Noten als Heft übernehmen, Stückanfänge als Register
async function saveScan(blob, name, entries) {
  const id = await importPdf(blob, name + '.pdf', 'heft');
  if (!id) return;
  const book = await getBook(id);
  if (entries.length) {
    book.register = entries;
    sortRegister(book);
    await saveBook(book);
  }
  await refresh();
  openBook(id, { page: 1, y: 0 });
}

async function renderBooks() {
  const list = $('#book-list');
  const books = await listBooks();
  const s = await getSettings();
  list.replaceChildren();
  if (!books.length) {
    list.append(el('p', { class: 'empty' }, 'Noch keine Noten. Tippe auf „PDF importieren“ und wähle z. B. dein Choralbuch.'));
    return;
  }
  // Notenbücher: Hauptbuch zuerst, dann alphabetisch. Hefte: neueste zuerst.
  // Selbst sortiert („⇅ Sortieren“): gespeicherte Reihenfolge zuerst, Neue dahinter in der üblichen Ordnung.
  const order = s.shelfOrder || {};
  const byOrder = (key, fallback) => (a, b) => {
    const o = order[key] || [], ia = o.indexOf(a.id), ib = o.indexOf(b.id);
    if (ia >= 0 || ib >= 0) return (ia < 0 ? 1e9 : ia) - (ib < 0 ? 1e9 : ib);
    return fallback(a, b);
  };
  const notenbuecher = books.filter((b) => b.kind !== 'heft' && !b.archived)
    .sort(byOrder('book', (a, b) => (b.id === s.mainBook) - (a.id === s.mainBook) || a.name.localeCompare(b.name, 'de')));
  const hefte = books.filter((b) => b.kind === 'heft' && !b.archived).sort(byOrder('heft', (a, b) => (b.addedAt || 0) - (a.addedAt || 0)));
  const archiv = books.filter((b) => b.archived).sort((a, b) => a.name.localeCompare(b.name, 'de'));
  const todo = [];
  const shelf = (title, items, key) => {
    if (!items.length) return;
    const ul = el('ul', { class: 'shelf' + (shelfSorting === key ? ' sorting' : '') });
    const sorting = shelfSorting === key;
    const btn = items.length > 1 ? el('button', {
      class: 'btn small shelf-sort' + (sorting ? ' primary' : ''),
      onclick: () => { shelfSorting = sorting ? null : key; renderBooks(); },
    }, sorting ? '✓ Fertig' : '⇅ Sortieren') : null;
    list.append(el('h3', { class: 'shelf-title' }, el('span', {}, title), btn), ul);
    if (sorting) list.insertBefore(el('p', { class: 'shelf-hint' }, 'Buch anfassen und an die gewünschte Stelle ziehen. „✓ Fertig“ beendet das Sortieren.'), ul);
    for (const b of items) ul.append(bookTile(b, s, todo));
    if (sorting) makeSortable(ul, key);
  };
  shelf('Notenbücher', notenbuecher, 'book');
  shelf('Hefte & Programme', hefte, 'heft');
  if (archiv.length) {
    // Archiv: eingeklappt, damit das Regal übersichtlich bleibt
    const ul = el('ul', { class: 'shelf' });
    for (const b of archiv) ul.append(bookTile(b, s, todo));
    list.append(el('details', { class: 'archive' }, el('summary', { class: 'shelf-title' }, `Archiv (${archiv.length})`), ul));
  }
  // fehlende Cover nacheinander erzeugen
  for (const t of todo) {
    try {
      t.b.cover = await makeCover(t.b.id, 1);
      await saveBook(t.b);
      t.img.src = t.b.cover.data; t.img.hidden = false; t.blank.hidden = true;
    } catch (e) { console.warn('Cover', e); }
  }
}

// Regal sortieren: Bücher anfassen und verschieben; Reihenfolge wird in den Einstellungen gemerkt
let shelfSorting = null;
function makeSortable(ul, key) {
  let drag = null;
  const save = async () => {
    const ids = [...ul.children].map((li) => li.dataset.id).filter(Boolean);
    const s = await getSettings();
    await saveSettings({ shelfOrder: { ...(s.shelfOrder || {}), [key]: ids } });
  };
  for (const li of ul.children) {
    li.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.book-more')) return;
      e.preventDefault();
      drag = { li, id: e.pointerId };
      li.classList.add('dragging');
      try { li.setPointerCapture(e.pointerId); } catch {}
    });
    li.addEventListener('pointermove', (e) => {
      if (!drag || drag.li !== li) return;
      // Buch unter dem Finger suchen und das gezogene davor bzw. dahinter einsetzen
      const under = document.elementsFromPoint(e.clientX, e.clientY).map((x) => x.closest && x.closest('li.book')).find((x) => x && x !== li && x.parentNode === ul);
      if (!under) return;
      const r = under.getBoundingClientRect();
      const after = e.clientX > r.left + r.width / 2;
      ul.insertBefore(li, after ? under.nextSibling : under);
    });
    const end = () => {
      if (!drag || drag.li !== li) return;
      li.classList.remove('dragging');
      drag = null;
      save();
    };
    li.addEventListener('pointerup', end);
    li.addEventListener('pointercancel', end);
  }
}

function bookTile(b, s, todo) {
  const img = el('img', { class: 'cover-img', alt: '', src: b.cover ? b.cover.data : null, hidden: !b.cover });
  const blank = el('div', { class: 'cover-blank', hidden: !!b.cover }, b.name);
  let meta = b.register.length ? `${b.register.length} Lieder` : `${b.pages} Seiten`;
  if (b.kind === 'heft' && b.addedAt) meta += ' · seit ' + new Date(b.addedAt).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' });
  if (!b.cover && !b.missing) todo.push({ b, img, blank });
  const sorting = shelfSorting && shelfSorting === (b.kind === 'heft' ? 'heft' : 'book') && !b.archived;
  return (el('li', { class: 'book', 'data-id': b.id },
      el('div', { class: 'slot' }, el('button', {
        class: 'cover', title: b.name,
        onclick: () => (sorting ? null : b.missing ? toast('Bitte zuerst die PDF-Datei erneut importieren.') : openBook(b.id)),
      },
      img, blank,
      s.mainBook === b.id ? el('span', { class: 'cover-badge' }, 'Hauptbuch') : null,
      b.missing ? el('span', { class: 'cover-badge missing' }, 'PDF fehlt') : null,
      b.unlocked && b.kind !== 'heft' ? el('span', { class: 'cover-badge unlocked', title: 'Zum Korrigieren freigegeben' }, '🔓 freigegeben') : null)),
      el('div', { class: 'book-foot' },
        el('div', { class: 'book-text' },
          el('div', { class: 'book-title' }, b.name),
          el('div', { class: 'book-meta' }, meta)),
        el('button', { class: 'btn small book-more', 'aria-label': 'Buch-Menü', onclick: () => bookMenu(b.id) }, '…'))));
}

// Vorschaubild einer Seite als Cover (klein, JPEG)
async function makeCover(bookId, page) {
  const canvas = await renderPage(bookId, page, 360);
  return { page, data: canvas.toDataURL('image/jpeg', 0.82) };
}

async function openBook(id, pos) {
  const book = await getBook(id);
  if (book.missing) { toast('Bitte zuerst die PDF-Datei erneut importieren.'); return; }
  await viewer.open({
    title: book.name, kind: 'book',
    ranges: [{ bookId: id, from: { page: 1, y: 0 }, to: { page: book.pages + 1, y: 0 } }],
    start: { range: 0, pos: pos || book.lastPos || { page: 1, y: 0 } },
  });
}

async function bookMenu(id) {
  const book = await getBook(id);
  const v = await dialog({
    title: book.name,
    body: el('p', {}, `${book.pages} Seiten · ${book.register.length} Liednummern im Register`),
    buttons: [
      book.kind === 'heft' ? null : { label: 'Als Hauptbuch', value: 'main' },
      book.kind === 'heft' ? null : { label: book.unlocked ? '🔒 Wieder sperren' : '🔓 Zum Korrigieren freigeben', value: 'unlock' },
      { label: book.kind === 'heft' ? 'Zu den Notenbüchern' : 'Zu Hefte & Programme', value: 'kind' },
      { label: 'Register …', value: 'register' },
      { label: 'Cover-Seite wählen', value: 'cover' },
      { label: 'Als PDF exportieren', value: 'pdf' },
      { label: 'Seiten verwalten', value: 'pages' },
      { label: book.archived ? 'Aus dem Archiv holen' : 'Archivieren', value: 'archive' },
      { label: 'Umbenennen', value: 'rename' },
      { label: 'Löschen', value: 'delete', danger: true },
      { label: 'Schließen', value: null, primary: true },
    ],
  });
  if (v === 'main') { await saveSettings({ mainBook: id }); toast('Hauptbuch gesetzt'); }
  if (v === 'unlock') {
    if (!book.unlocked) {
      const ok = await dialog({
        title: 'Zum Korrigieren freigeben',
        body: el('div', {},
          el('p', {}, `In „${book.name}“ sind dann alle Werkzeuge erlaubt (Stift, Radierer, Abdecken, Zeichen, Einfügen …) – z. B. um einen Druckfehler zu korrigieren.`),
          el('p', { class: 'meta' }, 'Danach im Buch-Menü „🔒 Wieder sperren“. Die Korrekturen bleiben erhalten.')),
        buttons: [{ label: 'Abbrechen', value: false }, { label: 'Freigeben', value: true, primary: true }],
      });
      if (!ok) return;
    }
    book.unlocked = !book.unlocked;
    if (!book.unlocked) delete book.unlocked;
    await saveBook(book);
    toast(book.unlocked ? `„${book.name}“ ist zum Korrigieren freigegeben` : `„${book.name}“ ist wieder gesperrt`);
    await refresh();
  }
  if (v === 'kind') {
    book.kind = book.kind === 'heft' ? 'book' : 'heft';
    await saveBook(book);
    const s = await getSettings();
    if (book.kind === 'heft' && s.mainBook === id) await saveSettings({ mainBook: null });
  }
  if (v === 'rename') {
    const n = await promptText('Neuer Name', book.name);
    if (n) { book.name = n; await saveBook(book); }
  }
  if (v === 'register') await registerDialog(book);
  if (v === 'pages') await openPageManager(id, { viewer, importPdf });
  if (v === 'archive') {
    book.archived = !book.archived;
    await saveBook(book);
    toast(book.archived ? `„${book.name}“ liegt jetzt im Archiv (unten im Regal)` : `„${book.name}“ ist wieder im Regal`);
  }
  if (v === 'pdf') {
    const txt = await promptText('Welche Seiten exportieren?', book.pages <= 80 ? `1-${book.pages}` : '', `z. B. 12-15 (1 bis ${book.pages})`);
    const m = txt && txt.match(/^(\d+)(?:\s*[-–]\s*(\d+))?$/);
    if (!m) { if (txt) toast('Bitte Seiten als „von-bis“ angeben'); return; }
    const a = Math.max(1, Number(m[1])), b = Math.min(book.pages, Number(m[2] || m[1]));
    if (b < a) { toast('Ungültiger Bereich'); return; }
    await runExport([{ bookId: id, from: { page: a, y: 0 }, to: { page: b + 1, y: 0 } }],
      `${book.name}${a === 1 && b === book.pages ? '' : ` S${a}-${b}`}.pdf`);
  }
  if (v === 'cover') {
    const n = await keypad('Welche Seite als Cover?', String(book.cover ? book.cover.page : 1), `1 bis ${book.pages}`, 'Übernehmen');
    const page = Number(n);
    if (page >= 1 && page <= book.pages) {
      book.cover = await makeCover(id, page);
      await saveBook(book);
    } else if (n) toast('Ungültige Seitenzahl');
  }
  if (v === 'delete') {
    if (await ask('Buch löschen?', `„${book.name}“ mit allen Liednummern, Marken und Klammern löschen? Das kann nicht rückgängig gemacht werden.`, 'Löschen', true)) {
      await db.del('files', id); await db.del('books', id); await forgetAudios(id);
      forgetDoc(id); forgetBands(id);
      for (const r of await db.all('bands')) if (String(r.key).startsWith(id + '|')) await db.del('bands', r.key);
    }
  }
  await refresh();
}

// Register importieren/exportieren
async function registerDialog(book) {
  const fileIn = el('input', { type: 'file', accept: '.json,.csv,.txt', hidden: true });
  const body = el('div', {},
    el('p', {}, 'Liednummern trägst du in der Notenansicht unter „✎ Vorbereiten → Liedanfang“ ein. Hier kannst du ein fertiges Register als Datei einlesen oder sichern.'),
    el('p', { class: 'meta' }, 'Format CSV: eine Zeile pro Lied „Nummer;Seite“ oder „Nummer;Seite;Position“ (Position 0–1 von oben).'),
    fileIn);
  const v = await dialog({
    title: 'Register: ' + book.name, body,
    buttons: [
      { label: 'Datei einlesen', value: 'import' },
      { label: 'Als Datei sichern', value: 'export' },
      { label: 'Register leeren', value: 'clear', danger: true },
      { label: 'Schließen', value: null, primary: true },
    ],
  });
  if (v === 'export') {
    download(`Register ${book.name}.json`, JSON.stringify(book.register, null, 1));
  } else if (v === 'clear') {
    if (await ask('Register leeren?', 'Alle Liednummern dieses Buchs entfernen?', 'Leeren', true)) {
      book.register = []; await saveBook(book);
    }
  } else if (v === 'import') {
    const file = await pickFile(fileIn);
    if (!file) return;
    const text = await file.text();
    const entries = parseRegister(text, book.pages);
    try { const j = JSON.parse(text); if (Number.isFinite(j.seitenOffset)) { book.pageOffset = j.seitenOffset; await saveBook(book); } } catch (_) {}
    if (!entries.length) { toast('Keine Einträge erkannt'); return; }
    const replace = await ask('Register einlesen', `${entries.length} Einträge gefunden. Vorhandenes Register (${book.register.length}) ersetzen?`, 'Ersetzen');
    if (!replace) return;
    book.register = entries;
    sortRegister(book);
    await saveBook(book);
    toast(`${entries.length} Liednummern eingelesen`);
  }
}

export function parseRegister(text, pages) {
  let out = [];
  try {
    const j = JSON.parse(text);
    const arr = Array.isArray(j) ? j : j.register;
    out = arr.map((e) => ({ num: String(e.num), page: Number(e.page), y: Number(e.y) || 0, ...(e.title ? { title: String(e.title) } : {}), ...(e.eg ? { eg: String(e.eg) } : {}) }));
  } catch (_) {
    for (const line of text.split(/\r?\n/)) {
      const parts = line.split(/[;\t]/).map((s) => s.trim());
      if (parts.length < 2 || !parts[0] || !/^\d+$/.test(parts[1])) continue;
      out.push({ num: parts[0], page: Number(parts[1]), y: parts[2] ? Number(parts[2].replace(',', '.')) || 0 : 0 });
    }
  }
  return out.filter((e) => e.num && e.page >= 1 && e.page <= pages);
}

// Liednummer von der Startseite aus: zuerst Hauptbuch, dann alle Bücher
// „Andere Sätze“: alle Sätze zum selben EG-Lied (z. B. Vorspiel zum Choral)
async function relatedSettings(book, piece) {
  if (!piece) { toast('Hier ist kein Lied eingetragen.'); return; }
  const idx = await egIndex();
  if (!idx) { toast('Kein Choralbuch mit Register gefunden.'); return; }
  const n = idx.egBooks.has(book.id) ? baseNum(piece.num) : (piece.eg ? baseNum(piece.eg) : egOfTitle(idx, piece.title));
  if (!n) { toast(`„${piece.title || 'Nr. ' + piece.num}“ ist keinem EG-Lied zugeordnet.`, 3000); return; }
  const hits = egHits(idx, n).filter((h) => !(h.book.id === book.id && h.page === piece.page && Math.abs(h.y - (piece.y || 0)) < 0.02));
  if (!hits.length) { toast(`Zu EG ${n} gibt es keine weiteren Sätze.`, 3000); return; }
  const t = (idx.titles.get(n) || [])[0];
  await egDialog(`EG ${n}${t ? ' – ' + t : ''}: andere Sätze`, hits, (h) => openBook(h.bookId, { page: h.page, y: h.y }));
}

async function globalJump() {
  const s = await getSettings();
  const books = (await listBooks()).filter((b) => !b.missing);
  if (!books.length) { toast('Bitte zuerst ein Buch importieren.'); return; }
  const main = books.find((b) => b.id === s.mainBook) || books[0];
  const n = await keypad('Liednummer', '', 'EG-Nummer: alle Sätze in allen Büchern (Hefte mit eigener Zählung über den Titel)');
  if (!n) return;
  const idx = await egIndex();
  const open = (h) => openBook(h.bookId, { page: h.page, y: h.y });
  if (idx) {
    const hits = egHits(idx, n);
    // gleiche Nummer in Heften mit eigener Zählung (nicht das EG-Lied)
    const other = [];
    for (const b of books) {
      if (idx.egBooks.has(b.id)) continue;
      const e = findEntry(b, n);
      if (e && !hits.some((h) => h.book.id === b.id && h.page === e.page)) other.push({ book: b, page: e.page, y: e.y || 0, num: e.num, title: e.title || '' });
    }
    if (!hits.length && !other.length) { toast(`Nr. ${n} ist noch in keinem Register eingetragen.`, 3000); return; }
    if (hits.length + other.length === 1) { const h = hits[0] || other[0]; await open({ bookId: h.book.id, page: h.page, y: h.y }); return; }
    const t = (idx.titles.get(baseNum(n)) || [])[0];
    await egDialog(hits.length ? `EG ${n}${t ? ' – ' + t : ''} · ${hits.length} ${hits.length === 1 ? 'Satz' : 'Sätze'}` : `Nr. ${n}`, hits, open,
      { label: `Nr. ${n} in Heften mit eigener Zählung (anderes Stück):`, hits: other });
    return;
  }
  // ohne Bezugsbuch: wie bisher nur nach Nummer
  const hits = [];
  for (const b of [main, ...books.filter((x) => x !== main)]) {
    const e = findEntry(b, n);
    if (e) hits.push({ book: b, page: e.page, y: e.y || 0, num: e.num, title: e.title || '' });
  }
  if (!hits.length) { toast(`Nr. ${n} ist noch in keinem Register eingetragen.`, 3000); return; }
  if (hits.length === 1) { await open({ bookId: hits[0].book.id, page: hits[0].page, y: hits[0].y }); return; }
  await egDialog(`Nr. ${n} – in ${hits.length} Büchern`, hits, open);
}

// ---------- Setlisten ----------
async function renderSetlists() {
  const list = $('#setlist-list');
  const sls = await listSetlists();
  list.replaceChildren();
  if (!sls.length) {
    list.append(el('li', { class: 'empty' }, 'Noch keine Setlisten. Lege eine an und füge Stücke aus beliebigen Büchern hinzu.'));
    return;
  }
  for (const sl of sls) {
    list.append(el('li', { class: 'card' },
      el('div', { class: 'grow' },
        el('div', { class: 'title' }, sl.name),
        el('div', { class: 'meta' }, `${sl.items.length} Stücke`)),
      el('div', { class: 'acts' },
        el('button', { class: 'btn primary', onclick: () => playSetlist(sl.id) }, 'Spielen'),
        el('button', { class: 'btn', onclick: () => heftFromSetlist(sl.id, true) }, 'Notenheft'),
        el('button', { class: 'btn', onclick: () => exportSetlist(sl.id) }, 'PDF'),
        el('button', { class: 'btn', onclick: () => scannerSetlist(sl.id) }, 'Scanner-PDF'),
        el('button', { class: 'btn', onclick: () => editSetlist(sl.id) }, 'Bearbeiten'))));
  }
}

async function newSetlist(silent) {
  const name = await promptText('Name der Setlist', '', 'z. B. Gottesdienst 24.12.');
  if (!name) return null;
  const sl = { id: newId(), name, items: [] };
  await saveSetlist(sl);
  if (!silent) { await renderSetlists(); editSetlist(sl.id); }
  return sl;
}

async function itemRange(item) {
  const book = await getBook(item.bookId);
  if (!book) return null;
  if (item.num) {
    const e = findEntry(book, item.num);
    if (e) return { bookId: book.id, from: { page: e.page, y: e.y }, to: pieceEnd(book, e), label: item.label };
  }
  return { bookId: book.id, from: item.from, to: item.to, label: item.label };
}

// PDF erzeugen und teilen/speichern (Notizen werden eingebrannt)
async function runExport(parts, filename) {
  let last = 0;
  try {
    const blob = await exportPdf(parts, viewer, (i, n) => {
      if (i === 0 || i === n || performance.now() - last > 1500) { last = performance.now(); toast(`PDF wird erstellt … ${i}/${n} Seiten`, 1800); }
    });
    const r = await shareOrDownload(blob, filename.replace(/[\/:*?"<>|]/g, '_'));
    if (r === 'downloaded') toast(`„${filename}“ gespeichert (Ordner „Downloads“)`, 4000);
  } catch (e) {
    console.error(e);
    toast('PDF-Export fehlgeschlagen: ' + e.message, 4000);
  }
}

async function exportSetlist(id) {
  const sl = await getSetlist(id);
  const parts = [];
  for (const it of sl.items) for (const r of await itemRanges(it)) parts.push(r.step ? { ...r, label: `${r.label} · ${r.step}` } : r);
  if (!parts.length) { toast('Die Setlist ist leer.'); return; }
  await runExport(parts, `${sl.name}.pdf`);
}

// Notenheft aus einer Setlist: eigene Kopie der Seiten unter „Hefte & Programme“, in der gemalt werden darf.
// Die Original-Bücher bleiben sauber. Vorhandene Zeichnungen werden eingebrannt; Sprungzeichen, Wiederholungs-
// marken und Klammern gehen als echte Zeichen mit (Spielfolge funktioniert im Heft weiter).
async function heftFromSetlist(id, open) {
  const sl = await getSetlist(id);
  const parts = [];
  for (const it of sl.items) for (const r of await itemRanges(it)) parts.push({ ...r, title: r.step ? `${r.label} · ${r.step}` : (r.label || '') });
  if (!parts.length) { toast('Die Setlist ist leer.'); return null; }
  const ok = await dialog({
    title: 'Notenheft anlegen',
    body: el('div', {},
      el('p', {}, `Aus „${sl.name}“ wird ein eigenes Notenheft (unter „Hefte & Programme“). Darin darfst du malen, Zeichen setzen, einfügen usw. – die Original-Bücher bleiben unverändert.`),
      el('p', { class: 'meta' }, 'Später geänderte Setlists ändern das Heft nicht; dann einfach ein neues anlegen.')),
    buttons: [{ label: 'Abbrechen', value: false }, { label: 'Anlegen', value: true, primary: true }],
  });
  if (!ok) return null;
  // gleiche Seiten wie beim PDF: Notenzeilen zusammengesetzt, ein Stück passt möglichst auf eine Seite
  const pages = await layoutParts(parts);
  let blob, last = 0;
  try {
    blob = await exportLayout(pages, viewer, (i, n) => {
      if (i === 0 || i === n || performance.now() - last > 1500) { last = performance.now(); toast(`Notenheft wird erstellt … ${i}/${n} Seiten`, 1800); }
    }, { skip: (n) => n.type === 'nav' });
  } catch (e) { console.error(e); toast('Notenheft ging nicht: ' + e.message, 4000); return null; }
  const heftId = await importPdf(blob, `${sl.name} (Notenheft).pdf`, 'heft');
  if (!heftId) return null;
  const heft = await getBook(heftId);
  // Stücke der Setlist als Register (Nummer = Platz in der Setlist)
  heft.register = [];
  pages.forEach((pg, j) => {
    if (pg.part == null) return;
    const part = parts[pg.part];
    heft.register.push({ num: String(heft.register.length + 1), page: j + 1, y: 0, ...(part.title ? { title: part.title } : {}) });
  });
  // Sprungzeichen, Wiederholungsmarken, Klammern auf die neuen Seiten umrechnen
  // (jeder Zeilenstreifen it liegt auf der neuen Seite bei top/hh, waagerecht bei x0 mit Maßstab xs)
  const books = new Map();
  const src = async (bid) => { if (!books.has(bid)) books.set(bid, await getBook(bid)); return books.get(bid); };
  const strips = pages.flatMap((pg, j) => pg.items.map((it) => ({ ...it, j, ph: pg.h })));
  const inStrip = (it, page, y) => page === it.page && y >= it.y0 - 0.001 && (y < it.y1 || it.y1 >= 1);
  const r4 = (v) => Math.round(v * 10000) / 10000;
  const mapY = (it, y) => r4((it.top + ((y - it.y0) / (it.y1 - it.y0)) * it.hh) / it.ph);
  const mapX = (it, x) => r4(it.x0 + x * it.xs);
  heft.notes = []; heft.marks = []; heft.brackets = [];
  for (const [q0, it] of strips.entries()) {
    const b = await src(it.bookId);
    if (!b) continue;
    const k = it.hh / (it.y1 - it.y0) / it.ph;   // Seitenhöhen-Anteile alt → neu
    for (const n of b.notes || []) {
      if (n.type !== 'nav' || !inStrip(it, n.page, n.y + (n.h || 0) / 2)) continue;
      heft.notes.push({ ...n, id: newId(), page: it.j + 1, x: mapX(it, n.x), y: mapY(it, n.y), sp: n.sp * k, ...(n.h ? { h: n.h * k } : {}), ...(n.hw ? { hw: n.hw * it.xs } : {}) });
    }
    for (const m of b.marks || []) {
      if (!m.pts || !m.pts.length || !inStrip(it, m.page, m.pts[0][1])) continue;
      heft.marks.push({ ...m, id: newId(), page: it.j + 1, pts: m.pts.map(([x, y]) => [mapX(it, x), mapY(it, y)]) });
    }
    for (const br of b.brackets || []) {
      if (!br.start || !inStrip(it, br.start.page, br.start.y)) continue;
      // Ende im selben oder einem der folgenden Streifen desselben Buchs suchen
      for (let q = q0; q < strips.length && strips[q].bookId === it.bookId; q++) {
        if (inStrip(strips[q], br.end.page, br.end.y)) {
          heft.brackets.push({ ...br, id: newId(), start: { page: it.j + 1, y: mapY(it, br.start.y) }, end: { page: strips[q].j + 1, y: mapY(strips[q], br.end.y) } });
          break;
        }
      }
    }
  }
  await saveBook(heft);
  await refresh();
  toast(`Notenheft „${heft.name}“ angelegt – hier darf gemalt werden`, 3500);
  if (open) openBook(heftId, { page: 1, y: 0 });
  return heftId;
}

async function scannerSetlist(id) {
  const sl = await getSetlist(id);
  const ranges = [];
  for (const it of sl.items) for (const r of await itemRanges(it)) ranges.push(r.step ? { ...r, label: `${r.label} · ${r.step}` } : r);
  if (!ranges.length) { toast('Die Setlist ist leer.'); return; }
  await scannerPdf(ranges, sl.name);
}

// Spielfolge-PDF für die Notenscanner-App: Vorschau, dann teilen/speichern
async function scannerPdf(ranges, name) {
  const items = [];
  for (let r of ranges) {
    const book = await getBook(r.bookId);
    if (!book || book.missing) continue;
    // Fehlt im Register der nächste Liedanfang, reicht das „Stück“ bis zum nächsten bekannten Eintrag –
    // womöglich hunderte Seiten. Dann nachfragen, bis zu welcher Seite das Stück geht.
    const last = r.to.y > 0.02 ? r.to.page : r.to.page - 1;
    if (last - r.from.page + 1 > 4) {
      const inp = el('input', { class: 'inp', inputmode: 'numeric', value: String(printedPage(book, Math.min(last, r.from.page + 1))) });
      const v = await dialog({
        title: 'Wo endet das Stück?',
        body: el('div', {},
          el('p', {}, `„${r.label || book.name}“ reicht laut Register von Seite ${printedPage(book, r.from.page)} bis ${printedPage(book, last)} – vermutlich fehlt der nächste Liedanfang im Register.`),
          el('label', { class: 'field' }, el('span', {}, 'Letzte Seite des Stücks (gedruckte Seitenzahl)'), inp)),
        buttons: [{ label: 'Abbrechen', value: null }, { label: 'Weiter', value: () => inp.value, primary: true }],
        onOpen: () => setTimeout(() => inp.select(), 50),
      });
      if (v == null) return;
      const off = printedPage(book, r.from.page) - r.from.page;
      const endPdf = Math.max(r.from.page, Math.min(book.pages, Number(v) - off || r.from.page));
      r = { ...r, to: { page: endPdf + 1, y: 0 } };
    }
    items.push({ range: r, book, title: r.label || book.name });
  }
  if (!items.length) return;
  let res;
  try {
    toast('Spielfolge-PDF wird vorbereitet …', 2500);
    let last = 0;
    res = await buildScannerPages(items, (msg) => {
      if (performance.now() - last > 1500) { last = performance.now(); toast(msg, 1800); }
    });
  } catch (e) {
    console.error(e);
    toast('Spielfolge-PDF fehlgeschlagen: ' + e.message, 4000);
    return;
  }
  if (!res.pages.length) { toast('Keine Takte gefunden.'); return; }
  const prev = el('div', { class: 'sf-preview' }, ...res.pages.map((c) => {
    const img = el('img', { src: c.toDataURL('image/jpeg', 0.8), alt: 'Vorschau' });
    return img;
  }));
  const ok = await dialog({
    title: `Spielfolge-PDF: ${name}`,
    body: el('div', {},
      res.marks ? null : el('p', { class: 'sf-warn' }, 'Achtung: In diesem Stück sind keine orangen Sprungzeichen gesetzt. Die Noten stehen deshalb in gedruckter Reihenfolge, ohne ausgeschriebene Wiederholungen. Erst unter „✎ Vorbereiten → Sprungzeichen“ 𝄆 𝄇, Häuser, Segno, ⊕, D.C./D.S./Fine auf die gedruckten Zeichen legen.'),
      el('p', { class: 'meta' }, `${res.measures} Takte in Spielfolge auf ${res.pages.length} Seite${res.pages.length > 1 ? 'n' : ''}${res.marks ? ' (' + res.marks + ' Sprungzeichen)' : ''}. Wiederholungs- und Sprungzeichen sind entfernt. Bitte kurz prüfen, ob die Takte richtig geschnitten sind.`),
      prev),
    buttons: [{ label: 'Abbrechen', value: false }, { label: 'PDF teilen/speichern', value: true, primary: true }],
  });
  if (!ok) return;
  const blob = await grayPagesToPdf(res.pages.map(canvasToGray));
  const fn = `Spielfolge ${name}.pdf`.replace(/[\/:*?"<>|]/g, '_');
  const r = await shareOrDownload(blob, fn);
  if (r === 'downloaded') toast(`„${fn}“ gespeichert (Ordner „Downloads“)`, 4000);
}

// Bereiche eines Setlist-Eintrags. Ein „Lied mit Ablauf“ ({lied, steps}) liefert je Schritt einen Bereich,
// Orgel-Schritte (ohne Noten) hängen als Hinweis am folgenden Bereich.
async function stepRange(st) {
  const book = await getBook(st.bookId);
  if (!book || book.missing) return null;
  if (st.num) {
    const e = findEntry(book, st.num);
    if (e) return { bookId: book.id, from: { page: e.page, y: e.y }, to: pieceEnd(book, e) };
  }
  return st.from ? { bookId: book.id, from: st.from, to: st.to } : null;
}

async function itemRanges(it) {
  if (!it.steps) {
    const r = await itemRange(it);
    const b = r && await getBook(r.bookId);
    return r && b && !b.missing ? [{ ...r, note: it.note || '' }] : [];
  }
  const out = [];
  let organ = [];
  const head = `EG ${it.lied}${it.title ? ' ' + it.title : ''}`;
  for (const [si, st] of it.steps.entries()) {
    if (st.organ) { organ.push(st.what); continue; }
    const r = await stepRange(st);
    if (!r) continue;
    // Intonation nur bis zum Stempel „Liedbeginn“, Strophen erst ab dort (wirkt nur, wenn der Stempel gesetzt ist)
    if (/intonation/i.test(st.what)) r.introOnly = true;
    else if (!/vorspiel|nachspiel/i.test(st.what)) r.skipIntro = true;
    out.push({ ...r, si, label: head, step: st.what, sat: st.sat || '', organ, note: [st.note, it.note].filter(Boolean).join(' · ') });
    organ = [];
  }
  // Vorschau „danach …“ je Schritt
  const steps = it.steps;
  out.forEach((r, i) => {
    const nx = [];
    for (let j = r.si + 1; j < steps.length; j++) {
      nx.push(steps[j].organ ? `${steps[j].what} Orgel` : `${steps[j].what}${steps[j].sat && steps[j].sat !== r.sat ? ' ' + steps[j].sat : ''}`);
      if (!steps[j].organ) break;
    }
    r.next = nx.join(', ');
    r.stepNo = i + 1;
  });
  return out;
}

async function playSetlist(id) {
  const sl = await getSetlist(id);
  const ranges = [];
  let no = 0;
  for (const it of sl.items) {
    const rs = await itemRanges(it);
    if (!rs.length) continue;
    no++;
    for (const r of rs) ranges.push({ ...r, itemNo: no });
  }
  if (!ranges.length) { toast('Die Setlist ist leer.'); return; }
  for (const r of ranges) r.itemCount = no;
  await viewer.open({ title: sl.name, kind: 'setlist', ranges, setlistId: id });
}

// Notiz für einen Setlist-Eintrag
async function itemNoteDialog(it) {
  const note = el('input', { type: 'text', class: 'inp', value: it.note || '', placeholder: 'z. B. letzte Strophe forte' });
  const ok = await dialog({
    title: it.label || 'Stück',
    body: el('div', { class: 'settings-grid' }, el('label', {}, 'Notiz', note)),
    buttons: [{ label: 'Abbrechen', value: false }, { label: 'Speichern', value: true, primary: true }],
    onOpen: () => setTimeout(() => note.focus(), 50),
  });
  if (!ok) return false;
  it.note = note.value.trim();
  if (!it.note) delete it.note;
  return true;
}

// „Lied mit Ablauf“: EG-Nummer → Schritte (Vorspiel, Intonation, Strophen, Nachspiel) mit je einem Satz oder Orgel
async function liedDialog(item) {
  const idx = await egIndex();
  if (!idx) { toast('Noch kein Choralbuch mit Titeln im Register – EG-Nummern lassen sich nicht zuordnen.', 4000); return null; }
  let n = item && item.lied;
  if (!n) {
    n = await promptText('Lied mit Ablauf', '', 'EG-Nummer, z. B. 13');
    if (!n) return null;
    n = baseNum(n);
  }
  const hits = egHits(idx, n);
  if (!hits.length && !(item && item.steps && item.steps.length)) { toast(`EG ${n} steht in keinem Heft.`, 3000); return null; }
  const title = (idx.titles.get(n) || [])[0] || hits.find((h) => h.title)?.title || '';
  const satName = (h) => `${h.book.name}${h.num && h.how === 'nr' ? ' ' + h.num : ''}`;
  const opts = hits.map((h) => ({ bookId: h.book.id, num: h.how === 'nr' ? h.num : null, from: { page: h.page, y: h.y },
    to: h.how === 'nr' ? null : rangeEndAfter(h.book, { page: h.page, y: h.y }), sat: satName(h) }));
  const steps = item ? item.steps.map((st) => ({ ...st })) : [];
  for (const st of steps) {
    if (!st.organ && !opts.some((o) => o.bookId === st.bookId && o.from.page === st.from?.page)) opts.push({ ...st });
  }
  const pick = (re) => opts.find((o) => re.test(o.sat)) || opts[0];
  const setSat = (st, o) => { if (!o) { st.organ = true; delete st.bookId; delete st.num; delete st.from; delete st.to; delete st.sat; return; }
    delete st.organ; Object.assign(st, { bookId: o.bookId, num: o.num, from: o.from, to: o.to, sat: o.sat }); };
  const lastSat = () => { for (let i = steps.length - 1; i >= 0; i--) if (!steps[i].organ) return opts.find((o) => o.bookId === steps[i].bookId && o.from.page === steps[i].from.page); return null; };
  const add = (what) => {
    const st = { what };
    if (/vorspiel|nachspiel/i.test(what)) setSat(st, pick(/vorspiel/i));
    else if (/intonation/i.test(what)) setSat(st, pick(/choral/i));
    else setSat(st, lastSat() || pick(/choral/i));
    if (/vorspiel|intonation/i.test(what)) { const k = steps.findIndex((x) => /strophe/i.test(x.what)); steps.splice(k < 0 ? steps.length : k, 0, st); }
    else steps.push(st);
  };
  const strophes = () => steps.filter((x) => /^strophe/i.test(x.what)).length;
  const renumber = () => { let k = 0; for (const st of steps) if (/^strophe/i.test(st.what)) st.what = `Strophe ${++k}`; };
  if (!steps.length) add('Strophe 1');
  const list = el('ul', { class: 'sl-items lied-steps' });
  const draw = () => {
    list.replaceChildren(...steps.map((st, i) => {
      const sel = el('select', { class: 'inp', onchange: () => { setSat(st, sel.value === 'orgel' ? null : opts[Number(sel.value)]); } },
        ...opts.map((o, k) => el('option', { value: String(k), selected: !st.organ && o.bookId === st.bookId && o.from.page === st.from.page }, o.sat)),
        el('option', { value: 'orgel', selected: !!st.organ }, 'Orgel (keine Noten)'));
      const note = el('input', { type: 'text', class: 'inp', value: st.note || '', placeholder: 'Notiz', oninput: () => { st.note = note.value.trim(); if (!st.note) delete st.note; } });
      return el('li', { class: 'sl-item' },
        el('span', { class: 'lied-what' }, st.what),
        el('span', { class: 'grow lied-sat' }, sel, note),
        el('button', { class: 'btn small', disabled: i === 0, onclick: () => { [steps[i - 1], steps[i]] = [steps[i], steps[i - 1]]; renumber(); draw(); } }, '▲'),
        el('button', { class: 'btn small', onclick: () => { steps.splice(i, 1); renumber(); draw(); } }, '✕'));
    }));
  };
  draw();
  const body = el('div', {}, list,
    el('div', { class: 'row' },
      el('button', { class: 'btn primary', onclick: () => { add(`Strophe ${strophes() + 1}`); draw(); } }, '+ Strophe'),
      el('button', { class: 'btn', onclick: () => { add('Vorspiel'); draw(); } }, '+ Vorspiel'),
      el('button', { class: 'btn', onclick: () => { add('Intonation'); draw(); } }, '+ Intonation'),
      el('button', { class: 'btn', onclick: () => { add('Nachspiel'); draw(); } }, '+ Nachspiel')),
    el('p', { class: 'meta' }, 'Neue Strophen übernehmen den Satz der vorigen. „Orgel“ = keine Noten: beim Spielen erscheint ein Hinweis und schon die Noten des nächsten Satzes.'));
  const ok = await dialog({ title: `EG ${n}${title ? ' – ' + title : ''}`, body,
    buttons: [{ label: 'Abbrechen', value: false }, { label: 'Übernehmen', value: true, primary: true }] });
  if (!ok || !steps.some((st) => !st.organ)) return null;
  const out = item || {};
  Object.assign(out, { lied: n, title, steps, label: `EG ${n}${title ? ' – ' + title : ''}` });
  return out;
}

// Einfaches Setlist-Stück (über „Stück hinzufügen“ oder „+ Setlist“) in ein „Lied mit Ablauf“ umwandeln.
// Das Stück wird zum Satz der ersten Strophe; die EG-Nummer kommt aus Register, Verzeichnis oder Titel.
async function itemToLied(it) {
  const idx = await egIndex();
  if (!idx) { toast('Noch kein Choralbuch mit Titeln im Register – EG-Nummern lassen sich nicht zuordnen.', 4000); return null; }
  const book = await getBook(it.bookId);
  if (!book || book.missing) { toast('Das Buch zu diesem Stück fehlt.'); return null; }
  const e = it.num ? findEntry(book, it.num) : null;
  const from = e ? { page: e.page, y: e.y || 0 } : it.from;
  const t = from ? tocAt(book, from) : null;
  const tHere = t && t.page === from.page && Math.abs((t.y || 0) - (from.y || 0)) < 0.05 ? t : null;
  let n = null;
  if (e && idx.egBooks.has(book.id)) n = baseNum(e.num);
  else if (e && e.eg) n = baseNum(e.eg);
  else if (tHere && tHere.eg) n = baseNum(tHere.eg);
  else n = egOfTitle(idx, (e && e.title) || (tHere && tHere.t) || String(it.label || '').replace(/^.*?Nr\.\s*\S+\s*/, '').replace(/\s*\([^)]*\)\s*$/, ''));
  if (!n) {
    n = await promptText('EG-Nummer zu diesem Stück?', '', 'EG-Nummer, z. B. 13');
    if (!n) return null;
    n = baseNum(n);
  }
  const sat = `${book.name}${e && idx.egBooks.has(book.id) ? ' ' + e.num : ''}`;
  const step = { what: 'Strophe 1', bookId: book.id, num: e && idx.egBooks.has(book.id) ? e.num : null, from,
    to: e ? null : (it.to || rangeEndAfter(book, from)), sat };
  const cand = { lied: n, steps: [step], ...(it.note ? { note: it.note } : {}) };
  return await liedDialog(cand);
}

function liedSummary(it) {
  return it.steps.map((st) => `${st.what.replace('Strophe ', 'Str. ')}: ${st.organ ? 'Orgel' : st.sat}`).join(' · ');
}

async function editSetlist(id) {
  const sl = await getSetlist(id);
  const pane = $('#setlist-edit');
  $('#tab-setlists').hidden = true;
  pane.hidden = false;
  const books = await listBooks();
  const bookName = (bid) => (books.find((b) => b.id === bid) || {}).name || '(fehlt)';
  const save = async () => { await saveSetlist(sl); draw(); };
  const draw = () => {
    const items = el('ul', { class: 'sl-items' });
    sl.items.forEach((it, i) => {
      items.append(el('li', { class: 'sl-item' },
        el('span', { class: 'no' }, i + 1 + '.'),
        el('span', { class: 'grow' }, it.label || bookName(it.bookId),
          (it.steps || it.note) ? el('span', { class: 'sl-note' }, [it.steps ? liedSummary(it) : '', it.note || ''].filter(Boolean).join(' · ')) : null),
        el('button', { class: 'btn small', title: it.steps ? 'Ablauf bearbeiten' : 'Notiz', onclick: async () => { if (it.steps ? await liedDialog(it) : await itemNoteDialog(it)) save(); } }, '✎'),
        it.steps ? null : el('button', { class: 'btn small', title: 'In „Lied mit Ablauf“ umwandeln (Vorspiel, Strophen …)', onclick: async () => {
          const li = await itemToLied(it); if (li) { sl.items[i] = li; save(); } } }, '♪+'),
        el('button', { class: 'btn small', disabled: i === 0, onclick: () => { [sl.items[i - 1], sl.items[i]] = [sl.items[i], sl.items[i - 1]]; save(); } }, '▲'),
        el('button', { class: 'btn small', disabled: i === sl.items.length - 1, onclick: () => { [sl.items[i + 1], sl.items[i]] = [sl.items[i], sl.items[i + 1]]; save(); } }, '▼'),
        el('button', { class: 'btn small', onclick: () => { sl.items.splice(i, 1); save(); } }, '✕')));
    });
    pane.replaceChildren(
      el('div', { class: 'row' },
        el('button', { class: 'btn', onclick: () => { showTab('setlists'); renderSetlists(); } }, '← Zurück'),
        el('h2', { style: 'margin:0;flex:1' }, sl.name),
        el('button', { class: 'btn primary', onclick: () => playSetlist(sl.id) }, 'Spielen')),
      sl.items.length ? items : el('p', { class: 'empty' }, 'Noch keine Stücke.'),
      el('div', { class: 'row' },
        el('button', { class: 'btn primary', onclick: async () => { const it = await pickPieceDialog(books); if (it) { sl.items.push(it); save(); } } }, '+ Stück hinzufügen'),
        el('button', { class: 'btn primary', onclick: async () => { const it = await liedDialog(null); if (it) { sl.items.push(it); save(); } } }, '+ Lied mit Ablauf'),
        el('button', { class: 'btn', onclick: async () => { const n = await promptText('Neuer Name', sl.name); if (n) { sl.name = n; save(); } } }, 'Umbenennen'),
        el('button', { class: 'btn danger', onclick: async () => {
          if (await ask('Setlist löschen?', `„${sl.name}“ löschen?`, 'Löschen', true)) {
            await db.del('setlists', sl.id); showTab('setlists'); renderSetlists();
          }
        } }, 'Löschen')),
      el('p', { class: 'meta' }, 'Stücke ohne Liednummer: im Dialog „Per Titel suchen“ oder in der Notenansicht „+ Setlist“.'));
  };
  draw();
}

async function pickPieceDialog(books) {
  const s = await getSettings();
  const usable = books.filter((b) => !b.missing);
  if (!usable.length) { toast('Keine Bücher vorhanden'); return null; }
  const sel = el('select', { class: 'inp' }, usable.map((b) => el('option', { value: b.id, selected: b.id === s.mainBook }, b.name)));
  const num = el('input', { class: 'inp', inputmode: 'decimal', placeholder: 'z. B. 319' });
  const body = el('div', {},
    el('label', { class: 'field' }, el('span', {}, 'Buch'), sel),
    el('label', { class: 'field' }, el('span', {}, 'Liednummer'), num));
  const v = await dialog({
    title: 'Stück hinzufügen', body,
    buttons: [
      { label: 'Abbrechen', value: null },
      { label: 'Per Titel suchen', value: 'search' },
      { label: 'Hinzufügen', value: () => ({ bookId: sel.value, num: num.value.trim() }), primary: true },
    ],
    onOpen: () => num.focus(),
  });
  if (v === 'search') {
    const hit = await new Promise((resolve) => {
      titleSearchDialog((h) => resolve(h)).then(() => setTimeout(() => resolve(null), 0));
    });
    if (!hit) return null;
    const book = usable.find((b) => b.id === hit.bookId) || await getBook(hit.bookId);
    const e = hit.num ? findEntry(book, hit.num) : null;
    if (e) return { bookId: book.id, num: e.num, from: { page: e.page, y: e.y }, to: pieceEnd(book, e), label: `${book.name} Nr. ${e.num}` };
    const from = { page: hit.page, y: hit.y || 0 };
    return { bookId: book.id, from, to: rangeEndAfter(book, from), label: `${hit.title} (${book.name})` };
  }
  if (!v || !v.num) return null;
  const book = usable.find((b) => b.id === v.bookId);
  const e = findEntry(book, v.num);
  if (!e) { toast(`Nr. ${v.num} steht nicht im Register von „${book.name}“.`, 3000); return null; }
  return { bookId: book.id, num: e.num, from: { page: e.page, y: e.y }, to: pieceEnd(book, e), label: `${book.name} Nr. ${e.num}` };
}

async function addToSetlistDialog(range) {
  const sls = await listSetlists();
  const sel = el('select', { class: 'inp' },
    sls.map((s) => el('option', { value: s.id }, s.name)),
    el('option', { value: '__new' }, '+ Neue Setlist …'));
  const v = await dialog({
    title: 'Zur Setlist hinzufügen',
    body: el('div', {}, el('p', {}, range.label), sel),
    buttons: [{ label: 'Abbrechen', value: null }, { label: 'Hinzufügen', value: () => sel.value, primary: true }],
  });
  if (!v) return;
  let sl = v === '__new' ? await newSetlist(true) : await getSetlist(v);
  if (!sl) return;
  sl.items.push({ bookId: range.bookId, num: range.num || null, from: range.from, to: range.to, label: range.label });
  await saveSetlist(sl);
  toast(`Zu „${sl.name}“ hinzugefügt`);
}

// ---------- Einstellungen ----------
async function settingsDialog() {
  const s = await getSettings();
  const keyName = (k) => (k === ' ' ? 'Leertaste' : k);
  const keyList = (arr) => el('div', { class: 'keylist' }, arr.map((k, i) =>
    el('span', { class: 'key' }, keyName(k), el('button', { title: 'entfernen', onclick: async () => { arr.splice(i, 1); await saveSettings({}); redraw(); } }, '×'))));
  let learning = null;
  const learnBox = el('div', { class: 'learn', hidden: true });
  const onKey = async (e) => {
    if (!learning) return;
    e.preventDefault(); e.stopPropagation();
    const arr = learning === 'next' ? s.keysNext : s.keysPrev;
    const other = learning === 'next' ? s.keysPrev : s.keysNext;
    const k = e.key === 'Unidentified' || !e.key ? e.code : e.key;
    if (!arr.includes(k)) arr.push(k);
    const oi = other.indexOf(k); if (oi >= 0) other.splice(oi, 1);
    await saveSettings({});
    learnBox.textContent = `Erkannt: „${keyName(k)}“ (Code ${e.code || '–'}) → ${learning === 'next' ? 'Weiter' : 'Zurück'}`;
    learning = null;
    setTimeout(redraw, 900);
  };
  document.addEventListener('keydown', onKey, true);
  const startLearn = (which) => {
    learning = which;
    learnBox.hidden = false;
    learnBox.textContent = `Jetzt die Taste am Pedal oder Ring für „${which === 'next' ? 'Weiter' : 'Zurück'}“ drücken …`;
  };
  const tz = el('input', { type: 'checkbox', checked: s.tapZones, onchange: (e) => saveSettings({ tapZones: e.target.checked }) });
  const sw = el('input', { type: 'checkbox', checked: s.swipe, onchange: (e) => saveSettings({ swipe: e.target.checked }) });
  const pc = el('input', { type: 'checkbox', checked: s.portraitCol ?? !!window.PoChorFeeder, onchange: (e) => saveSettings({ portraitCol: e.target.checked }) });
  const lf = el('input', { type: 'checkbox', checked: s.learn !== false, onchange: (e) => saveSettings({ learn: e.target.checked }) });
  const nextBox = el('div'), prevBox = el('div');
  const redraw = () => {
    nextBox.replaceChildren(el('strong', {}, 'Weiter blättern'), keyList(s.keysNext), el('button', { class: 'btn small', onclick: () => startLearn('next') }, 'Taste anlernen'));
    prevBox.replaceChildren(el('strong', {}, 'Zurück blättern'), keyList(s.keysPrev), el('button', { class: 'btn small', onclick: () => startLearn('prev') }, 'Taste anlernen'));
    learnBox.hidden = true;
  };
  redraw();
  const body = el('div', { class: 'settings-grid' },
    el('p', { class: 'app-version' }, `Po-Chor-Pro ${self.APP_VERSION || '?'} · Stand ${self.APP_DATE || '?'}`,
      canUpdate() ? el('button', { class: 'btn small', style: 'margin-left:10px', onclick: () => checkApkUpdate(false) }, 'Nach Update suchen') : null),
    el('p', { class: 'meta' }, 'Pedal (Lekato) und Ring (Nthree) melden sich wie eine Tastatur. Mit „Taste anlernen“ ordnest du ihre Tasten zu.'),
    nextBox, prevBox, learnBox,
    el('label', { class: 'check' }, tz, 'Tippen zum Blättern (linkes Drittel = zurück, Rest = weiter)'),
    el('label', { class: 'check' }, sw, 'Wischen zum Blättern'),
    el('p', { class: 'meta' }, 'Ein Ring, der Bildschirm-Tipps oder Wischer sendet, funktioniert über diese beiden Schalter.'),
    el('label', { class: 'check' }, pc, 'Breiter Bildschirm (PC, Tablet quer): Noten hochkant in der Mitte zeigen, wie auf einem Tablet im Hochformat'),
    el('label', { class: 'check' }, lf, 'Lernfragen: nach dem Schieben auf eine unbekannte Seite kurz nach Seitenzahl und Lied-Nr. fragen'),
    el('hr'),
    el('strong', {}, 'Sicherung'),
    el('p', { class: 'meta' }, 'Liednummern, Marken, Klammern und Setlisten werden in eine Datei gesichert (ohne PDFs). Beim Einlesen werden sie den Büchern wieder zugeordnet.'),
    el('div', { class: 'row' },
      el('button', { class: 'btn', onclick: () => exportBackup() }, 'Sicherung speichern'),
      el('button', { class: 'btn', onclick: () => importBackup() }, 'Sicherung einlesen'),
      el('button', { class: 'btn', onclick: () => importPack() }, 'Register-Paket einlesen')),
    el('hr'),
    el('strong', {}, 'Mit anderen teilen'),
    el('p', { class: 'meta' }, 'Hefte samt Register (und auf Wunsch Sprungzeichen) als eine Datei weitergeben, z. B. an den Chorleiter. Beim Empfänger werden Hefte am Inhalt der PDF erkannt, auch wenn sie anders heißen.'),
    el('div', { class: 'row' },
      el('button', { class: 'btn', onclick: () => exportShareDialog() }, 'Hefte teilen …'),
      el('button', { class: 'btn', onclick: async () => { const f = await pickFile(el('input', { type: 'file', accept: '.zip,application/zip' })); if (f && await importShare(f, { applyPack })) await refresh(); } }, 'Teilen-Paket einlesen')),
    el('hr'),
    window.PoChorFeeder ? null : linkSettings(),
    window.PoChorFeeder ? null : el('hr'),
    el('div', { class: 'row' },
      el('button', { class: 'btn', onclick: () => resetBands() }, 'Zeilenerkennung neu berechnen'),
      el('button', { class: 'btn', onclick: () => checkPdfsDialog() }, 'PDFs prüfen')));
  await dialog({ title: 'Einstellungen', body, buttons: [{ label: 'Fertig', value: true, primary: true }] });
  document.removeEventListener('keydown', onKey, true);
}

async function resetBands() {
  for (const r of await db.all('bands')) await db.del('bands', r.key);
  toast('Zeilen werden beim nächsten Öffnen neu erkannt. Bitte App neu laden.');
}

async function exportBackup() {
  const books = (await db.all('books')).map((r) => r.value);
  const data = {
    app: 'posaunenchor-noten', version: 1, exported: new Date().toISOString(),
    settings: await getSettings(), books, setlists: (await db.all('setlists')).map((r) => r.value),
  };
  const d = new Date();
  download(`Noten-Sicherung ${d.toISOString().slice(0, 10)}.json`, JSON.stringify(data));
}

async function importBackup() {
  const file = await pickFile(el('input', { type: 'file', accept: '.json' }));
  if (!file) return;
  let data;
  try { data = JSON.parse(await file.text()); } catch (_) { toast('Keine gültige Sicherungsdatei'); return; }
  if (data.app !== 'posaunenchor-noten') { toast('Keine Sicherung dieser App'); return; }
  if (!await ask('Sicherung einlesen', `${data.books.length} Bücher und ${data.setlists.length} Setlisten einlesen? Vorhandene Daten gleicher Bücher werden überschrieben.`, 'Einlesen')) return;
  for (const b of data.books) {
    const hasFile = !!(await db.get('files', b.id));
    b.missing = !hasFile;
    await saveBook(b);
  }
  for (const sl of data.setlists) await saveSetlist(sl);
  if (data.settings) {
    const { keysNext, keysPrev, tapZones, swipe, mode, spielfolge, mainBook } = data.settings;
    await saveSettings({ keysNext, keysPrev, tapZones, swipe, mode, spielfolge, mainBook });
  }
  toast('Sicherung eingelesen. Fehlende PDFs bitte neu importieren.', 3500);
  await refresh();
}

// ---------- Hilfen ----------
function download(name, text) {
  if (window.PoChorNative) { shareOrDownload(new Blob([text], { type: 'application/json' }), name, 'application/json'); return; }
  const a = el('a', { href: URL.createObjectURL(new Blob([text], { type: 'application/json' })), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function pickFile(input) {
  return new Promise((resolve) => {
    input.onchange = () => resolve(input.files[0] || null);
    input.click();
  });
}

// Für Tests am PC: PDF per URL importieren (z. B. aus dem Ordner lokal/)
window.notenApp = {
  applyPack, exportPdf,
  async importFromUrl(url, name) {
    const r = await fetch(url);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return importPdf(await r.blob(), name || decodeURIComponent(url.split('/').pop()));
  },
  async importRegister(bookId, text) {
    const book = await getBook(bookId);
    book.register = parseRegister(text, book.pages);
    sortRegister(book);
    await saveBook(book);
    await refresh();
    return book.register.length;
  },
  openBook, playSetlist, viewer, db,
  // Zeilenerkennung sichtbar machen (nur zur Kontrolle)
  async debugLines(bookId, pages) {
    const { getBands } = await import('./lines.js');
    const { renderPage } = await import('./pdf.js');
    document.getElementById('dbgwrap')?.remove();
    const wrap = el('div', { id: 'dbgwrap', style: 'position:fixed;inset:0;z-index:99;background:#888;display:flex;gap:4px;padding:4px;overflow:auto', onclick: () => wrap.remove() });
    document.body.append(wrap);
    for (const p of pages) {
      const src = await renderPage(bookId, p, 1000);
      const bands = await getBands(bookId, p);
      const c = el('canvas', { style: 'height:96vh' });
      c.width = src.width; c.height = src.height;
      const x = c.getContext('2d');
      x.drawImage(src, 0, 0);
      bands.forEach((b, i) => {
        x.fillStyle = i % 2 ? 'rgba(255,0,0,0.08)' : 'rgba(0,0,255,0.08)';
        x.fillRect(0, b.y0 * c.height, c.width, (b.y1 - b.y0) * c.height);
        x.strokeStyle = 'red'; x.lineWidth = 4;
        x.beginPath(); x.moveTo(0, b.y1 * c.height); x.lineTo(c.width, b.y1 * c.height); x.stroke();
      });
      wrap.append(c);
    }
  },
};

init();
