// PDF-Export: Seiten (oder Ausschnitte) mit eingebrannten Notizen als neue PDF-Datei.
// Ohne fremde Bibliothek: Jede Seite wird als Graustufenbild (verlustfrei, Flate) eingebettet.
import { renderPage, pageAspect } from './pdf.js';
import { getBands } from './lines.js';
import { getBook } from './store.js';
import { Stream } from './stream.js';

const EXPORT_WIDTH = 1650;   // Pixel pro Seitenbreite (≈ 200 dpi bei A4)
const PT_WIDTH = 595;        // PDF-Seitenbreite in Punkten (A4)

// parts: [{bookId, from:{page,y}, to:{page,y}}] – „to“ ist ausschließlich (y=0 → Seite davor endet)
// viewer: für das Zeichnen der Notizen (gleiche Darstellung wie am Bildschirm)
export async function exportPdf(parts, viewer, onProgress) {
  return exportLayout(await layoutParts(parts), viewer, onProgress);
}

const A4 = 1.414;      // Seitenhöhe in Seitenbreiten
const PAD = 0.02;      // Rand oben/unten
const GAP = 0.02;      // Abstand zwischen Zeilen verschiedener Originalseiten
const MIN_SHRINK = 0.82;

// Stücke wie in der Anzeige setzen: die Notenzeilen (Bänder) eines Stücks werden untereinander
// auf neue Seiten gestellt (Seitenränder fallen weg). Passt ein Stück verkleinert (bis 82 %) auf
// eine Seite, kommt es ganz darauf – sonst wird zeilenweise umbrochen. Jedes Stück beginnt auf
// einer neuen Seite. Ergebnis: [{h, part, items:[{bookId, page, y0, y1, x0, xs, top, hh}]}]
// (alle Maße in Seitenbreiten; part = Index des Stücks, nur auf seiner ersten Seite gesetzt)
export async function layoutParts(parts) {
  const out = [];
  for (const [pi, part] of parts.entries()) {
    const strips = await partStrips(part);
    if (!strips.length) continue;
    let total = 0;
    strips.forEach((st, i) => { st.gap = i && st.page !== strips[i - 1].page ? GAP : 0; total += st.gap + st.h; });
    const room = A4 - 2 * PAD;
    let scale = 1;
    if (total > room && total * MIN_SHRINK <= room) scale = room / total;
    let page = null, first = true;
    for (const st of strips) {
      const h = st.h * scale;
      if (page && page.y + st.gap * scale + h > room + PAD) page = null;
      if (!page) { page = { items: [], y: PAD }; if (first) page.part = pi; first = false; out.push(page); }
      else page.y += st.gap * scale;
      const xs = h > room ? scale * room / h : scale;   // einzelne Riesenzeile: auf die Seite einpassen
      const hh = st.h * xs;
      page.items.push({ bookId: part.bookId, page: st.page, y0: st.y0, y1: st.y1, x0: (1 - xs) / 2, xs, top: page.y, hh });
      page.y += hh;
    }
  }
  for (const p of out) { p.h = Math.max(p.y + PAD, 0.05); delete p.y; }
  return out;
}

// Zeilenstreifen eines Stücks (wie der Notenstrom sie zeigt); ohne erkannte Zeilen: Seitenausschnitte
async function partStrips(part) {
  const book = await getBook(part.bookId);
  if (!book) return [];
  const strips = [];
  try {
    const st = new Stream([{ bookId: part.bookId, pages: book.pages, from: part.from, to: part.to }]);
    for (let c = st.segments.length ? await st.firstOf(0) : null; c; c = await st.next(c)) {
      const b = await st.band(c);
      if (b.y1 > b.y0) strips.push({ page: c.page, y0: b.y0, y1: b.y1 });
    }
  } catch (e) { console.warn('Zeilen nicht erkannt, ganze Seiten', e); strips.length = 0; }
  if (!strips.length) {
    const last = Math.min(part.to.y > 0.001 ? part.to.page : part.to.page - 1, book.pages);
    for (let p = part.from.page; p <= last; p++) {
      strips.push({ page: p, y0: p === part.from.page ? part.from.y : 0, y1: p === part.to.page ? part.to.y : 1 });
    }
  }
  for (const s of strips) s.h = (s.y1 - s.y0) * await pageAspect(part.bookId, s.page);
  return strips;
}

