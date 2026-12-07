// PDF laden und Seiten als Bild (Canvas) berechnen – mit PDF.js.
import * as pdfjsLib from '../vendor/pdfjs/pdf.min.mjs';
import { db } from './db.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;

const docs = new Map();          // bookId -> Promise<PDFDocumentProxy>
const pageCache = new Map();     // key -> {canvas, used}
const PAGE_CACHE_MAX = 10;

export async function openPdfData(data) {
  return pdfjsLib.getDocument({ data, isEvalSupported: false }).promise;
}

export function getDoc(bookId) {
  if (!docs.has(bookId)) {
    docs.set(bookId, (async () => {
      const blob = await db.get('files', bookId);
      if (!blob) throw new Error('PDF nicht gefunden');
      const data = new Uint8Array(await blob.arrayBuffer());
      return openPdfData(data);
    })());
  }
  return docs.get(bookId);
}

export function forgetDoc(bookId) {
  const p = docs.get(bookId);
  docs.delete(bookId);
  if (p) p.then((d) => d.destroy()).catch(() => {});
  for (const k of [...pageCache.keys()]) if (k.startsWith(bookId + '|')) pageCache.delete(k);
}

// Seitenverhältnis (Höhe/Breite) einer Seite
const aspectCache = new Map();
export async function pageAspect(bookId, pageNo) {
  const k = bookId + '|' + pageNo;
  if (aspectCache.has(k)) return aspectCache.get(k);
  const doc = await getDoc(bookId);
  const page = await doc.getPage(pageNo);
  const vp = page.getViewport({ scale: 1 });
  const a = vp.height / vp.width;
  aspectCache.set(k, a);
  return a;
}

// Seite in gewünschter Pixelbreite berechnen (zwischengespeichert).
const pending = new Map();
export function renderPage(bookId, pageNo, widthPx) {
  const key = `${bookId}|${pageNo}|${widthPx}`;
  const hit = pageCache.get(key);
  if (hit) { hit.used = performance.now(); return Promise.resolve(hit.canvas); }
  if (pending.has(key)) return pending.get(key);
  const p = (async () => {
    const doc = await getDoc(bookId);
    const page = await doc.getPage(pageNo);
    const vp1 = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: widthPx / vp1.width });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(vp.width);
    canvas.height = Math.round(vp.height);
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    pageCache.set(key, { canvas, used: performance.now() });
    if (pageCache.size > PAGE_CACHE_MAX) {
      const oldest = [...pageCache.entries()].sort((a, b) => a[1].used - b[1].used)[0];
      pageCache.delete(oldest[0]);
    }
    return canvas;
  })().finally(() => pending.delete(key));
  pending.set(key, p);
  return p;
}
