// Hefte mit anderen teilen (z. B. mit dem Chorleiter): Teilen-Paket als ZIP-Datei.
//
//   pochor.json  {typ:'po-chor-paket', version:1, buecher:[{id, name, pages, kind, pageOffset, register, toc, tocGeprueft?, regEntfernt?, notes?, marks?, brackets?, pdf?}]}
//   pdf/<id>.pdf  (wenn „PDFs mitschicken“ gewählt ist)
//
// Zuordnung über die Buch-ID: sie stammt aus dem Fingerabdruck der PDF-Datei. Dieselbe Datei hat also
// auch beim anderen dieselbe ID – auch wenn sie dort anders heißt. Vorhandenes wird nur ergänzt.
import { db } from './db.js';
import { listBooks, getBook, saveBook, emptyBook, sortRegister, getSettings, saveSettings, removeRegisterEntries } from './store.js';
import { el, toast, dialog } from './ui.js';
import { shareOrDownload } from './export.js';
import { forgetDoc } from './pdf.js';
import { forgetBands } from './lines.js';

// ---------- ZIP (ohne Kompression; PDFs sind ohnehin schon komprimiert) ----------
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export async function crc32(blob) {
  let c = 0xffffffff;
  const CH = 8 << 20;
  for (let o = 0; o < blob.size; o += CH) {
    const b = new Uint8Array(await blob.slice(o, o + CH).arrayBuffer());
    for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

async function makeZip(files, onProgress) {   // files: [{name, blob}]
  const enc = new TextEncoder();
  const parts = [], central = [];
  let off = 0;
  const d = new Date();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  for (const [i, f] of files.entries()) {
    onProgress && onProgress(i, files.length);
    const name = enc.encode(f.name), crc = await crc32(f.blob), size = f.blob.size;
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
    h.setUint16(10, time, true); h.setUint16(12, date, true); h.setUint32(14, crc, true);
    h.setUint32(18, size, true); h.setUint32(22, size, true); h.setUint16(26, name.length, true); h.setUint16(28, 0, true);
    parts.push(h.buffer, name, f.blob);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
    c.setUint16(10, 0, true); c.setUint16(12, time, true); c.setUint16(14, date, true); c.setUint32(16, crc, true);
    c.setUint32(20, size, true); c.setUint32(24, size, true); c.setUint16(28, name.length, true);
    c.setUint32(42, off, true);
    central.push(c.buffer, name);
    off += 30 + name.length + size;
  }
  const cdSize = central.reduce((s, p) => s + (p.byteLength ?? p.length), 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
  e.setUint32(12, cdSize, true); e.setUint32(16, off, true);
  return new Blob([...parts, ...central, e.buffer], { type: 'application/zip' });
}

async function readZip(file) {   // → Map name → Blob mit .crc/.want (nur unkomprimierte Einträge)
  const tailLen = Math.min(file.size, 66000);
  const tail = new DataView(await file.slice(file.size - tailLen).arrayBuffer());
  let p = -1;
  for (let i = tailLen - 22; i >= 0; i--) if (tail.getUint32(i, true) === 0x06054b50) { p = i; break; }
  if (p < 0) throw new Error('keine ZIP-Datei');
  const n = tail.getUint16(p + 10, true), cdSize = tail.getUint32(p + 12, true), cdOff = tail.getUint32(p + 16, true);
  const cd = new DataView(await file.slice(cdOff, cdOff + cdSize).arrayBuffer());
  const dec = new TextDecoder();
  const out = new Map();
  for (let i = 0, q = 0; i < n; i++) {
    if (cd.getUint32(q, true) !== 0x02014b50) throw new Error('ZIP beschädigt');
    const method = cd.getUint16(q + 10, true), crc = cd.getUint32(q + 16, true), size = cd.getUint32(q + 20, true);
    const nl = cd.getUint16(q + 28, true), xl = cd.getUint16(q + 30, true), cl = cd.getUint16(q + 32, true), lo = cd.getUint32(q + 42, true);
    const name = dec.decode(new Uint8Array(cd.buffer, q + 46, nl));
    q += 46 + nl + xl + cl;
    const lh = new DataView(await file.slice(lo, lo + 30).arrayBuffer());
    const start = lo + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
    if (method !== 0) { out.set(name, null); continue; }   // nicht von dieser App gepackt
    out.set(name, Object.assign(file.slice(start, start + size), { crc, want: size }));
  }
  return out;
}

// ---------- Exportieren ----------
const isPrep = (n) => n.type === 'nav';
const sizeText = (b) => b > 1e9 ? (b / 1e9).toFixed(1) + ' GB' : b > 1e6 ? Math.round(b / 1e6) + ' MB' : Math.max(1, Math.round(b / 1e3)) + ' kB';

export async function exportShareDialog() {
  const books = (await listBooks()).filter((b) => !b.archived);
  if (!books.length) { toast('Keine Hefte vorhanden.'); return; }
  const sizes = new Map();
  for (const b of books) { const f = b.missing ? null : await db.get('files', b.id); sizes.set(b.id, f ? f.size : 0); }
  const boxes = books.map((b) => ({ b, cb: el('input', { type: 'checkbox', checked: b.kind !== 'heft' }) }));
  const optPdf = el('input', { type: 'checkbox', checked: true });
  const optNav = el('input', { type: 'checkbox', checked: true });
  const optOwn = el('input', { type: 'checkbox' });
  const info = el('p', { class: 'meta' });
  const upd = () => {
    const sel = boxes.filter((x) => x.cb.checked);
    const bytes = optPdf.checked ? sel.reduce((s, x) => s + sizes.get(x.b.id), 0) : 0;
    info.textContent = `${sel.length} ${sel.length === 1 ? 'Heft' : 'Hefte'} · etwa ${sizeText(bytes + sel.length * 20000)}`;
  };
  for (const x of [...boxes.map((y) => y.cb), optPdf, optNav, optOwn]) x.addEventListener('change', upd);
  upd();
  const all = (v) => { for (const x of boxes) x.cb.checked = v; upd(); };
  const body = el('div', {},
    el('p', { class: 'meta' }, 'Register (Liednummern, Titel, Seitenzahlen) gehen immer mit. Beim Empfänger werden die Hefte über den Inhalt der PDF erkannt – auch wenn sie dort anders heißen.'),
    el('div', { class: 'row' }, el('button', { class: 'btn small', onclick: () => all(true) }, 'Alle'), el('button', { class: 'btn small', onclick: () => all(false) }, 'Keine')),
    el('ul', { class: 'share-list' }, ...boxes.map(({ b, cb }) => el('li', {}, el('label', { class: 'check' }, cb,
      `${b.name}`, el('span', { class: 'meta' }, ` · ${b.register.length} Nr.${b.missing ? ' · PDF fehlt' : ' · ' + sizeText(sizes.get(b.id))}`))))),
    el('label', { class: 'check' }, optPdf, 'PDFs mitschicken (nötig, wenn der andere die Hefte noch nicht hat)'),
    el('label', { class: 'check' }, optNav, 'Sprungzeichen mitschicken (orange Stempel)'),
    el('label', { class: 'check' }, optOwn, 'Eigene Eintragungen mitschicken (Stift, Text, Zeichen, Abdeckungen)'),
    info);
  const ok = await dialog({ title: 'Hefte teilen', body, buttons: [{ label: 'Abbrechen', value: false }, { label: 'Paket erstellen', value: true, primary: true }] });
  if (!ok) return;
  const sel = boxes.filter((x) => x.cb.checked).map((x) => x.b);
  if (!sel.length) return;
  const files = [], buecher = [];
  for (const b of sel) {
    const e = { id: b.id, name: b.name, pages: b.pages, kind: b.kind || 'book', register: b.register || [], toc: b.toc || [],
      ...(b.tocGeprueft ? { tocGeprueft: +b.tocGeprueft } : {}), ...(b.regEntfernt ? { regEntfernt: b.regEntfernt } : {}), ...(b.ohneRegister ? { ohneRegister: true } : {}) };
    if (b.pageOffset != null) e.pageOffset = b.pageOffset;
    const notes = (b.notes || []).filter((n) => (optNav.checked && isPrep(n)) || (optOwn.checked && !isPrep(n)));
    if (notes.length) e.notes = notes;
    if (optOwn.checked) { if (b.marks && b.marks.length) e.marks = b.marks; if (b.brackets && b.brackets.length) e.brackets = b.brackets; }
    if (optPdf.checked && !b.missing) {
      const f = await db.get('files', b.id);
      if (f) { e.pdf = `pdf/${b.id}.pdf`; files.push({ name: e.pdf, blob: f }); }
    }
    buecher.push(e);
  }
  files.unshift({ name: 'pochor.json', blob: new Blob([JSON.stringify({ typ: 'po-chor-paket', version: 1, erstellt: new Date().toISOString(), buecher })], { type: 'application/json' }) });
  let last = 0;
  const zip = await makeZip(files, (i, n) => { if (performance.now() - last > 1200) { last = performance.now(); toast(`Paket wird erstellt … ${i}/${n}`, 1500); } });
  const fn = `Po-Chor-Pro Hefte ${new Date().toISOString().slice(0, 10)}.zip`;
  const r = await shareOrDownload(zip, fn, 'application/zip');
  if (r === 'downloaded') toast(`„${fn}“ gespeichert (Ordner „Downloads“, ${sizeText(zip.size)})`, 4500);
}

// ---------- Einlesen ----------
const noteKey = (n) => [n.type, n.kind || n.stamp || '', n.page, Math.round((n.x || 0) * 500), Math.round((n.y || 0) * 500), n.text || ''].join('|');

// Daten aus dem Paket in ein Buch übernehmen (nur ergänzen)
function mergeInto(book, e) {
  let n = 0;
  if (e.ohneRegister && !book.ohneRegister) { book.ohneRegister = true; n++; }
  if (book.ohneRegister) {
    if (book.register.length || (book.toc || []).length) { book.register = []; book.toc = []; delete book.tocGeprueft; n++; }
    e = { ...e, register: [], toc: [], regEntfernt: [], tocGeprueft: 0 };
  }
  if (Array.isArray(e.regEntfernt) && e.regEntfernt.length && removeRegisterEntries(book, e.regEntfernt)) n++;
  const gone = new Set((book.regEntfernt || []).map((x) => String(x.num).toLowerCase() + '|' + x.page));
  const have = new Set((book.register || []).map((r) => String(r.num).toLowerCase()));
  for (const r of e.register || []) {
    const k = String(r.num).toLowerCase();
    if (gone.has(k + '|' + r.page)) continue;   // als falsch entfernt
    if (!have.has(k)) { book.register.push(r); have.add(k); n++; }
    else if (r.title || r.eg) {
      const m = book.register.find((x) => String(x.num).toLowerCase() === k);
      if (m && r.title && !m.title) { m.title = r.title; n++; }
      if (m && r.eg && !m.eg && m.page === r.page) { m.eg = r.eg; n++; }
    }
  }
  sortRegister(book);
  if (+(e.tocGeprueft || 0) > +(book.tocGeprueft || 0) && (e.toc || []).length) {
    book.toc = e.toc; book.tocGeprueft = +e.tocGeprueft; n++;   // neuer geprüfter Stand ersetzt das alte Verzeichnis
  } else if (!book.tocGeprueft && !e.tocGeprueft) {
    const tk = (x) => x.page + '|' + String(x.t).toLowerCase();
    const toc = book.toc || [];
    const ht = new Set(toc.map(tk));
    const addToc = (e.toc || []).filter((x) => !ht.has(tk(x)));
    if (addToc.length) { book.toc = [...toc, ...addToc]; n += addToc.length; }
  }
  if (book.pageOffset == null && e.pageOffset != null) { book.pageOffset = e.pageOffset; n++; }
  const hn = new Set((book.notes || []).map(noteKey));
  for (const x of e.notes || []) if (!hn.has(noteKey(x))) { book.notes.push(x); n++; }
  for (const k of ['marks', 'brackets']) if ((!book[k] || !book[k].length) && e[k] && e[k].length) { book[k] = e[k]; n++; }
  return n;
}

// Wartende Daten (Paket ohne PDF) beim späteren PDF-Import übernehmen
export async function applyPending(book) {
  const p = await db.get('settings', 'sharePending');
  if (!p || !p[book.id]) return false;
  mergeInto(book, p[book.id]);
  delete p[book.id];
  await db.put('settings', 'sharePending', p);
  await saveBook(book);
  return true;
}

export async function importShare(file, hooks = {}) {
  let entries;
  try { entries = await readZip(file); } catch (e) { toast('Kein Teilen-Paket: ' + e.message, 3500); return false; }
  const j = entries.get('pochor.json');
  let pack = null;
  try { pack = j && JSON.parse(await j.text()); } catch (_) {}
  if (!pack || pack.typ !== 'po-chor-paket') { toast('Kein Teilen-Paket von Po-Chor-Pro.'); return false; }
  let neu = 0, ergaenzt = 0, wartet = 0, repariert = 0;
  const kaputt = [];
  const pending = (await db.get('settings', 'sharePending')) || {};
  for (const [i, e] of pack.buecher.entries()) {
    toast(`Paket wird eingelesen … ${i + 1}/${pack.buecher.length}`, 1500);
    let book = await getBook(e.id);
    const stored = await db.get('files', e.id);
    let hasFile = !!stored;
    const part = e.pdf ? entries.get(e.pdf) : null;
    // PDF aus dem Paket ganz in den Speicher lesen und mit der Prüfsumme vergleichen
    // (Safari speichert Ausschnitte einer Datei sonst unzuverlässig)
    let pdf = null, fixed = false;
    if (part) {
      const bytes = await part.arrayBuffer();
      const blob = new Blob([bytes], { type: 'application/pdf' });
      if (bytes.byteLength !== part.want || await crc32(blob) !== part.crc) { kaputt.push(e.name); continue; }
      pdf = blob;
      // vorhandene PDF beschädigt (z. B. von einem früheren Einlesen)? Dann ersetzen
      if (stored && (stored.size !== part.want || await crc32(stored) !== part.crc)) { hasFile = false; repariert++; fixed = true; }
    }
    if (!hasFile && pdf) {
      await db.put('files', e.id, pdf);
      forgetDoc(e.id); if (fixed) await forgetBands(e.id);
      if (!book) { book = emptyBook(e.id, e.name, e.pages); book.kind = e.kind === 'heft' ? 'heft' : 'book'; }
      book.missing = false;
      mergeInto(book, e);
      await saveBook(book);
      if (!fixed) neu++;
    } else if (book && hasFile) {
      if (mergeInto(book, e)) { await saveBook(book); ergaenzt++; }
    } else {
      // PDF fehlt hier und ist nicht im Paket: merken, beim Import der PDF übernehmen
      pending[e.id] = e;
      wartet++;
    }
  }
  await db.put('settings', 'sharePending', pending);
  // Paket vom Feeder („An Cloud-Ordner senden“): Register-Paket mitgeliefert – merken und anwenden
  const rp = entries.get('register-paket.json');
  if (rp && hooks.applyPack) {
    try {
      const reg = JSON.parse(await rp.text());
      if (reg && reg.buecher) {
        await db.put('settings', 'registerPack', reg);
        for (const e of pack.buecher) { const b = await getBook(e.id); if (b && !b.missing) await hooks.applyPack(b, reg); }
      }
    } catch (e) { console.warn('Register-Paket im Teilen-Paket', e); }
  }
  const s = await getSettings();
  if (!s.mainBook && neu) {
    const first = pack.buecher.find((e) => e.kind !== 'heft' && /choral/i.test(e.name)) || pack.buecher.find((e) => e.kind !== 'heft');
    if (first) await saveSettings({ mainBook: first.id });
  }
  const names = wartet ? pack.buecher.filter((e) => pending[e.id]).map((e) => e.name) : [];
  await dialog({
    title: 'Teilen-Paket eingelesen',
    body: el('div', {},
      kaputt.length ? el('p', { class: 'sf-warn' }, `Beschädigt im Paket (nicht übernommen): ${kaputt.join(', ')}. Bitte das Paket neu erstellen und erneut senden.`) : null,
      repariert ? el('p', {}, `${repariert} beschädigte ${repariert === 1 ? 'PDF wurde' : 'PDFs wurden'} durch die Fassung aus dem Paket ersetzt.`) : null,
      el('p', {}, [neu ? `${neu} ${neu === 1 ? 'Heft' : 'Hefte'} neu angelegt.` : '', ergaenzt ? `${ergaenzt} vorhandene ergänzt (Register, Zeichen).` : '', (!neu && !ergaenzt && !wartet && !repariert && !kaputt.length) ? 'Alles war schon vorhanden.' : ''].filter(Boolean).join(' ')),
      wartet ? el('p', {}, `${wartet} ${wartet === 1 ? 'Heft fehlt' : 'Hefte fehlen'} hier noch als PDF. Sobald du ${wartet === 1 ? 'es' : 'sie'} importierst, wird das Register automatisch übernommen – egal, wie die Datei heißt:`) : null,
      wartet ? el('ul', {}, ...names.map((n) => el('li', {}, n))) : null),
  });
  return true;
}

// ---------- PDFs prüfen (Fehlersuche, z. B. auf dem iPad) ----------
// Zeigt je Buch Größe, Prüfsumme und ob sich jede Seite öffnen lässt. Gleiche Prüfsumme auf zwei Geräten
// = gleiche Datei; dann liegt ein Fehler am Gerät, nicht an der Datei.
export async function checkPdfsDialog() {
  const { openPdfData } = await import('./pdf.js');
  const list = el('ul', { class: 'share-list' });
  const ua = navigator.userAgent.match(/(iPad|iPhone|Android|Windows|Mac OS X)[^;)]*/);
  const head = el('p', { class: 'meta' }, `${self.APP_VERSION || ''} · ${ua ? ua[0].replace(/_/g, '.') : navigator.platform}`);
  let stop = false;
  const run = async () => {
    for (const b of await listBooks()) {
      if (stop) return;
      const li = el('li', {}, `${b.name}: wird geprüft …`);
      list.append(li);
      const f = b.missing ? null : await db.get('files', b.id);
      if (!f) { li.textContent = `${b.name}: keine PDF gespeichert`; continue; }
      const crc = (await crc32(f)).toString(16).padStart(8, '0').toUpperCase();
      const raw = await db.isRaw('files', b.id);
      const info = `${b.name}: ${(f.size / 1e6).toFixed(2)} MB · Prüfsumme ${crc} · ${raw ? 'Daten' : 'Blob'}`;
      let doc = null;
      try {
        doc = await openPdfData(new Uint8Array(await f.arrayBuffer()));
        const bad = [];
        for (let p = 1; p <= doc.numPages && !stop; p++) {
          try { await doc.getPage(p); } catch (e) { bad.push(p); if (bad.length === 1) li.dataset.err = e.message; }
          if (p % 25 === 0) li.textContent = `${info} · Seite ${p}/${doc.numPages} …`;
        }
        const pages = doc.numPages === b.pages ? `${doc.numPages} Seiten` : `${doc.numPages} Seiten (erwartet ${b.pages})`;
        li.textContent = bad.length
          ? `✗ ${info} · ${pages} · ${bad.length} Seiten fehlerhaft, erste: ${bad[0]} (${li.dataset.err})`
          : `✓ ${info} · ${pages} in Ordnung`;
        if (bad.length) li.className = 'sf-warn';
      } catch (e) {
        li.textContent = `✗ ${info} · lässt sich nicht öffnen: ${e.message}`; li.className = 'sf-warn';
      } finally { if (doc) doc.destroy(); }
    }
    list.append(el('li', { class: 'meta' }, 'Fertig.'));
  };
  run();
  await dialog({ title: 'PDFs prüfen', body: el('div', {}, head, list), buttons: [{ label: 'Schließen', value: null }] });
  stop = true;
}