// Gesetzte Seiten (layoutParts) mit eingebrannten Notizen als PDF
export async function exportLayout(pages, viewer, onProgress, opts = {}) {
  const imgs = [];
  let cache = null;
  for (let i = 0; i < pages.length; i++) {
    onProgress && onProgress(i, pages.length);
    const pg = pages[i];
    const W = EXPORT_WIDTH, H = Math.round(pg.h * W);
    const out = document.createElement('canvas');
    out.width = W; out.height = H;
    const ctx = out.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
    let color = false;
    for (const it of pg.items) {
      const key = it.bookId + '|' + it.page;
      if (!cache || cache.key !== key) cache = { key, ...(await pageCanvasWithNotes(it.bookId, it.page, W, viewer, opts.skip)) };
      const sy = it.y0 * cache.H, sh = (it.y1 - it.y0) * cache.H;
      ctx.drawImage(cache.canvas, 0, sy, cache.W, sh, it.x0 * W, it.top * W, it.xs * W, it.hh * W);
      color = color || hasColor(cache.notes);
    }
    imgs.push(await encode(ctx, W, H, color));
  }
  onProgress && onProgress(pages.length, pages.length);
  return buildPdf(imgs);
}

// pages: [{bookId, page, y0, y1, rot}] oder {blank: true}; rot in Grad (0, 90, 180, 270)
export async function exportPages(pages, viewer, onProgress, opts = {}) {
  const imgs = [];
  for (let i = 0; i < pages.length; i++) {
    onProgress && onProgress(i, pages.length);
    imgs.push(await renderWithNotes(pages[i], viewer, opts.skip));
  }
  onProgress && onProgress(pages.length, pages.length);
  return buildPdf(imgs);
}

// Ganze Seite mit Notizen in eine Leinwand zeichnen
// skip(n): diese Notizen nicht einbrennen (z. B. Sprungzeichen, die als echte Zeichen mitgehen)
export async function pageCanvasWithNotes(bookId, page, width, viewer, skip) {
  const book = await getBook(bookId);
  const src = await renderPage(bookId, page, width);
  const W = src.width, H = src.height;
  const full = document.createElement('canvas');
  full.width = W; full.height = H;
  const ctx = full.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(src, 0, 0);
  const notes = (book.notes || []).filter((n) => n.page === page && !(skip && skip(n)));
  if (notes.length && viewer) {
    await viewer.preloadImages(notes);
    const bands = await getBands(bookId, page).catch(() => []);
    const band = { y0: 0, y1: 1, page, lines: bands.flatMap((b) => b.lines || []), space: bands[0] && bands[0].space };
    const it = { band, top: 0, h: H, scale: 1 };
    const m = { x: (x) => x * W, y: (y) => y * H };
    for (const n of notes) viewer.drawNote(n, it, 0, W, src, m, ctx);
  }
  return { canvas: full, ctx, notes, W, H };
}

async function renderWithNotes(pg, viewer, skip) {
  if (pg.blank) {
    const W = EXPORT_WIDTH, h = Math.round(EXPORT_WIDTH * 1.414);
    return { w: W, h, data: await deflate(new Uint8Array(W * h).fill(255)) };
  }
  const { canvas, notes, W: FW, H } = await pageCanvasWithNotes(pg.bookId, pg.page, EXPORT_WIDTH, viewer, skip);
  // Ausschnitt (Stückanfang/-ende mitten auf der Seite, geteilte Seite)
  const top = Math.max(0, Math.floor((pg.y0 || 0) * H)), bottom = Math.min(H, Math.ceil((pg.y1 == null ? 1 : pg.y1) * H));
  const ch = Math.max(1, bottom - top);
  const rot = ((pg.rot || 0) % 360 + 360) % 360;
  const out = document.createElement('canvas');
  const turned = rot === 90 || rot === 270;
  out.width = turned ? ch : FW; out.height = turned ? FW : ch;
  const octx = out.getContext('2d', { willReadFrequently: true });
  octx.translate(out.width / 2, out.height / 2);
  octx.rotate((rot * Math.PI) / 180);
  octx.drawImage(canvas, 0, top, FW, ch, -FW / 2, -ch / 2, FW, ch);
  return encode(octx, out.width, out.height, hasColor(notes));
}

// Farbig nur, wenn farbige Notizen auf der Seite sind (sonst Graustufen: kleinere Datei)
const hasColor = (notes) => notes.some((n) => (n.color && !/^#(111|000)/i.test(n.color)) || n.type === 'img' || n.type === 'nav');

async function encode(octx, W, h, color) {
  const data = octx.getImageData(0, 0, W, h).data;
  if (color) {
    const rgb = new Uint8Array(W * h * 3);
    for (let i = 0, j = 0; j < rgb.length; i += 4, j += 3) { rgb[j] = data[i]; rgb[j + 1] = data[i + 1]; rgb[j + 2] = data[i + 2]; }
    return { w: W, h, color: true, data: await deflate(rgb) };
  }
  const gray = new Uint8Array(W * h);
  for (let i = 0, j = 0; j < gray.length; i += 4, j++) gray[j] = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
  return { w: W, h, data: await deflate(gray) };
}

// Fertige Graustufenseiten [{w, h, g: Uint8Array}] als PDF (z. B. fotografierte Noten)
export async function grayPagesToPdf(pages) {
  const imgs = [];
  for (const p of pages) imgs.push({ w: p.w, h: p.h, data: await deflate(p.g) });
  return buildPdf(imgs);
}

async function deflate(bytes) {
  const cs = new CompressionStream('deflate');   // zlib-Format = PDF FlateDecode
  const stream = new Blob([bytes]).stream().pipeThrough(cs);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function buildPdf(imgs) {
  const enc = new TextEncoder();
  const chunks = [];
  let len = 0;
  const offsets = [];
  const push = (x) => { const b = typeof x === 'string' ? enc.encode(x) : x; chunks.push(b); len += b.length; };
  const obj = (n, body, stream) => {
    offsets[n] = len;
    push(`${n} 0 obj\n${body}\n`);
    if (stream) { push('stream\n'); push(stream); push('\nendstream\n'); }
    push('endobj\n');
  };
  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  const n = imgs.length;
  // 1: Katalog, 2: Seitenbaum, dann je Seite: Seite, Inhalt, Bild
  const kids = imgs.map((_, i) => `${3 + i * 3} 0 R`).join(' ');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Count ${n} /Kids [${kids}] >>`);
  imgs.forEach((im, i) => {
    const pn = 3 + i * 3;
    const ptW = PT_WIDTH, ptH = Math.round((PT_WIDTH * im.h / im.w) * 100) / 100;
    const content = enc.encode(`q ${ptW} 0 0 ${ptH} 0 0 cm /Im0 Do Q`);
    obj(pn, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${ptW} ${ptH}] /Resources << /XObject << /Im0 ${pn + 2} 0 R >> >> /Contents ${pn + 1} 0 R >>`);
    obj(pn + 1, `<< /Length ${content.length} >>`, content);
    obj(pn + 2, `<< /Type /XObject /Subtype /Image /Width ${im.w} /Height ${im.h} /ColorSpace /${im.color ? 'DeviceRGB' : 'DeviceGray'} /BitsPerComponent 8 /Filter /FlateDecode /Length ${im.data.length} >>`, im.data);
  });
  const total = 3 + n * 3;
  const xref = len;
  let x = `xref\n0 ${total}\n0000000000 65535 f \n`;
  for (let i = 1; i < total; i++) x += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
  push(x);
  // eindeutige Kennung (die App erkennt Bücher am PDF-Fingerabdruck)
  const id = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
  push(`trailer\n<< /Size ${total} /Root 1 0 R /ID [<${id}> <${id}>] >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(chunks, { type: 'application/pdf' });
}

// Datei teilen (Android: WhatsApp, Mail, Drive …) oder herunterladen
// Android-App (WebView-Hülle): Datei in Stücken an die App geben, dort teilen oder speichern
async function nativeOut(blob, filename, type) {
  const { dialog } = await import('./ui.js');
  const how = await dialog({
    title: filename,
    buttons: [{ label: 'Abbrechen', value: null }, { label: 'Auf dem Gerät speichern …', value: 'save' }, { label: 'Teilen …', value: 'share', primary: true }],
  });
  if (!how) return 'aborted';
  const N = PoChorNative;
  if (!N.beginFile(filename, type)) throw new Error('Datei konnte nicht angelegt werden');
  const CH = 3 * 262144;
  for (let o = 0; o < blob.size; o += CH) {
    const b64 = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.onerror = rej; r.readAsDataURL(blob.slice(o, o + CH)); });
    if (!N.appendFile(b64)) throw new Error('Schreiben fehlgeschlagen');
  }
  if (how === 'save') {
    const ok = await new Promise((res) => { window.poChorSaved = res; N.finishFile('save'); });
    return ok ? 'saved' : 'aborted';
  }
  N.finishFile('share');
  return 'shared';
}

export async function shareOrDownload(blob, filename, type = 'application/pdf') {
  if (window.PoChorNative) return nativeOut(blob, filename, type);
  // Feeder am PC: Speichern-Dialog von Windows statt Teilen
  if (window.PoChorFeeder && window.showSaveFilePicker) {
    try {
      const h = await window.showSaveFilePicker({ suggestedName: filename });
      const w = await h.createWritable();
      await w.write(blob); await w.close();
      const { toast } = await import('./ui.js');
      toast(`„${h.name}“ gespeichert`, 3000);
      return 'saved';
    } catch (e) { if (e.name === 'AbortError') return 'aborted'; }
  }
  const file = new File([blob], filename, { type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: filename }); return 'shared'; } catch (e) { if (e.name === 'AbortError') return 'aborted'; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  return 'downloaded';
}
