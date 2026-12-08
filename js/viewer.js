// Notenansicht: Anzeigen, Umblättern, Vorbereiten (Marken, Klammern, Liedanfänge).
import { renderPage, pageAspect } from './pdf.js';
import { getBands } from './lines.js';
import { Stream, buildSegments, posCmp, sameCursor, cropTop } from './stream.js';
import { getSettings, saveSettings, getBook, saveBook, newId, sortRegister, findEntry, pieceAt, pieceEnd, pdfPageFor, printedPage, rangeEndAfter, tocAt } from './store.js';
import { el, toast, keypad, promptText, dialog, nextNum, suffixRow, applySuffix, normNum } from './ui.js';
import { STAMPS, stampInfo, drawStamp, stampIcon } from './stamps.js';
import { pageCanvasWithNotes } from './export.js';
import { titleSearchDialog } from './search.js';
import { Metronome } from './metro.js';
import { AudioPlayer } from './audio.js';
import { buildNavSegments } from './flow.js';
import { rectPoly, polyOf, pointInPoly, overlaps, union, moveVertex } from './cover.js';
import { NAV_KINDS, drawNav, navIcon, navHalfWidth, navBox } from './navmarks.js';
import { Player } from './player.js';

const STATUS_H = 30;      // Höhe der Statuszeile (CSS-Pixel)
const SEP_H = 34;         // Abstand zwischen zwei Abschnitten/Stücken
const PAGE_GAP = 14;      // Abstand zwischen zwei Seiten
const ORANGE = 'rgba(255,140,0,0.45)';
const BRACKET = 'rgba(110,60,200,0.9)';

// Notiz-Werkzeuge (freie Farben; Orange bleibt für Wiederholungsmarken reserviert)
const PEN_COLORS = ['#d32f2f', '#1565c0', '#2e7d32', '#111111'];
const HL_COLORS = ['#ffeb3b', '#76ff03', '#40c4ff', '#ff6ee0'];
const STROKE_TOOLS = new Set(['repeat', 'pen', 'hl', 'rub']);
const SIZE = {
  pen: { s: 0.0022, m: 0.0038, l: 0.0065 },   // Anteil der Seitenbreite
  hl: { s: 0.016, m: 0.026, l: 0.04 },
  rub: { s: 0.9, m: 1.6, l: 3.2 },             // in Linienabständen
  text: { s: 0.016, m: 0.022, l: 0.032 },
};
// Ablauf-Assistent: welche Zeilen angetippt werden und welche Klammern daraus entstehen
const FLOWS = {
  dsCoda: {
    label: 'D.S. al Coda',
    steps: ['die ERSTE Zeile des Stücks', 'die Zeile mit dem Segno 𝄋', 'die Zeile mit dem Coda-Zeichen ⊕ (Absprung)',
      'die Zeile mit „D.S. al Coda“', 'die Zeile, in der die Coda beginnt', 'die LETZTE Zeile des Stücks'],
    // [Nummer, Anfang (Schritt), Ende (Schritt)]
    brackets: [[1, 0, 3], [2, 1, 2], [3, 4, 5]],
  },
  dcCoda: {
    label: 'D.C. al Coda',
    steps: ['die ERSTE Zeile des Stücks', 'die Zeile mit dem Coda-Zeichen ⊕ (Absprung)', 'die Zeile mit „D.C. al Coda“',
      'die Zeile, in der die Coda beginnt', 'die LETZTE Zeile des Stücks'],
    brackets: [[1, 0, 2], [2, 0, 1], [3, 3, 4]],
  },
  dcFine: {
    label: 'D.C. al Fine',
    steps: ['die ERSTE Zeile des Stücks', 'die Zeile mit „Fine“', 'die Zeile mit „D.C. al Fine“'],
    brackets: [[1, 0, 2], [2, 0, 1]],
  },
  dsFine: {
    label: 'D.S. al Fine',
    steps: ['die ERSTE Zeile des Stücks', 'die Zeile mit dem Segno 𝄋', 'die Zeile mit „Fine“', 'die Zeile mit „D.S. al Fine“'],
    brackets: [[1, 0, 3], [2, 1, 2]],
  },
};

// Blickfang beim Sprung: [Kennung, Name]
const PULSE_STYLES = [['kreis', 'Kreis'], ['wellen', 'Wellen'], ['blinken', 'Blinken'], ['puls', 'Aufschwellen']];

const FINGER_OFFSET = 80;   // Stempel erscheint so viele CSS-Pixel über dem Finger
const LOUPE_R = 70;         // Radius der Lupe (CSS-Pixel)

export class Viewer {
  constructor(root, { onClose, onAddToSetlist, onScannerPdf, onRelated }) {
    this.root = root;
    this.onClose = onClose;
    this.onAddToSetlist = onAddToSetlist;
    this.onScannerPdf = onScannerPdf;
    this.onRelated = onRelated;
    this.canvas = root.querySelector('#sheet');
    this.ctx = this.canvas.getContext('2d');
    this.statusEl = root.querySelector('#vstatus');
    this.bar = root.querySelector('#vbar');
    this.ebar = root.querySelector('#ebar');
    this.top = null;          // Cursor auf oberstes Band
    this.shift = null;        // zweistufig: {next} wenn bereits eine Zeile vorgerückt
    this.anchor = null;       // {cursor, y} – Ansicht beginnt genau bei y (nach Sprung)
    this.layout = null;
    this.edit = null;         // Vorbereiten-Modus: {tool, pending}
    this.busy = Promise.resolve();
    this.books = new Map();
    this.imgCache = new Map();  // eingefügte Ausschnitte (Bilddaten → Bild)
    this.clipboard = null;      // kopierter Ausschnitt
    this.metro = new Metronome(root);
    this.audioPlayer = new AudioPlayer(root);
    this.player = new Player(this);
    this.slider = root.querySelector('#vslider');
    this.bindInput();
    this.bindBars();
    this.bindSlider();
    new ResizeObserver(() => this.isOpen() && this.render()).observe(root);
  }

  isOpen() { return !this.root.hidden; }

  // ---------- Öffnen ----------
  // opts: {title, kind:'book'|'setlist', ranges:[{bookId, from, to, label}], start:{range, pos}, setlistId}
  async open(opts) {
    this.lastRangeIdx = null;
    this.showBanner(null);
    this.opts = opts;
    this.settings = await getSettings();
    this.books.clear();
    for (const r of opts.ranges) if (!this.books.has(r.bookId)) this.books.set(r.bookId, await getBook(r.bookId));
    this.undoStack = []; this.redoStack = []; this.snaps = new Map();
    for (const b of this.books.values()) { if (!b.notes) b.notes = []; this.snaps.set(b.id, snapOf(b)); }
    this.style = { pen: PEN_COLORS[0], hl: HL_COLORS[0], text: PEN_COLORS[0], size: 'm', stamp: 'q', ...(this.settings.noteStyle || {}) };
    this.root.hidden = false;
    document.body.classList.add('viewing');
    this.hideBar();
    this.setEdit(null);
    this.keepAwake(true);
    // nicht abwarten: in manchen Umgebungen kommt die Antwort nie
    try { document.documentElement.requestFullscreen?.({ navigationUI: 'hide' })?.catch(() => {}); } catch (_) {}
    await this.rebuild(opts.start);
  }

  // Bildschirm während der Notenansicht nicht ausgehen lassen (wird nach dem Zurückkehren erneuert)
  async keepAwake(on) {
    if (window.PoChorNative) { try { PoChorNative.keepAwake(!!on); } catch (_) {} return; }
    if (!this._wakeBound) {
      this._wakeBound = true;
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && this.isOpen()) this.keepAwake(true); });
    }
    try {
      if (on && !this.wake && navigator.wakeLock) {
        this.wake = await navigator.wakeLock.request('screen');
        this.wake.addEventListener('release', () => { this.wake = null; });
      } else if (!on && this.wake) { await this.wake.release(); this.wake = null; }
    } catch (_) { this.wake = null; }
  }

  close() {
    this.saveLastPos();
    this.keepAwake(false);
    this.player.close();
    this.metro.hide();
    this.audioPlayer.hide();
    this.root.hidden = true;
    document.body.classList.remove('viewing');
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    this.onClose && this.onClose();
  }

  // Strom (neu) aufbauen, z. B. nach Umschalten der Spielfolge
  async rebuild(start) {
    const segs = [];
    this.rangeOfSeg = [];
    for (let ri = 0; ri < this.opts.ranges.length; ri++) {
      const r = this.opts.ranges[ri];
      const book = this.books.get(r.bookId);
      // Spielfolge: aktive Sprungzeichen haben Vorrang vor (alten) Klammern
      let list = null;
      if (this.settings.spielfolge) {
        try { list = await buildNavSegments(r, book); } catch (e) { console.error(e); }
      }
      for (const s of list || buildSegments(r, book, this.settings.spielfolge)) {
        s.rangeIdx = ri;
        segs.push(s);
        this.rangeOfSeg.push(ri);
      }
    }
    this.stream = new Stream(segs);
    this.shift = null;
    this.anchor = null;
    let c = null;
    if (start) c = await this.cursorFor(start.range, start.pos, true);
    if (!c) c = await this.stream.firstOf(0);
    this.top = c;
    await this.render();
  }

  // Cursor für Position in Bereich ri; mit anchor wird genau ab pos angezeigt
  async cursorFor(ri, pos, setAnchor) {
    const segs = this.stream.segments;
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      if (s.rangeIdx !== ri) continue;
      if (posCmp(pos, s.from) >= 0 && posCmp(pos, s.to) < 0) {
        const c = await this.stream.cursorAt(i, pos);
        if (c) {
          if (setAnchor) this.anchor = { cursor: c, y: pos.y };
          return c;
        }
      }
    }
    // Position liegt in keinem Abschnitt (z. B. ganz oben auf einer Seite, auf der gleich ein
    // Spielfolge-Abschnitt beginnt): den nächsten Abschnitt danach nehmen
    let best = -1;
    segs.forEach((s, i) => {
      if (s.rangeIdx === ri && posCmp(s.from, pos) >= 0 && (best < 0 || posCmp(s.from, segs[best].from) < 0)) best = i;
    });
    if (best >= 0) return this.stream.firstOf(best);
    return null;
  }

  // ---------- Layout ----------
  async computeLayout(top, mode) {
    const W = this.canvas.width, H = this.canvas.height, dpr = this.dpr;
    const avail = H - STATUS_H * dpr;
    const items = [];
    let y = 0, c = top, first = null, crossed = false, chunkEnd = null;
    let combineUntil = null;   // Stückende, bis zu dem über die Seitengrenze hinaus gezeigt wird
    let nextPiece = null;      // Liedanfang, vor dem die Ansicht endet (kommt beim Weiterblättern ganz)
    let limit = avail, shrink = 1;
    // Beginnt die Ansicht mitten auf einer Seite (nach Sprung, Abschnitt, Marke)?
    // Dann den Bildschirm füllen statt an der Seitengrenze aufzuhören.
    let fill = false;
    if (mode.limitPage && top.idx > 0) { fill = true; mode = { ...mode, limitPage: false }; }
    while (c) {
      const band = await this.stream.band(c);
      if (this.anchor && sameCursor(this.anchor.cursor, c)) {
        const bands = await getBands(band.bookId, c.page);
        band.y0 = cropTop(band, this.anchor.y, bands[c.idx - 1]);
      }
      const aspect = await pageAspect(band.bookId, c.page);
      let h = (band.y1 - band.y0) * aspect * W;
      let sep = 0;
      if (first) {
        const prevC = items[items.length - 1].cursor;
        const newChunk = c.seg !== first.seg || c.page !== first.page;
        if (newChunk && !chunkEnd) chunkEnd = c;
        // Seitenansicht: an Seitenwechsel stoppen; beim Abschnittswechsel den nächsten
        // Abschnitt als Vorschau weiter anzeigen (bis zu dessen Seitenende)
        if ((mode.limitPage || fill) && c.seg === prevC.seg && c.page !== prevC.page) {
          // Endet das Stück kurz nach der Seitengrenze und passt der Rest noch auf den
          // Bildschirm? Dann zusammen zeigen, statt umzublättern.
          // (Auch wenn die Ansicht mitten auf der Seite beginnt, z. B. am Liedanfang.)
          if (combineUntil === null) {
            const f = await this.fitPieceEnd(items, c, y, avail, W);
            combineUntil = f ? f.end : false;
            if (f) {
              shrink = f.s; limit = avail / f.s;
              if (f.crop > 0) {           // Bereich über dem Stückanfang abschneiden
                items[0].band.y0 = f.cropY; items[0].h -= f.crop;
                for (const it of items.slice(1)) it.top -= f.crop;
                y -= f.crop;
              }
            }
          }
          if (!combineUntil && mode.limitPage) {
            // Beginnt weiter unten ein Lied, das auf die nächste Seite reicht, aber als Ganzes
            // auf den Bildschirm passt? Dann hier davor aufhören – beim Weiterblättern kommt es ganz.
            const cut = await this.cutBeforePiece(items, c, avail, W);
            if (cut) { items.splice(cut.idx); nextPiece = cut.start; c = cut.cursor; }
            break;
          }
        }
        if (combineUntil && !bandBefore(band, combineUntil)) break;
        if (combineUntil && band.page === combineUntil.page && band.y1 > combineUntil.y && band.staffBottom < combineUntil.y) {
          band.y1 = combineUntil.y;   // Titel des nächsten Stücks nicht anschneiden
          h = (band.y1 - band.y0) * aspect * W;
        }
        if (c.seg !== prevC.seg) sep = SEP_H * dpr;
        else if (c.page !== prevC.page) sep = PAGE_GAP * dpr;
        if (mode.stopAfter && crossed) break;
        if (y + sep + h > limit) break;
        if (mode.stopAfter && sameCursor(c, mode.stopAfter)) crossed = true;
      } else {
        first = c;
      }
      let scale = 1;
      if (!items.length && h > avail) { scale = avail / h; h = avail; }
      items.push({ cursor: c, band, top: y + sep, h, scale, sep, segStart: !!first && items.length > 0 && c.seg !== items[items.length - 1].cursor.seg });
      y += sep + h;
      c = await this.stream.next(c);
    }
    // etwas verkleinert, damit das ganze Stück auf den Bildschirm passt
    if (shrink < 1) for (const it of items) { it.top *= shrink; it.h *= shrink; it.scale *= shrink; it.sep *= shrink; }
    // nach einer Zusammen-Anzeige geht es mit dem ersten noch nicht gezeigten Band weiter
    if (nextPiece) return { items, after: c, chunkEnd: c, fill, combined: nextPiece };
    return { items, after: c, chunkEnd: combineUntil ? c : (chunkEnd || c), fill, combined: combineUntil || null };
  }

  // Höhe (Pixel) eines Stücks von start bis end; null, wenn es über mehr als die Folgeseite reicht
  async pieceHeight(bookId, start, end, W) {
    if (end.page > start.page + 1 && !(end.page === start.page + 2 && end.y < 0.15)) return null;
    let h = 0;
    for (let p = start.page; p <= Math.min(end.page, start.page + 1); p++) {
      const aspect = await pageAspect(bookId, p);
      for (const b of await getBands(bookId, p)) {
        const mid = (b.staffTop + b.staffBottom) / 2;
        if (p === start.page && mid < start.y) continue;
        if (p === end.page && mid > end.y) continue;
        h += (Math.min(b.y1, p === end.page ? end.y : 1) - Math.max(b.y0, p === start.page ? start.y : 0)) * aspect * W;
      }
      if (p > start.page) h += PAGE_GAP * this.dpr;
    }
    return h;
  }

  // Liedanfang unten auf der gezeigten Seite, dessen Stück auf die nächste Seite reicht und ganz
  // auf einen Bildschirm passt → {idx (erstes nicht mehr gezeigtes Band), start, cursor}
  async cutBeforePiece(items, c, avail, W) {
    if (items.length < 2) return null;
    const seg = this.stream.segments[c.seg];
    const book = this.books.get(seg.bookId);
    if (!book || !book.register.length) return null;
    const last = items[items.length - 1].band, first = items[0].band;
    const starts = book.register.filter((e) => e.page === last.page && (e.page !== first.page || (e.y || 0) > first.staffBottom))
      .sort((a, b) => (b.y || 0) - (a.y || 0));
    for (const e of starts) {
      const start = { page: e.page, y: e.y || 0 };
      const end = pieceEnd(book, e);
      if (!end || end.page === start.page) continue;          // endet auf dieser Seite
      const h = await this.pieceHeight(book.id, start, end, W);
      if (h == null || h > avail / 0.82) continue;
      const idx = items.findIndex((it) => it.band.page === start.page && (it.band.staffTop + it.band.staffBottom) / 2 > start.y);
      if (idx <= 0) continue;
      const prev = items[idx - 1];
      if (prev.band.page === start.page && prev.band.y1 > start.y && prev.band.staffBottom < start.y) {
        prev.h *= (start.y - prev.band.y0) / (prev.band.y1 - prev.band.y0);   // Titel nicht anschneiden
        prev.band.y1 = start.y;
      }
      return { idx, start, cursor: items[idx].cursor };
    }
    return null;
  }

  // Ende des Stücks, in dem die Ansicht beginnt, falls es auf der nächsten Seite (Cursor c) liegt
  // und die restlichen Zeilen noch auf den Bildschirm passen; sonst null. s = nötige Verkleinerung
  async fitPieceEnd(items, c, yUsed, avail, W) {
    const seg = this.stream.segments[c.seg];
    const book = this.books.get(seg.bookId);
    const fb = items[0].band;
    const pos = { page: fb.page, y: (fb.staffTop + fb.staffBottom) / 2 };
    let end = seg.to;
    // Liedanfänge aus dem Register (genaue Höhe); nur ohne Register das Inhaltsverzeichnis (geprüft: auch Höhe)
    const starts = (book.register.length ? book.register.map((e) => ({ page: e.page, y: e.y || 0 }))
      : (book.toc || []).map((e) => ({ page: e.page, y: e.y || 0 })))
      .filter((e) => posCmp(e, pos) > 0).sort(posCmp);
    if (starts[0] && posCmp(starts[0], end) < 0) end = starts[0];
    // Ende auf dieser Seite – oder ganz oben auf der übernächsten (Stück füllt die Seite c ganz)
    if (!(end.page === c.page && end.y > 0) && !(end.page === c.page + 1 && end.y < 0.15)) return null;
    let h = PAGE_GAP * this.dpr, n = 0, cc = c;
    while (cc && cc.seg === c.seg && cc.page === c.page) {
      const b = await this.stream.band(cc);
      if (!bandBefore(b, end)) break;
      // nur bis zum nächsten Stückanfang zählen (wird beim Zeigen genauso abgeschnitten)
      const y1 = end.page === cc.page && b.y1 > end.y && b.staffBottom < end.y ? end.y : b.y1;
      h += (y1 - b.y0) * (await pageAspect(b.bookId, cc.page)) * W;
      n++;
      cc = await this.stream.next(cc);
    }
    // passt es, notfalls leicht verkleinert (bis 82 %)?
    if (!n) return null;
    // Steht über dem Stückanfang noch etwas anderes (Titelzeilen anderer Nummern, Leerraum)?
    // Das darf beim Zusammenzeigen wegfallen.
    let crop = 0, cropY = null;
    const own = book.register.filter((e) => posCmp({ page: e.page, y: e.y || 0 }, pos) <= 0).sort(posCmp).pop();
    if (own && own.page === fb.page && (own.y || 0) > fb.y0 && (own.y || 0) < fb.staffTop) {
      cropY = own.y;
      crop = (cropY - fb.y0) * (await pageAspect(fb.bookId, fb.page)) * W * items[0].scale;
    }
    const sc = Math.min(1, avail / (yUsed - crop + h));
    return sc >= 0.82 ? { end, s: sc, crop, cropY } : null;
  }

  modeOpts() {
    const m = this.settings.mode;
    if (m === 'page') return { limitPage: true };
    if (m === 'two') return this.shift ? { stopAfter: this.shift.next } : { limitPage: true };
    return {};
  }

  // ---------- Zeichnen ----------
  async render() {
    if (!this.top) { this.drawEmpty(); return; }
    const dpr = this.dpr = window.devicePixelRatio || 1;
    const cw = this.root.clientWidth, ch = this.root.clientHeight;
    this.canvas.width = Math.round(cw * dpr);
    this.canvas.height = Math.round(ch * dpr);
    this.canvas.style.width = cw + 'px';
    this.canvas.style.height = ch + 'px';
    const token = this.renderToken = {};
    const layout = await this.computeLayout(this.top, this.modeOpts());
    const W = this.canvas.width;
    const imgs = await Promise.all(layout.items.map((it) => renderPage(it.band.bookId, it.band.page, W)));
    if (token !== this.renderToken) return;
    this.layout = layout;
    const ctx = this.ctx;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, W, this.canvas.height);
    layout.items.forEach((it, i) => {
      const img = imgs[i];
      const sy = it.band.y0 * img.height, sh = (it.band.y1 - it.band.y0) * img.height;
      const dw = W * it.scale, dx = (W - dw) / 2;
      ctx.drawImage(img, 0, sy, img.width, sh, dx, it.top, dw, it.h);
      if (it.sep && it.segStart) this.drawSeparator(it);
      else if (it.sep) this.drawPageBreak(it);
      this.drawAnnotations(it, dx, dw, img);
      // übersprungene Teile der Zeile abblenden (zu 30 % sichtbar)
      const seg = this.stream.segments[it.cursor.seg];
      for (const d of seg.dims || []) {
        if (d.page !== it.band.page || d.bi !== it.band.idx) continue;
        ctx.fillStyle = 'rgba(255,255,255,0.7)';
        ctx.fillRect(dx + d.x0 * dw, it.top, (d.x1 - d.x0) * dw, it.h);
      }
    });
    if (this.edit && (this.edit.pending || this.edit.flow)) this.drawPending();
    if (this.edit && this.edit.cover) this.drawCoverHandles();
    this.player.drawMarks();
    this.updateStatus();
    this.syncSlider();
    this.prefetch(layout);
  }

  drawEmpty() {
    const ctx = this.ctx;
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    this.statusEl.textContent = 'Keine Noten in diesem Bereich.';
  }

  drawSeparator(it) {
    const ctx = this.ctx, dpr = this.dpr, W = this.canvas.width;
    const y = it.top - it.sep / 2;
    const seg = this.stream.segments[it.cursor.seg];
    ctx.save();
    ctx.fillStyle = '#f3efe6';
    ctx.fillRect(0, it.top - it.sep, W, it.sep);
    ctx.strokeStyle = '#b9a98a'; ctx.lineWidth = 2 * dpr; ctx.setLineDash([10 * dpr, 8 * dpr]);
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
    ctx.setLineDash([]);
    const label = seg.section ? `▼ Abschnitt ${seg.section.no}` : (seg.label ? `▼ ${seg.label}` : '▼');
    ctx.font = `bold ${15 * dpr}px system-ui, sans-serif`;
    const tw = ctx.measureText(label).width;
    ctx.fillStyle = '#f3efe6'; ctx.fillRect(W / 2 - tw / 2 - 10 * dpr, y - 11 * dpr, tw + 20 * dpr, 22 * dpr);
    ctx.fillStyle = '#6b5a3a'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(label, W / 2, y);
    ctx.restore();
  }

  drawPageBreak(it) {
    const ctx = this.ctx, dpr = this.dpr, W = this.canvas.width;
    ctx.save();
    ctx.fillStyle = '#ece7dc';
    ctx.fillRect(0, it.top - it.sep, W, it.sep);
    ctx.fillStyle = '#9b8e78'; ctx.font = `${11 * dpr}px system-ui, sans-serif`;
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    ctx.fillText(`Seite ${it.band.page}`, W - 10 * dpr, it.top - it.sep / 2);
    ctx.restore();
  }

  // Seitenkoordinate → Bildschirm für ein Layout-Element
  mapper(it, dx, dw) {
    const b = it.band;
    return {
      x: (x) => dx + x * dw,
      y: (y) => it.top + (y - b.y0) / (b.y1 - b.y0) * it.h,
    };
  }

  drawAnnotations(it, dx, dw, img) {
    const book = this.books.get(it.band.bookId);
    if (!book) return;
    const ctx = this.ctx, dpr = this.dpr, b = it.band, m = this.mapper(it, dx, dw);
    ctx.save();
    ctx.beginPath(); ctx.rect(0, it.top, this.canvas.width, it.h); ctx.clip();
    // Notizen (Stift, Marker, Radierer, Abdeckung, Text) in der Reihenfolge ihres Entstehens
    for (const n of book.notes || []) if (n.page === b.page) this.drawNote(n, it, dx, dw, img, m);
    // orange Wiederholungsmarken
    for (const mk of book.marks) {
      if (mk.page !== b.page) continue;
      ctx.strokeStyle = ORANGE; ctx.lineWidth = 16 * dpr; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.beginPath();
      mk.pts.forEach(([x, y], i) => (i ? ctx.lineTo(m.x(x), m.y(y)) : ctx.moveTo(m.x(x), m.y(y))));
      if (mk.pts.length === 1) ctx.lineTo(m.x(mk.pts[0][0]) + 0.1, m.y(mk.pts[0][1]));
      ctx.stroke();
    }
    // Spielfolge-Klammern am linken Rand
    const sliceA = { page: b.page, y: b.y0 }, sliceB = { page: b.page, y: b.y1 };
    let lane = 0;
    for (const br of book.brackets) {
      if (posCmp(br.end, sliceA) <= 0 || posCmp(br.start, sliceB) >= 0) continue;
      const x = (6 + lane * 12) * dpr;
      lane++;
      const ya = br.start.page === b.page ? m.y(Math.max(br.start.y, b.y0)) : it.top;
      const yb = br.end.page === b.page ? m.y(Math.min(br.end.y, b.y1)) : it.top + it.h;
      ctx.strokeStyle = BRACKET; ctx.lineWidth = 5 * dpr; ctx.lineCap = 'butt';
      ctx.beginPath();
      ctx.moveTo(x + 10 * dpr, ya + 3 * dpr); ctx.lineTo(x, ya + 3 * dpr); ctx.lineTo(x, yb - 3 * dpr); ctx.lineTo(x + 10 * dpr, yb - 3 * dpr);
      ctx.stroke();
      if (br.start.page === b.page && br.start.y >= b.y0) {
        const label = br.nums.join(',');
        ctx.font = `bold ${16 * dpr}px system-ui, sans-serif`;
        const tw = ctx.measureText(label).width;
        ctx.fillStyle = BRACKET;
        ctx.beginPath(); ctx.roundRect(x + 12 * dpr, ya, tw + 12 * dpr, 22 * dpr, 6 * dpr); ctx.fill();
        ctx.fillStyle = '#fff'; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
        ctx.fillText(label, x + 18 * dpr, ya + 11 * dpr);
      }
    }
    // Liedanfänge nur im Vorbereiten-Modus zeigen
    if (this.edit) {
      for (const e of book.register) {
        if (e.page !== b.page || e.y < b.y0 || e.y > b.y1) continue;
        const yy = m.y(e.y);
        ctx.strokeStyle = 'rgba(0,110,200,0.9)'; ctx.lineWidth = 2 * dpr; ctx.setLineDash([8 * dpr, 6 * dpr]);
        ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(this.canvas.width, yy); ctx.stroke(); ctx.setLineDash([]);
        const label = 'Nr. ' + e.num;
        ctx.font = `bold ${15 * dpr}px system-ui, sans-serif`;
        const tw = ctx.measureText(label).width;
        ctx.fillStyle = 'rgba(0,110,200,0.9)';
        ctx.fillRect(this.canvas.width - tw - 24 * dpr, yy, tw + 16 * dpr, 22 * dpr);
        ctx.fillStyle = '#fff'; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
        ctx.fillText(label, this.canvas.width - tw - 16 * dpr, yy + 11 * dpr);
      }
      // Zeilengrenzen dezent anzeigen
      ctx.strokeStyle = 'rgba(0,150,80,0.35)'; ctx.lineWidth = 1 * dpr;
      ctx.beginPath(); ctx.moveTo(0, it.top + 0.5); ctx.lineTo(this.canvas.width, it.top + 0.5); ctx.stroke();
    }
    ctx.restore();
  }

  drawNote(n, it, dx, dw, img, m, ctx = this.ctx) {
    if (n.type === 'pen' || n.type === 'hl') {
      ctx.save();
      ctx.strokeStyle = n.color; ctx.lineWidth = n.w * dw; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      if (n.type === 'hl') { ctx.globalAlpha = 0.4; ctx.globalCompositeOperation = 'multiply'; }
      tracePath(ctx, n.pts, (x) => m.x(x), (y) => m.y(y));
      ctx.stroke();
      ctx.restore();
    } else if (n.type === 'rub') {
      this.drawRub(n, it, dx, dw, img, m, ctx);
    } else if (n.type === 'img') {
      const im = this.getImg(n.src), w = n.w * dw, h = w * n.ar;
      if (im) ctx.drawImage(im, m.x(n.x), m.y(n.y), w, h);
    } else if (n.type === 'cover') {
      ctx.fillStyle = '#fff';
      ctx.beginPath();
      n.poly.forEach(([x, y], i) => (i ? ctx.lineTo(m.x(x), m.y(y)) : ctx.moveTo(m.x(x), m.y(y))));
      ctx.closePath(); ctx.fill();
    } else if (n.type === 'rect') {
      ctx.fillStyle = '#fff';
      ctx.fillRect(m.x(n.x), m.y(n.y), n.w * dw, m.y(n.y + n.h) - m.y(n.y));
    } else if (n.type === 'stamp') {
      const pxPerY = it.h / (it.band.y1 - it.band.y0);
      const sp = n.sp * pxPerY, x = m.x(n.x);
      ctx.save();
      ctx.strokeStyle = '#111'; ctx.lineWidth = 0.16 * sp;
      for (const ly of n.ledgers || []) { ctx.beginPath(); ctx.moveTo(x - 1.05 * sp, m.y(ly)); ctx.lineTo(x + 1.05 * sp, m.y(ly)); ctx.stroke(); }
      ctx.restore();
      drawStamp(ctx, n.stamp, x, m.y(n.y), sp, { down: n.down });
    } else if (n.type === 'nav') {
      const pxPerY = it.h / (it.band.y1 - it.band.y0);
      drawNav(ctx, n.kind, m.x(n.x), m.y(n.y), n.sp * pxPerY, (n.h || 4 * n.sp) * pxPerY);
    } else if (n.type === 'text') {
      ctx.save();
      const fs = n.size * dw;
      ctx.fillStyle = n.color; ctx.font = `600 ${fs}px system-ui, sans-serif`; ctx.textBaseline = 'top'; ctx.textAlign = 'left';
      ctx.fillText(n.text, m.x(n.x), m.y(n.y));
      ctx.restore();
    }
  }

  // Radierer: weiß übermalen, aber die Notenlinien aus dem Original wiederherstellen.
  // Hilfslinien liegen nicht auf den erkannten Notenlinien und verschwinden deshalb mit.
  drawRub(n, it, dx, dw, img, m, ctx = this.ctx) {
    const W = Math.max(1, Math.ceil(dw)), H = Math.max(1, Math.ceil(it.h));
    const t = this.tmpCanvas || (this.tmpCanvas = document.createElement('canvas'));
    t.width = W; t.height = H;
    const c = t.getContext('2d');
    c.strokeStyle = '#fff'; c.lineWidth = n.w * dw; c.lineCap = 'round'; c.lineJoin = 'round';
    tracePath(c, n.pts, (x) => x * dw, (y) => m.y(y) - it.top);
    c.stroke();
    if (img && it.band.lines) {
      c.globalCompositeOperation = 'source-atop';
      for (const [l0, l1] of it.band.lines) {
        c.drawImage(img, 0, l0 * img.height, img.width, (l1 - l0) * img.height, 0, m.y(l0) - it.top, dw, m.y(l1) - m.y(l0));
      }
    }
    ctx.drawImage(t, dx, it.top);
  }

  drawPending() {
    if (this.edit.flow) { this.drawFlow(); return; }
    const p = this.edit.pending;
    const it = this.layout.items.find((i) => i.band.page === p.page && p.y >= i.band.y0 && p.y <= i.band.y1);
    if (!it) return;
    const W = this.canvas.width, dw = W * it.scale, dx = (W - dw) / 2;
    const m = this.mapper(it, dx, dw);
    const ctx = this.ctx, dpr = this.dpr;
    ctx.save();
    ctx.fillStyle = 'rgba(110,60,200,0.18)';
    ctx.fillRect(0, m.y(p.y), W, 6 * dpr);
    ctx.fillStyle = BRACKET; ctx.font = `bold ${15 * dpr}px system-ui`;
    ctx.fillText('Klammer-Anfang – jetzt das Ende antippen', 20 * dpr, m.y(p.y) + 24 * dpr);
    ctx.restore();
  }

  async prefetch(layout) {
    if (!layout.after) return;
    const W = this.canvas.width;
    const seg = this.stream.segments[layout.after.seg];
    try { await renderPage(seg.bookId, layout.after.page, W); } catch (_) {}
    getBands(seg.bookId, layout.after.page + 1).catch(() => {});
  }

  // Hinweis über den Noten (z. B. „Strophe 2: Orgel“); verschwindet beim nächsten Blättern oder Antippen
  showBanner(head, sub, key) {
    let b = this.root.querySelector('#vbanner');
    if (!head) { if (b) b.hidden = true; this.bannerKey = null; return; }
    if (!b) {
      b = document.createElement('div');
      b.id = 'vbanner'; b.className = 'vbanner';
      b.addEventListener('pointerdown', (e) => { e.stopPropagation(); this.showBanner(null); });
      this.root.append(b);
    }
    b.replaceChildren(Object.assign(document.createElement('b'), { textContent: head }), Object.assign(document.createElement('span'), { textContent: sub || '' }));
    b.hidden = false;
    this.bannerKey = key;
  }

  // ---------- Status ----------
  updateStatus() {
    const it = this.layout.items[0];
    if (!it) return;
    const seg = this.stream.segments[it.cursor.seg];
    const book = this.books.get(seg.bookId);
    const parts = [];
    if (this.opts.kind === 'setlist') {
      const r = this.opts.ranges[seg.rangeIdx] || {};
      parts.push(`${this.opts.title}: ${r.itemNo || seg.rangeIdx + 1}/${r.itemCount || this.opts.ranges.length} ${seg.label || ''}`.trim());
      if (r.step) parts.push(`${r.step}${r.sat ? ' · ' + r.sat : ''}`);
      if (r.note) parts.push(r.note);
      if (r.next) parts.push('→ ' + r.next);
      // beim Wechsel zu einem neuen Schritt: Orgel-Strophen davor als Hinweis über den Noten, sonst kurz einblenden
      const bandKey = `${it.cursor.seg}|${it.band.page}|${it.band.y0}`;
      if (this.lastRangeIdx !== seg.rangeIdx) {
        const first = this.lastRangeIdx == null;
        this.lastRangeIdx = seg.rangeIdx;
        if (r.organ && r.organ.length) this.showBanner(`${r.organ.join(', ')}: Orgel`, `danach ${r.step}${r.sat ? ' – ' + r.sat : ''}${r.note ? ' · ' + r.note : ''}`, bandKey);
        else { this.showBanner(null); if (!first && (r.step || r.note)) toast([r.step, r.sat, r.note].filter(Boolean).join(' · '), 2500); }
      } else if (this.bannerKey && this.bannerKey !== bandKey) this.showBanner(null);
    } else {
      const piece = pieceAt(book, { page: it.band.page, y: it.band.staffBottom });
      parts.push(book.name + (piece ? ` · Nr. ${piece.num}` : ''));
    }
    if (seg.flowLabel) parts.push(seg.flowLabel);
    if (seg.section) {
      parts.push(`Abschnitt ${seg.section.index}/${seg.section.count}` + (seg.section.nextNo != null ? ` → ${seg.section.nextNo}` : ' (Ende)'));
    }
    parts.push(book.pageOffset != null && book.pageOffset !== 0 && printedPage(book, it.band.page) >= 1
      ? `S. ${printedPage(book, it.band.page)} (PDF ${it.band.page}/${book.pages})`
      : `S. ${it.band.page}/${book.pages}`);
    const modeName = { page: 'Seite', two: '2-Stufen', line: 'Zeile' }[this.settings.mode];
    parts.push(modeName + (this.settings.spielfolge ? ' · Spielfolge an' : ''));
    if (this.edit) parts.unshift('✎ VORBEREITEN');
    this.statusEl.textContent = parts.join('   ·   ');
  }

  saveLastPos() {
    if (!this.layout || !this.layout.items[0] || this.opts.kind !== 'book') return;
    const b = this.layout.items[0].band;
    const book = this.books.get(b.bookId);
    if (!book) return;
    book.lastPos = { page: b.page, y: b.y0 };
    saveBook(book);
  }

  // ---------- Blättern ----------
  queue(fn) {
    this.busy = this.busy.then(fn).catch((e) => { console.error(e); toast('Fehler: ' + e.message); });
    return this.busy;
  }

  async chunkStart(c) {
    let s = c;
    for (;;) {
      const p = await this.stream.prev(s);
      if (!p || p.seg !== s.seg || p.page !== s.page) return s;
      s = p;
    }
  }

  next() {
    return this.queue(async () => {
      if (!this.top || !this.layout) return;
      const before = { top: this.top, anchor: this.anchor, shift: this.shift };
      const mode = this.settings.mode;
      let target = null, nextAnchor = null;
      if (mode === 'line') {
        target = await this.stream.next(this.top);
      } else if (this.layout.combined && !this.shift) {
        // Stück wurde zusammen gezeigt: das nächste beginnt genau an seinem Anfang (Titel)
        target = this.layout.after;
        if (target) nextAnchor = { cursor: target, y: this.layout.combined.y };
      } else if (this.layout.fill && !this.shift) {
        // Ansicht begann mitten auf der Seite: mit dem Rest weitermachen.
        // Ein unten als Vorschau gezeigter neuer Abschnitt rückt dabei nach oben.
        // Sonst zurück in den Seitentakt: die nächste Seite beginnt oben.
        const segStart = this.layout.items.find((i) => i.segStart);
        const pageStart = this.layout.items.find((i) => i.sep && !i.segStart);
        target = segStart ? segStart.cursor : (pageStart ? pageStart.cursor : this.layout.after);
      } else if (mode === 'page') {
        target = this.layout.chunkEnd;
      } else {
        if (this.shift) {
          target = this.shift.next; this.shift = null;
        } else {
          const nextChunk = this.layout.chunkEnd;
          if (!nextChunk) return;
          const inChunk = this.layout.items.filter((i) => i.cursor.seg === this.top.seg && i.cursor.page === this.top.page).length;
          if (inChunk >= 2) {
            this.shift = { next: nextChunk };
            target = await this.stream.next(this.top);
          } else target = nextChunk;
        }
      }
      if (!target) { toast('Ende erreicht'); return; }
      // Verlauf: Zurück zeigt genau die Ansicht von eben (z. B. den Liedanfang mitten auf der Seite)
      this.history = (this.history || []).slice(-50);
      this.history.push({ before, to: target });
      const oldSeg = this.top.seg;
      this.top = target; this.anchor = nextAnchor;
      await this.render();
      if (target.seg !== oldSeg) this.pulse(this.stream.segments[target.seg].startMark);
      this.saveLastPosSoon();
    });
  }

  prev() {
    return this.queue(async () => {
      if (!this.top) return;
      // 1. orange Wiederholungsmarke davor? → dorthin
      const markTarget = await this.findMarkBack();
      let target = null;
      const h = this.history && this.history[this.history.length - 1];
      if (markTarget) {
        target = markTarget; this.shift = null;
      } else if (h && sameCursor(h.to, this.top)) {
        // eben vorwärts geblättert → genau die vorige Ansicht wieder zeigen
        this.history.pop();
        this.top = h.before.top; this.anchor = h.before.anchor; this.shift = h.before.shift;
        await this.render();
        this.saveLastPosSoon();
        return;
      } else if (this.settings.mode === 'line') {
        target = await this.stream.prev(this.top);
      } else if (this.shift) {
        // eine Zeile war schon vorgerückt → zurück zur ganzen Seite
        target = await this.chunkStart(this.top); this.shift = null;
      } else {
        const p = await this.stream.prev(this.top);
        target = p ? await this.chunkStart(p) : null;
      }
      if (!target) { toast('Anfang erreicht'); return; }
      this.history = [];
      this.top = target; this.anchor = null;
      await this.render();
      this.saveLastPosSoon();
    });
  }

  async findMarkBack() {
    const it = this.layout && this.layout.items[0];
    if (!it) return null;
    const segIdx = this.top.seg;
    const seg = this.stream.segments[segIdx];
    const book = this.books.get(seg.bookId);
    const cur = { page: it.band.page, y: it.band.y0 };
    let best = null;
    for (const mk of book.marks) {
      const pos = { page: mk.page, y: Math.min(...mk.pts.map((p) => p[1])) };
      if (posCmp(pos, cur) >= 0 || posCmp(pos, seg.from) < 0) continue;
      if (pos.page < cur.page - 2) continue;
      if (!best || posCmp(pos, best) > 0) best = pos;
    }
    if (!best) return null;
    const c = await this.stream.cursorAt(segIdx, best);
    if (!c || sameCursor(c, this.top)) return null;
    return c;
  }

  saveLastPosSoon() {
    clearTimeout(this._lp);
    this._lp = setTimeout(() => this.saveLastPos(), 1500);
  }

  async jumpToNumber() {
    const ranges = this.opts.ranges;
    const hasReg = ranges.some((r) => this.books.get(r.bookId).register.length);
    const hint = this.opts.kind === 'setlist' ? 'Sucht in den Büchern dieser Setlist'
      : hasReg ? '„Zur Seite“ springt zur gedruckten Seitenzahl' : 'Dieses Buch hat kein Register: Sprung zur gedruckten Seitenzahl';
    const r = await keypad(hasReg ? 'Liednummer' : 'Seite', '', hint, 'Springen', hasReg ? 'Zur Seite' : null);
    if (!r) return;
    if (typeof r === 'object' || !hasReg) {
      const printed = parseInt(typeof r === 'object' ? r.alt : r, 10);
      if (!printed) return;
      for (let ri = 0; ri < ranges.length; ri++) {
        const book = this.books.get(ranges[ri].bookId);
        const c = await this.cursorFor(ri, { page: pdfPageFor(book, printed), y: 0 }, true);
        if (c) { this.top = c; this.shift = null; await this.render(); return; }
      }
      toast(`Seite ${printed} liegt nicht in diesem Bereich.`);
      return;
    }
    const n = r;
    for (let ri = 0; ri < ranges.length; ri++) {
      const book = this.books.get(ranges[ri].bookId);
      const e = findEntry(book, n);
      if (!e) continue;
      const c = await this.cursorFor(ri, e, true);
      if (c) {
        this.top = c; this.shift = null;
        await this.render();
        return;
      }
    }
    toast(`Nr. ${n} nicht gefunden – im Vorbereiten-Modus mit „Liedanfang“ eintragen.`, 3500);
  }

  // ---------- Bedienung ----------
  bindInput() {
    window.addEventListener('keydown', (e) => {
      if (!this.isOpen() || document.querySelector('.dlg-back')) return;
      const s = this.settings;
      if (s.keysNext.includes(e.key) || s.keysNext.includes(e.code)) { e.preventDefault(); this.next(); }
      else if (s.keysPrev.includes(e.key) || s.keysPrev.includes(e.code)) { e.preventDefault(); this.prev(); }
      else if (e.key === 'Escape') { e.preventDefault(); this.edit ? this.setEdit(null) : this.close(); }
    });

    let start = null, drawing = null, boxing = null, placing = null, vdrag = null;
    const c = this.canvas;
    // Zwei Finger: Noten zeilenweise verschieben (auch während ein Werkzeug gewählt ist)
    const fingers = new Map();
    let pan = null;
    const avgY = () => [...fingers.values()].reduce((a, f) => a + f.y, 0) / fingers.size;
    const lineH = () => {
      const it = this.layout && this.layout.items[0];
      return Math.max(50, it ? (it.h / (this.dpr || 1)) * 0.7 : 80);
    };
    c.addEventListener('pointerdown', (e) => {
      fingers.set(e.pointerId, { y: e.clientY });
      if (pan) return;
      if (fingers.size === 2) {
        // angefangenes Zeichnen/Setzen verwerfen
        start = null; drawing = null; boxing = null; placing = null; vdrag = null;
        pan = { y: avgY() };
        this.render();
        return;
      }
      start = { x: e.clientX, y: e.clientY, t: performance.now(), id: e.pointerId };
      const tool = this.edit && this.edit.tool;
      if (tool && STROKE_TOOLS.has(tool)) {
        const p = this.hit(e.clientX, e.clientY);
        if (p) {
          drawing = { tool, page: p.page, bookId: p.bookId, item: p.item, pts: [[p.x, p.y]], ...this.strokeStyleFor(tool, p.item) };
          if (tool === 'hl' && !this.style.hlFree) drawing.snap = this.ctx.getImageData(0, 0, c.width, c.height);
          c.setPointerCapture(e.pointerId);
        }
      } else if (tool === 'paste' && !this.clipboard) {
        toast('Zuerst mit „Kopieren“ einen Bereich aufziehen');
      } else if (tool === 'stamp' || tool === 'paste' || tool === 'nav') {
        const base = document.createElement('canvas');
        base.width = c.width; base.height = c.height;
        base.getContext('2d').drawImage(c, 0, 0);
        placing = { base, target: null };
        c.setPointerCapture(e.pointerId);
        this.previewStamp(placing, e.clientX, e.clientY);
      } else if (tool === 'rect' && this.edit.cover && (vdrag = this.coverVertexAt(e.clientX, e.clientY))) {
        c.setPointerCapture(e.pointerId);
      } else if (tool === 'rect' || tool === 'copy' || tool === 'play') {
        const p = this.hit(e.clientX, e.clientY);
        if (p) {
          boxing = { tool, page: p.page, bookId: p.bookId, x0: p.x, y0: p.y, x1: p.x, y1: p.y,
            snap: this.ctx.getImageData(0, 0, c.width, c.height) };
          c.setPointerCapture(e.pointerId);
        }
      }
    });
    c.addEventListener('pointermove', (e) => {
      if (fingers.has(e.pointerId)) fingers.get(e.pointerId).y = e.clientY;
      if (pan) {
        if (fingers.size < 2) return;
        const th = lineH(), d = avgY() - pan.y;
        if (Math.abs(d) >= th) {
          const dir = d < 0 ? 1 : -1;                 // Finger nach oben → Noten rücken nach oben
          pan.y += -dir * th;
          this.lineStep(dir);
        }
        return;
      }
      const r = c.getBoundingClientRect(), dpr = this.dpr, ctx = this.ctx;
      if (placing) { this.previewStamp(placing, e.clientX, e.clientY); return; }
      if (vdrag) {
        const p = this.hit(e.clientX, e.clientY, vdrag.note.page);
        if (!p) return;
        vdrag.note.poly = moveVertex(vdrag.note.poly, vdrag.k, round4(Math.min(1, Math.max(0, p.x))), round4(p.y));
        // Index der Ecke kann sich nicht ändern (gleiche Eckenzahl)
        if (!this._vraf) this._vraf = requestAnimationFrame(() => { this._vraf = null; this.render(); });
        return;
      }
      if (boxing) {
        const p = this.hit(e.clientX, e.clientY, boxing.page);
        if (!p) return;
        boxing.x1 = p.x; boxing.y1 = p.y;
        ctx.putImageData(boxing.snap, 0, 0);
        const sx = (start.x - r.left) * dpr, sy = (start.y - r.top) * dpr;
        const ex = (e.clientX - r.left) * dpr, ey = (e.clientY - r.top) * dpr;
        ctx.save();
        ctx.fillStyle = boxing.tool === 'copy' ? 'rgba(0,110,200,0.12)' : boxing.tool === 'play' ? 'rgba(255,115,0,0.12)' : 'rgba(255,255,255,0.85)';
        ctx.fillRect(sx, sy, ex - sx, ey - sy);
        ctx.strokeStyle = '#8a5a12'; ctx.lineWidth = 2 * dpr; ctx.setLineDash([8 * dpr, 6 * dpr]);
        ctx.strokeRect(sx, sy, ex - sx, ey - sy);
        ctx.restore();
        return;
      }
      if (!drawing) return;
      const p = this.hit(e.clientX, e.clientY, drawing.page);
      if (!p) return;
      drawing.pts.push([p.x, p.y]);
      if (drawing.snap) {
        // gerader Marker: Vorschau als gerade Linie (waagerecht oder senkrecht)
        ctx.putImageData(drawing.snap, 0, 0);
        const it = drawing.item, W = c.width, dw = W * it.scale, ddx = (W - dw) / 2, m = this.mapper(it, ddx, dw);
        const [a, b] = straighten(drawing.pts, dw, it.h / (it.band.y1 - it.band.y0));
        ctx.save();
        ctx.strokeStyle = drawing.preview; ctx.lineWidth = drawing.previewW; ctx.lineCap = 'round';
        ctx.globalCompositeOperation = 'multiply';
        ctx.beginPath(); ctx.moveTo(m.x(a[0]), m.y(a[1])); ctx.lineTo(m.x(b[0]), m.y(b[1])); ctx.stroke(); ctx.restore();
        return;
      }
      // direkt mitzeichnen
      ctx.save();
      ctx.strokeStyle = drawing.preview; ctx.lineWidth = drawing.previewW; ctx.lineCap = 'round';
      if (drawing.tool === 'hl') ctx.globalCompositeOperation = 'multiply';
      const a = drawing.last || [start.x, start.y];
      ctx.beginPath(); ctx.moveTo((a[0] - r.left) * dpr, (a[1] - r.top) * dpr);
      ctx.lineTo((e.clientX - r.left) * dpr, (e.clientY - r.top) * dpr); ctx.stroke(); ctx.restore();
      drawing.last = [e.clientX, e.clientY];
    });
    c.addEventListener('pointerup', (e) => {
      fingers.delete(e.pointerId);
      if (pan) { if (!fingers.size) pan = null; start = null; return; }
      if (!start) return;
      const dx = e.clientX - start.x, dy = e.clientY - start.y;
      const dist = Math.hypot(dx, dy);
      const s = start; start = null;
      // Vollbild verlassen (z. B. Zurück-Geste)? Beim nächsten Tippen wieder herstellen.
      if (!document.fullscreenElement && !this.root.hidden) {
        document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {});
      }
      if (placing) {
        const pl = placing; placing = null;
        if (pl.target) this.addNote(pl.target.bookId, pl.target.note);
        else this.render();
        return;
      }
      if (vdrag) {
        vdrag = null;
        this.edit.cover.dirty = true;
        this.render();
        return;
      }
      if (boxing) {
        const bx = boxing; boxing = null;
        if (bx.tool === 'play') { this.playBox(bx, dist < 12); return; }
        if (dist < 12) {
          if (bx.tool === 'rect') { this.coverTap(s.x, s.y); return; }
          toast('Zum Kopieren einen Bereich aufziehen'); this.render(); return;
        }
        if (bx.tool === 'copy') { this.copyRegion(bx); return; }
        this.addCover(bx);
        return;
      }
      if (drawing) {
        const d = drawing; drawing = null;
        let pts = simplify(d.pts.map(([x, y]) => [round4(x), round4(y)]), d.tool === 'pen' ? 0.002 : 0.006);
        if (d.snap) {
          const it = d.item, dw = this.canvas.width * it.scale;
          pts = straighten(d.pts, dw, it.h / (it.band.y1 - it.band.y0)).map(([x, y]) => [round4(x), round4(y)]);
        }
        if (d.tool === 'repeat') this.addMark(d.page, pts);
        else this.addNote(d.bookId, { type: d.tool, page: d.page, pts, w: round4(d.w), ...(d.color ? { color: d.color } : {}) });
        return;
      }
      if (this.edit) {
        if (dist < 12) this.editTap(e.clientX, e.clientY);
        return;
      }
      const w = this.root.clientWidth, h = this.root.clientHeight;
      if (this.settings.swipe && Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) {
        dx < 0 ? this.next() : this.prev();
        return;
      }
      if (dist < 15) {
        const rx = s.x / w, ry = s.y / h;
        if (ry < 0.12 && rx > 0.25 && rx < 0.75) { this.toggleBar(); return; }
        if (!this.settings.tapZones) { this.toggleBar(); return; }
        if (rx < 1 / 3) this.prev(); else this.next();
      }
    });
    c.addEventListener('pointercancel', (e) => { fingers.delete(e.pointerId); if (!fingers.size) pan = null; start = null; drawing = null; boxing = null; placing = null; vdrag = null; this.render(); });
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    // Mausrad (am PC): ebenfalls zeilenweise
    let wheel = 0;
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      wheel += e.deltaY;
      if (Math.abs(wheel) >= 60) { this.lineStep(wheel > 0 ? 1 : -1); wheel = 0; }
    }, { passive: false });
  }

  // eine Notenzeile weiter (dir = 1) oder zurück (dir = -1)
  lineStep(dir) {
    return this.queue(async () => {
      if (!this.top) return;
      const t = dir > 0 ? await this.stream.next(this.top) : await this.stream.prev(this.top);
      if (!t) return;
      this.top = t; this.shift = null; this.anchor = null;
      await this.render();
      this.saveLastPosSoon();
    });
  }

  bindBars() {
    const $ = (sel) => this.root.querySelector(sel);
    $('#vb-close').onclick = () => this.close();
    $('#vb-jump').onclick = () => { this.hideBar(); this.jumpToNumber(); };
    $('#vb-audio').onclick = () => { this.hideBar(); if (this.audioPlayer.isVisible()) this.audioPlayer.hide(); else this.audioPlayer.openFor(this.currentRange()); };
    $('#vb-metro').onclick = () => { this.hideBar(); this.metro.toggleVisible(); };
    $('#vb-search').onclick = () => {
      this.hideBar();
      const ids = this.opts.ranges.map((r) => r.bookId);
      titleSearchDialog(async ({ bookId, page, y }) => {
        const ri = this.opts.ranges.findIndex((r) => r.bookId === bookId);
        const c = ri >= 0 && await this.cursorFor(ri, { page, y }, true);
        if (c) { this.top = c; this.shift = null; await this.render(); } else toast('Liegt nicht in diesem Bereich');
      }, ids);
    };
    for (const b of this.root.querySelectorAll('[data-mode]')) {
      b.onclick = async () => {
        await saveSettings({ mode: b.dataset.mode });
        this.shift = null;
        this.syncBar();
        await this.render();
      };
    }
    $('#vb-spielfolge').onclick = async () => {
      await saveSettings({ spielfolge: !this.settings.spielfolge });
      this.syncBar();
      const it = this.layout && this.layout.items[0];
      const start = it ? { range: this.stream.segments[it.cursor.seg].rangeIdx, pos: { page: it.band.page, y: it.band.y0 } } : null;
      await this.rebuild(start);
      toast(this.settings.spielfolge ? 'Spielfolge an' : 'Spielfolge aus – normales Blättern');
    };
    $('#vb-edit').onclick = () => { this.hideBar(); this.setEdit('repeat'); };
    $('#vb-setlist').onclick = () => { this.hideBar(); this.addCurrentToSetlist(); };
    $('#vb-eg').onclick = () => {
      this.hideBar();
      const it = this.layout && this.layout.items[0];
      if (!it || !this.onRelated) return;
      const book = this.books.get(it.band.bookId);
      const pos = { page: it.band.page, y: it.band.staffBottom };
      const piece = pieceAt(book, pos), t = tocAt(book, pos);
      // EG-Angabe: vom Register-Eintrag, sonst vom Verzeichnis-Eintrag derselben Stelle
      const eg = (piece && piece.eg) || (t && (!piece || (t.page === piece.page && Math.abs((t.y || 0) - (piece.y || 0)) < 0.05)) && t.eg) || null;
      this.onRelated(book, piece ? { num: piece.num, title: piece.title, page: piece.page, y: piece.y, eg } : t ? { title: t.t, page: t.page, y: t.y || 0, eg } : null);
    };
    $('#vb-scanpdf').onclick = () => { this.hideBar(); const r = this.currentRange(); if (r && this.onScannerPdf) this.onScannerPdf(r); };
    $('#vb-hide').onclick = () => this.hideBar();
    for (const b of this.ebar.querySelectorAll('[data-tool]')) b.onclick = () => this.setEdit(b.dataset.tool);
    $('#eb-done').onclick = () => this.setEdit(null);
    $('#eb-move').onclick = () => this.ebar.classList.toggle('at-top');
    $('#eb-flow').onclick = () => this.startFlow();
    $('#eb-undo').onclick = () => this.undoRedo(true);
    $('#eb-redo').onclick = () => this.undoRedo(false);
    for (const b of this.root.querySelectorAll('[data-size]')) {
      b.onclick = () => { this.style.size = b.dataset.size; this.saveStyle(); this.syncStyle(); };
    }
    $('#eb-prev').onclick = () => this.prev();
    $('#eb-next').onclick = () => this.next();
  }

  toggleBar() { this.bar.hidden ? this.showBar() : this.hideBar(); }
  showBar() {
    this.syncBar(); this.bar.hidden = false; this.slider.hidden = false; this.syncSlider();
    // Der Tipp, der die Leiste öffnet, erzeugt danach noch einen Klick an derselben Stelle –
    // der darf nicht den Knopf auslösen, der jetzt dort liegt.
    this.barShownAt = performance.now();
    if (!this.ghostGuard) {
      this.ghostGuard = (e) => { if (performance.now() - this.barShownAt < 500) { e.preventDefault(); e.stopPropagation(); } };
      for (const el of [this.bar, this.slider]) for (const t of ['click']) el.addEventListener(t, this.ghostGuard, true);
    }
  }
  hideBar() { this.bar.hidden = true; this.slider.hidden = true; this.root.querySelector('#vs-peek').hidden = true; }

  // ---------- Schieber: schnell zu einer Seite ----------
  // Bereich des Schiebers: das Buch (bzw. in Setlisten das Stück), in dem man gerade ist
  sliderRange() {
    const it = this.layout && this.layout.items[0];
    if (!it) return null;
    const seg = this.stream.segments[it.cursor.seg];
    const r = this.opts.ranges[seg.rangeIdx];
    const book = this.books.get(r.bookId);
    const last = Math.min(book.pages, r.to.y > 0 ? r.to.page : r.to.page - 1);
    return { ri: seg.rangeIdx, book, min: r.from.page, max: Math.max(r.from.page, last), page: it.band.page };
  }

  sliderLabel(book, page) {
    const printed = printedPage(book, page);
    const pr = book.pageOffset != null && book.pageOffset !== 0 && printed >= 1 ? `  (gedruckt S. ${printed})` : '';
    return `S. ${page} / ${book.pages}${pr}`;
  }

  syncSlider() {
    if (this.slider.hidden || this.sliding) return;
    const s = this.sliderRange();
    const inp = this.root.querySelector('#vs-range');
    if (!s) return;
    inp.min = s.min; inp.max = s.max; inp.value = s.page;
    inp.disabled = s.max <= s.min;
    this.root.querySelector('#vs-label').textContent = this.sliderLabel(s.book, s.page);
  }

  bindSlider() {
    const inp = this.root.querySelector('#vs-range');
    const peek = this.root.querySelector('#vs-peek');
    const label = this.root.querySelector('#vs-label');
    let timer = null, token = 0;
    const showPeek = async (s, page) => {
      const my = ++token;
      const dpr = window.devicePixelRatio || 1;
      const img = await renderPage(s.book.id, page, Math.round(150 * dpr)).catch(() => null);
      if (!img || my !== token || !this.sliding) return;
      const cv = peek.querySelector('canvas');
      cv.width = img.width; cv.height = img.height;
      cv.getContext('2d').drawImage(img, 0, 0);
      peek.querySelector('span').textContent = 'S. ' + page;
      const r = inp.getBoundingClientRect(), box = this.slider.getBoundingClientRect();
      const f = (page - s.min) / Math.max(1, s.max - s.min);
      const x = r.left - box.left + 12 + f * (r.width - 24);
      peek.style.left = Math.max(80, Math.min(box.width - 80, x)) + 'px';
      peek.hidden = false;
    };
    inp.addEventListener('input', () => {
      const s = this.sliderRange();
      if (!s) return;
      this.sliding = true;
      const page = Number(inp.value);
      label.textContent = this.sliderLabel(s.book, page);
      // Vorschau, sobald der Finger kurz verweilt
      clearTimeout(timer);
      timer = setTimeout(() => showPeek(s, page), 120);
    });
    inp.addEventListener('change', async () => {
      clearTimeout(timer); token++;
      peek.hidden = true;
      inp.blur();   // sonst verstellen Pedal-Tasten (Pfeile) den Schieber
      const s = this.sliderRange();
      this.sliding = false;
      if (!s) return;
      const page = Number(inp.value);
      await this.queue(async () => {
        const c = await this.cursorFor(s.ri, { page, y: 0 }, false);
        if (!c) { toast(`Seite ${page} liegt nicht in diesem Bereich`); return; }
        this.top = c; this.shift = null; this.anchor = null;
        await this.render();
        this.saveLastPosSoon();
        this.offerLearn(s.book, page);
      });
    });
    this.learnBtn = this.root.querySelector('#vlearn');
    this.learnBtn.addEventListener('click', () => {
      const l = this.learnFor; this.hideLearn();
      if (l) this.learnPage(l.book, l.page);
    });
  }

  // ---------- Lernfunktion ----------
  // Nach dem Schieben auf eine Seite, über die die App noch nichts weiß, kurz fragen:
  // gedruckte Seitenzahl (einmal genügt fürs ganze Buch) und Liednummer, die hier beginnt.
  offerLearn(book, page) {
    if (this.settings.learn === false || !book || this.edit || book.ohneRegister) return;
    const needPage = book.pageOffset == null;
    const needNum = !book.register.some((e) => e.page === page) && !(book.learned || []).includes(page);
    if (!needPage && !needNum) return;
    this.learnFor = { book, page };
    this.learnBtn.textContent = needPage && needNum ? '？ Seite und Lied-Nr. eintragen' : needPage ? '？ Gedruckte Seitenzahl eintragen' : '？ Lied-Nr. auf dieser Seite eintragen';
    this.learnBtn.hidden = false;
    clearTimeout(this._learnT);
    this._learnT = setTimeout(() => this.hideLearn(), 7000);
  }
  hideLearn() { clearTimeout(this._learnT); if (this.learnBtn) this.learnBtn.hidden = true; this.learnFor = null; }

  async learnPage(book, page) {
    const needPage = book.pageOffset == null;
    const prev = pieceAt(book, { page, y: 0 });
    const vals = { page: '', num: '', num2: '' };
    let field = needPage ? 'page' : 'num';
    const boxes = {};
    const mk = (k, label) => {
      boxes[k] = el('div', { class: 'lf-field', onclick: () => { field = k; upd(); } }, el('small', {}, label), el('b', {}, ''));
      return boxes[k];
    };
    const f2 = mk('num2', '2. Lied auf der Seite');
    f2.hidden = true;
    const fields = el('div', { class: 'lf-fields' }, ...(needPage ? [mk('page', 'gedruckte Seite')] : []), mk('num', 'Lied-Nr. (beginnt hier)'), f2);
    const add2 = el('button', { class: 'btn lf-add2', onclick: () => { f2.hidden = false; add2.hidden = true; field = 'num2'; upd(); } }, '＋ 2. Lied auf dieser Seite');
    const upd = () => {
      for (const k in boxes) { boxes[k].classList.toggle('on', k === field); boxes[k].querySelector('b').textContent = vals[k] || ' '; }
    };
    const grid = el('div', { class: 'kp-grid' });
    for (const k of ['7', '8', '9', '4', '5', '6', '1', '2', '3', '.', '0', '⌫']) {
      grid.append(el('button', { class: 'kp-key', onclick: () => {
        vals[field] = k === '⌫' ? vals[field].slice(0, -1) : (vals[field] + k).slice(0, 8); upd();
      } }, k));
    }
    const hint = el('div', { class: 'kp-hint' }, `PDF-Seite ${page}` + (prev ? ` · davor zuletzt Nr. ${prev.num}` : '') + '. Feld antippen zum Wechseln. Noten lassen sich dahinter mit zwei Fingern verschieben, ⇅ holt das Feld nach oben.');
    const suf = suffixRow((k) => { if (field !== 'page') { vals[field] = applySuffix(vals[field], k).slice(0, 12); upd(); } });
    upd();
    const res = await dialog({
      title: 'Seite lernen',
      body: el('div', { class: 'kp compact' }, fields, grid, suf, add2, hint),
      dock: true,
      buttons: [
        { label: 'Abbrechen', value: null },
        { label: 'Kein Liedanfang hier', value: () => ({ ...vals, none: true }) },
        { label: 'Speichern', value: () => ({ ...vals }), primary: true },
      ],
      onOpen: (box, close) => {
        const onKey = (e) => {
          if (/^[0-9.]$/.test(e.key) || (field !== 'page' && /^[a-dA-D]$/.test(e.key))) vals[field] += e.key.toLowerCase();
          else if (e.key === 'Backspace') vals[field] = vals[field].slice(0, -1);
          else if (e.key === 'Tab') { const order = [...(needPage ? ['page'] : []), 'num', ...(f2.hidden ? [] : ['num2'])]; field = order[(order.indexOf(field) + 1) % order.length]; }
          else if (e.key === 'Enter') { close({ ...vals }); }
          else return;
          e.preventDefault(); e.stopPropagation(); upd();
        };
        document.addEventListener('keydown', onKey, true);
        new MutationObserver((_, obs) => {
          if (!box.isConnected) { document.removeEventListener('keydown', onKey, true); obs.disconnect(); }
        }).observe(document.body, { childList: true });
      },
    });
    if (!res) return;
    const msgs = [];
    const printed = parseInt(res.page, 10);
    if (needPage && printed >= 1) { book.pageOffset = printed - page; msgs.push(`Seitenzahlen gelernt (S. ${printed})`); }
    if (res.num && !res.none) {
      const bands = await getBands(book.id, page).catch(() => []);
      const put = (num, y) => {
        book.register = book.register.filter((e) => normNum(e.num) !== normNum(num));
        book.register.push({ num, page, y: round4(y), learned: true });
      };
      put(res.num, bands[0] ? bands[0].y0 : 0);
      if (res.num2) {
        // zweites Lied: an der größten Lücke zwischen zwei Notenzeilen (dort steht meist der Titel)
        let gi = -1, gap = -1;
        for (let i = 1; i < bands.length; i++) {
          const g = bands[i].staffTop - bands[i - 1].staffBottom;
          if (g > gap) { gap = g; gi = i; }
        }
        put(res.num2, gi > 0 ? bands[gi].y0 : 0.5);
        msgs.push(`Nr. ${res.num} und ${res.num2} eingetragen` + (gi > 0 ? '' : ' (Anfang von Nr. ' + res.num2 + ' bitte prüfen)'));
      } else msgs.push(`Nr. ${res.num} eingetragen`);
      sortRegister(book);
    } else if (res.none) {
      book.learned = [...new Set([...(book.learned || []), page])];
    }
    if (!msgs.length && !res.none) return;
    await this.save(book);
    await this.render();
    if (msgs.length) toast(msgs.join(' · '));
  }
  syncBar() {
    for (const b of this.root.querySelectorAll('[data-mode]')) b.classList.toggle('on', b.dataset.mode === this.settings.mode);
    const sf = this.root.querySelector('#vb-spielfolge');
    sf.classList.toggle('on', this.settings.spielfolge);
    sf.textContent = this.settings.spielfolge ? 'Spielfolge: an' : 'Spielfolge: aus';
    this.root.querySelector('#vb-setlist').hidden = this.opts && this.opts.kind !== 'book';
  }

  // ---------- Vorbereiten ----------
  setEdit(tool) {
    this.commitCover();
    this.edit = tool ? { tool, pending: null } : null;
    this.ebar.hidden = !tool;
    for (const b of this.ebar.querySelectorAll('[data-tool]')) b.classList.toggle('on', b.dataset.tool === tool);
    const hints = {
      repeat: 'Mit dem Finger über den Beginn der Wiederholung streichen (orange).',
      bracket: 'Anfang des Abschnitts antippen, dann das Ende. Danach die Nummer(n) eingeben.',
      piece: 'Dort antippen, wo ein Lied beginnt (am Titel). Dann die Liednummer eingeben.',
      erase: 'Eine Marke, Klammer, Notiz oder einen Liedanfang antippen, um sie zu löschen. Auch Radiertes kommt so zurück.',
      pen: 'Mit dem Finger schreiben. Farbe und Strichstärke unten wählen.',
      hl: 'Über eine Stelle streichen, um sie farbig zu markieren. „gerade“: der Strich wird exakt waagerecht oder senkrecht.',
      rub: 'Über Noten streichen: Sie verschwinden, die Notenlinien bleiben stehen.',
      rect: 'Ein Rechteck aufziehen, um eine Stelle weiß abzudecken. Überschneidende Rechtecke werden eine Fläche. Die roten Ecken lassen sich verschieben; „✓ Fläche fertig“ bestätigt. Eine vorhandene Fläche antippen, um sie wieder zu bearbeiten.',
      text: 'Dort antippen, wo der Text stehen soll. Vorhandenen Text antippen, um ihn zu ändern.',
      play: 'Kästchen um eine Stelle ziehen – sie wird vorgespielt (Schleife, Tempo und Stimmen im Feld oben). Eine Zeile antippen = ganze Zeile; „Ganzes Stück“ spielt das Stück. Die Notenerkennung ist ein Versuch und kann sich irren.',
      copy: 'Einen Bereich aufziehen (z. B. einen Takt oder eine Zeile). Danach mit „Einfügen“ an anderer Stelle einsetzen.',
      paste: 'Finger aufsetzen: Der kopierte Bereich erscheint über dem Finger und rastet auf die Notenlinien ein. Loslassen setzt ihn.',
      nav: 'Sprungzeichen wählen und auf das gedruckte Zeichen legen (Finger aufsetzen – es erscheint darüber, loslassen setzt es). Mit „Spielfolge: an“ blättert das Pedal danach – beim Spielen immer nur vorwärts blättern, auch die Sprünge zurück macht die App selbst. ⊕ an beide Stellen legen (Absprung und Coda). „▶“ = Stückanfang für D.C., falls das Buch keine Liednummern hat. Noten verschieben: mit zwei Fingern wischen.',
      stamp: 'Zeichen wählen, dann den Finger aufsetzen: Das Zeichen erscheint über dem Finger und rastet auf Linie/Zwischenraum ein. Loslassen setzt es.',
    };
    this.root.querySelector('#eb-hint').textContent = tool ? hints[tool] || '' : '';
    this.syncStyle();
    this.syncUndo();
    if (this.isOpen() && this.layout) this.render();
  }

  // Farbe und Größe für das aktuelle Werkzeug
  syncStyle() {
    const tool = this.edit && this.edit.tool;
    const row = this.root.querySelector('#eb-style');
    const colored = tool === 'pen' || tool === 'hl' || tool === 'text';
    row.hidden = !(colored || tool === 'rub' || tool === 'stamp' || tool === 'nav' || (tool === 'rect' && this.edit.cover));
    if (row.hidden) return;
    const box = this.root.querySelector('#eb-colors');
    box.replaceChildren();
    if (tool === 'rect') {
      this.root.querySelector('#eb-sizes').hidden = true;
      box.classList.remove('stamps');
      box.append(el('button', { class: 'btn primary', onclick: () => { this.commitCover(); this.syncStyle(); this.render(); } }, '✓ Fläche fertig'));
      return;
    }
    this.root.querySelector('#eb-sizes').hidden = tool === 'stamp' || tool === 'nav';
    box.classList.toggle('stamps', tool === 'stamp' || tool === 'nav');
    if (tool === 'nav') {
      for (const k of NAV_KINDS) {
        const b = el('button', { class: 'stamp-btn nav-btn' + ((this.style.nav || 'segno') === k.id ? ' on' : ''), title: k.label });
        b.append(navIcon(k.id, 34));
        b.onclick = () => { this.style.nav = k.id; this.saveStyle(); this.syncStyle(); };
        box.append(b);
      }
      const ps = PULSE_STYLES.find((p) => p[0] === (this.settings.pulseStyle || 'kreis')) || PULSE_STYLES[0];
      box.append(el('button', { class: 'btn small', title: 'Wie das Ziel-Zeichen beim Sprung auf sich aufmerksam macht – antippen wechselt und führt vor', onclick: () => this.cyclePulse() }, `Blickfang: ${ps[1]} ▸`));
      return;
    }
    if (tool === 'stamp') {
      for (const st of STAMPS) {
        const b = el('button', { class: 'stamp-btn' + (this.style.stamp === st.id ? ' on' : ''), title: st.label });
        b.append(stampIcon(st.id, 34));
        b.onclick = () => { this.style.stamp = st.id; this.saveStyle(); this.syncStyle(); };
        box.append(b);
      }
      return;
    }
    if (tool === 'hl') {
      const b = el('button', { class: 'btn small hl-mode', title: 'gerade (waagerecht/senkrecht) oder frei Hand' },
        this.style.hlFree ? '〰 Freihand' : '― gerade');
      b.onclick = () => { this.style.hlFree = !this.style.hlFree; this.saveStyle(); this.syncStyle(); };
      box.append(b);
    }
    if (colored) {
      const key = tool === 'hl' ? 'hl' : tool;
      for (const col of tool === 'hl' ? HL_COLORS : PEN_COLORS) {
        const b = el('button', { class: 'swatch' + (this.style[key] === col ? ' on' : ''), style: `background:${col}`, title: col });
        b.onclick = () => { this.style[key] = col; this.saveStyle(); this.syncStyle(); };
        box.append(b);
      }
    }
    for (const b of this.root.querySelectorAll('[data-size]')) b.classList.toggle('on', b.dataset.size === this.style.size);
  }
  saveStyle() { saveSettings({ noteStyle: { ...this.style } }); }

  // Strichbreite (gespeichert als Anteil der Seitenbreite) und Vorschau-Stil
  strokeStyleFor(tool, it) {
    const W = this.canvas.width, dw = W * it.scale, dpr = this.dpr;
    const size = this.style.size || 'm';
    if (tool === 'repeat') return { w: 0, preview: ORANGE, previewW: 16 * dpr };
    if (tool === 'rub') {
      const pxPerY = it.h / (it.band.y1 - it.band.y0);
      const space = it.band.space || 0.008;
      const w = (SIZE.rub[size] * space * pxPerY) / dw;
      return { w, preview: '#fff', previewW: w * dw };
    }
    const w = SIZE[tool][size];
    const color = this.style[tool];
    return { w, color, preview: tool === 'hl' ? hexA(color, 0.4) : color, previewW: w * dw };
  }

  // ---------- Speichern mit Rückgängig ----------
  async save(book) {
    const before = this.snaps.get(book.id), after = snapOf(book);
    if (before !== after) {
      this.undoStack.push({ id: book.id, before, after });
      if (this.undoStack.length > 200) this.undoStack.shift();
      this.redoStack = [];
      this.snaps.set(book.id, after);
    }
    await saveBook(book);
    this.syncUndo();
  }
  async undoRedo(back) {
    if (back && this.edit && this.edit.flow && this.edit.flow.picks.length) {
      this.edit.flow.picks.pop(); this.flowHint(); await this.render(); return;
    }
    const from = back ? this.undoStack : this.redoStack, to = back ? this.redoStack : this.undoStack;
    const op = from.pop();
    if (!op) { toast(back ? 'Nichts zum Rückgängigmachen' : 'Nichts zum Wiederholen'); return; }
    to.push(op);
    const book = this.books.get(op.id);
    const state = back ? op.before : op.after;
    Object.assign(book, JSON.parse(state));
    this.snaps.set(op.id, state);
    await saveBook(book);
    this.syncUndo();
    await this.rebuildHere();
  }
  syncUndo() {
    const u = this.root.querySelector('#eb-undo'), r = this.root.querySelector('#eb-redo');
    if (u) u.disabled = !((this.undoStack && this.undoStack.length) || (this.edit && this.edit.flow && this.edit.flow.picks.length));
    if (r) r.disabled = !(this.redoStack && this.redoStack.length);
  }
  rebuildHere() {
    const it = this.layout && this.layout.items[0];
    if (!it) return this.render();
    return this.rebuild({ range: this.stream.segments[it.cursor.seg].rangeIdx, pos: { page: it.band.page, y: it.band.y0 } });
  }

  // Ziel für einen Stempel berechnen: über dem Finger, eingerastet auf Linie/Zwischenraum
  stampTarget(cx, cy) {
    const p = this.hit(cx, cy - FINGER_OFFSET);
    if (!p) return null;
    const id = this.style.stamp || 'q', info = stampInfo(id);
    const b = p.item.band;
    let y = p.y, sp = b.space || 0.008, ledgers = [], down = false;
    const staff = nearestStaff(b, p.y);
    if (staff) {
      sp = staff.sp;
      if (info.head || info.snap) {
        const k = Math.round((p.y - staff.top) / (sp / 2));
        const last = 2 * (staff.n - 1);
        if (k >= -9 && k <= last + 9) {
          y = staff.top + k * sp / 2;
          if (info.head) {
            for (let j = -2; j >= k; j -= 2) ledgers.push(round4(staff.top + j * sp / 2));
            for (let j = last + 2; j <= k; j += 2) ledgers.push(round4(staff.top + j * sp / 2));
            down = k <= last / 2;
          }
        }
      }
    }
    return {
      bookId: p.bookId, item: p.item,
      note: { type: 'stamp', stamp: id, page: p.page, x: round4(p.x), y: round4(y), sp: round4(sp), ledgers, down },
    };
  }

  // Ziel für ein Sprungzeichen: über dem Finger; 𝄆/𝄇 rasten auf die Höhe des Notensystems ein
  navTarget(cx, cy) {
    const p = this.hit(cx, cy - FINGER_OFFSET);
    if (!p) return null;
    const kind = this.style.nav || 'segno';
    const b = p.item.band;
    const staff = nearestStaff(b, p.y);
    const sp = staff ? staff.sp : (b.space || 0.008);
    let y = p.y, h;
    if (kind === 'repStart' || kind === 'repEnd') {
      if (staff) { y = staff.top; h = staff.bottom - staff.top; } else { h = 4 * sp; y = p.y - h / 2; }
    }
    const it = p.item, dw = this.canvas.width * it.scale, pxPerY = it.h / (b.y1 - b.y0);
    const hw = (navHalfWidth(kind, this.ctx) * sp * pxPerY) / dw;
    const note = { type: 'nav', kind, page: p.page, x: round4(p.x), y: round4(y), sp: round4(sp), hw: round4(hw) };
    if (h) note.h = round4(h);
    return { bookId: p.bookId, item: it, note };
  }

  // Ziel-Zeichen nach einem Sprung kurz aufschwellen lassen, damit der Blick es findet
  pulse(mark) {
    if (!mark || !this.layout) return;
    const it = this.layout.items.find((i) => i.band.page === mark.page &&
      (mark.y + (mark.h || 0) / 2) >= i.band.y0 && (mark.y + (mark.h || 0) / 2) <= i.band.y1);
    if (!it) return;
    const W = this.canvas.width, dw = W * it.scale, dx = (W - dw) / 2, m = this.mapper(it, dx, dw), dpr = this.dpr;
    const pxPerY = it.h / (it.band.y1 - it.band.y0);
    const sp = mark.sp * pxPerY, h = (mark.h || 4 * mark.sp) * pxPerY;
    const X = m.x(mark.x), Y = m.y(mark.y);
    const box = navBox(mark.kind, sp, h);
    const size = Math.ceil(box.r * 2);
    // das Zeichen selbst
    const cv = el('canvas', { class: 'fx-glyph' });
    cv.width = size; cv.height = size;
    drawNav(cv.getContext('2d'), mark.kind, size / 2 - box.cx, size / 2 - box.cy, sp, h);
    cv.style.width = size / dpr + 'px'; cv.style.height = size / dpr + 'px';
    // Effekt um die Mitte des Zeichens herum
    const style = this.settings.pulseStyle || 'kreis';
    const D = Math.max(size / dpr, 70);          // Grundgröße in CSS-Pixeln
    const fx = el('div', { class: 'nav-fx fx-' + style });
    const r = this.canvas.getBoundingClientRect(), rr = this.root.getBoundingClientRect();
    fx.style.left = (r.left - rr.left) + (X + box.cx) / dpr + 'px';
    fx.style.top = (r.top - rr.top) + (Y + box.cy) / dpr + 'px';
    const circle = (cls, d, delay = 0) => {
      const e = el('div', { class: cls });
      e.style.width = e.style.height = d + 'px';
      if (delay) e.style.animationDelay = delay + 's';
      return e;
    };
    if (style === 'kreis') fx.append(circle('fx-disc', D * 4), circle('fx-ring', D * 4));
    else if (style === 'wellen') fx.append(circle('fx-wave', D * 2.6), circle('fx-wave', D * 2.6, 0.3), circle('fx-wave', D * 2.6, 0.6));
    else if (style === 'blinken') fx.append(circle('fx-halo', D * 1.6));
    else fx.append(circle('fx-soft', D * 1.2));
    fx.append(cv);
    this.root.append(fx);
    setTimeout(() => fx.remove(), 1700);
  }

  // Blickfang-Variante wechseln und gleich am ersten sichtbaren Sprungzeichen vorführen
  async cyclePulse() {
    const list = PULSE_STYLES.map((p) => p[0]);
    const cur = this.settings.pulseStyle || 'kreis';
    const next = list[(list.indexOf(cur) + 1) % list.length];
    this.settings = await saveSettings({ pulseStyle: next });
    this.syncStyle();
    this.demoPulse();
  }

  demoPulse() {
    for (const it of this.layout ? this.layout.items : []) {
      const book = this.books.get(it.band.bookId);
      const n = (book.notes || []).find((q) => q.type === 'nav' && q.page === it.band.page &&
        q.y + (q.h || 0) / 2 >= it.band.y0 && q.y + (q.h || 0) / 2 <= it.band.y1);
      if (n) { this.pulse(n); return; }
    }
    toast('Zum Vorführen ein Sprungzeichen auf den Bildschirm holen');
  }

  previewStamp(pl, cx, cy) {
    const ctx = this.ctx, dpr = this.dpr, c = this.canvas;
    ctx.drawImage(pl.base, 0, 0);
    const tool = this.edit && this.edit.tool;
    const t = tool === 'paste' ? this.pasteTarget(cx, cy) : tool === 'nav' ? this.navTarget(cx, cy) : this.stampTarget(cx, cy);
    pl.target = t;
    if (!t) return;
    const it = t.item, W = c.width, dw = W * it.scale, dx = (W - dw) / 2, m = this.mapper(it, dx, dw);
    ctx.save();
    ctx.beginPath(); ctx.rect(0, it.top, W, it.h); ctx.clip();
    this.drawNote(t.note, it, dx, dw, null, m);
    ctx.restore();
    // Lupe: Umgebung des Zeichens vergrößert, links oberhalb, damit der Finger nichts verdeckt
    const r = c.getBoundingClientRect();
    const X = m.x(t.note.x), Y = m.y(t.note.y);
    const R = LOUPE_R * dpr, zoom = 2.2, src = R / zoom;
    let lx = X - R * 1.6, ly = Y - R * 1.4;
    if (lx < R + 4) lx = X + R * 1.6;
    if (ly < R + 4) ly = R + 4;
    ctx.save();
    ctx.beginPath(); ctx.arc(lx, ly, R, 0, Math.PI * 2); ctx.closePath();
    ctx.fillStyle = '#fff'; ctx.fill();
    ctx.clip();
    ctx.drawImage(c, X - src, Y - src, src * 2, src * 2, lx - R, ly - R, R * 2, R * 2);
    ctx.restore();
    ctx.save();
    ctx.strokeStyle = '#8a5a12'; ctx.lineWidth = 3 * dpr;
    ctx.beginPath(); ctx.arc(lx, ly, R, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = 'rgba(138,90,18,0.5)'; ctx.lineWidth = 1 * dpr;
    ctx.beginPath(); ctx.moveTo(lx - 8 * dpr, ly); ctx.lineTo(lx + 8 * dpr, ly); ctx.moveTo(lx, ly - 8 * dpr); ctx.lineTo(lx, ly + 8 * dpr); ctx.stroke();
    ctx.restore();
    void r;
  }

  // ---------- Ablauf-Assistent (D.C./D.S. al Coda/Fine) ----------
  async startFlow() {
    const kind = await dialog({
      title: 'Ablauf-Assistent',
      body: el('div', {},
        el('p', {}, 'Welche Anweisung steht im Stück? Danach tippst du nacheinander die gefragten Zeilen an – die App setzt die nummerierten Klammern selbst.'),
        el('p', { class: 'meta' }, 'Zwischendurch mit ◀ ▶ blättern, wenn das Stück über mehrere Seiten geht.')),
      buttons: [
        ...Object.entries(FLOWS).map(([k, f]) => ({ label: f.label, value: k })),
        { label: 'Abbrechen', value: null },
      ],
    });
    if (!kind) return;
    this.setEdit('flow');
    this.edit.flow = { kind, picks: [] };
    this.flowHint();
    await this.render();
  }

  flowHint() {
    const f = this.edit.flow, def = FLOWS[f.kind];
    const i = f.picks.length;
    this.root.querySelector('#eb-hint').textContent =
      `${def.label} – Schritt ${i + 1} von ${def.steps.length}. Bitte antippen: ${def.steps[i]}.` + (i ? '  (↶ nimmt den letzten Tipp zurück)' : '');
    this.syncUndo();
  }

  async flowTap(p) {
    const f = this.edit.flow;
    if (!f) return;
    const def = FLOWS[f.kind];
    const bands = await getBands(p.bookId, p.page);
    const band = bands.find((b) => p.y >= b.y0 && p.y <= b.y1) || bands[0];
    if (f.picks.length && f.picks[0].bookId !== p.bookId) { toast('Bitte im selben Buch bleiben'); return; }
    f.picks.push({ bookId: p.bookId, page: p.page, y0: band.y0, y1: band.y1 });
    if (f.picks.length < def.steps.length) { this.flowHint(); await this.render(); return; }
    // fertig: Klammern bilden
    const book = this.books.get(p.bookId);
    const pk = f.picks;
    const first = { page: pk[0].page, y: pk[0].y0 }, last = { page: pk[pk.length - 1].page, y: pk[pk.length - 1].y1 };
    const old = book.brackets.filter((b) => posCmp(b.start, last) < 0 && posCmp(b.end, first) > 0);
    if (old.length) {
      const rep = await dialog({
        title: 'Vorhandene Klammern',
        body: el('p', {}, `In diesem Stück gibt es schon ${old.length} Klammer(n). Ersetzen?`),
        buttons: [{ label: 'Behalten', value: false }, { label: 'Ersetzen', value: true, primary: true }],
      });
      if (rep) book.brackets = book.brackets.filter((b) => !old.includes(b));
    }
    for (const [num, a, b] of def.brackets) {
      let start = { page: pk[a].page, y: pk[a].y0 }, end = { page: pk[b].page, y: pk[b].y1 };
      if (posCmp(end, start) <= 0) { toast('Die Reihenfolge der Zeilen passt nicht – bitte noch einmal.'); this.edit.flow.picks = []; this.flowHint(); await this.render(); return; }
      book.brackets.push({ id: newId(), start, end, nums: [num] });
    }
    await this.save(book);
    this.setEdit('bracket');
    toast(`${def.label}: ${def.brackets.length} Abschnitte gesetzt. Mit „Spielfolge an“ blättert das Pedal jetzt in dieser Reihenfolge.`, 4500);
    if (this.settings.spielfolge) await this.rebuildHere(); else await this.render();
  }

  drawFlow() {
    const f = this.edit.flow, def = FLOWS[f.kind];
    const ctx = this.ctx, dpr = this.dpr, W = this.canvas.width;
    f.picks.forEach((pk, i) => {
      const it = this.layout.items.find((x) => x.band.page === pk.page && pk.y0 < x.band.y1 && pk.y1 > x.band.y0);
      if (!it) return;
      const dw = W * it.scale, dx = (W - dw) / 2, m = this.mapper(it, dx, dw);
      const y0 = m.y(Math.max(pk.y0, it.band.y0)), y1 = m.y(Math.min(pk.y1, it.band.y1));
      ctx.save();
      ctx.fillStyle = 'rgba(110,60,200,0.12)'; ctx.fillRect(0, y0, W, y1 - y0);
      ctx.fillStyle = BRACKET; ctx.font = `bold ${14 * dpr}px system-ui`;
      const label = `${i + 1}. ${def.steps[i].replace(/^die /, '')}`;
      const tw = ctx.measureText(label).width;
      ctx.fillRect(W - tw - 26 * dpr, y0 + 4 * dpr, tw + 16 * dpr, 22 * dpr);
      ctx.fillStyle = '#fff'; ctx.textBaseline = 'middle';
      ctx.fillText(label, W - tw - 18 * dpr, y0 + 15 * dpr);
      ctx.restore();
    });
  }

  // ---------- Kopieren / Einfügen ----------
  async copyRegion(bx) {
    const x0 = Math.max(0, Math.min(bx.x0, bx.x1)), x1 = Math.min(1, Math.max(bx.x0, bx.x1));
    const y0 = Math.max(0, Math.min(bx.y0, bx.y1)), y1 = Math.min(1, Math.max(bx.y0, bx.y1));
    const { canvas, W, H } = await pageCanvasWithNotes(bx.bookId, bx.page, 1400, this);
    const sx = Math.round(x0 * W), sy = Math.round(y0 * H);
    const sw = Math.max(1, Math.round((x1 - x0) * W)), sh = Math.max(1, Math.round((y1 - y0) * H));
    const c = document.createElement('canvas');
    c.width = sw; c.height = sh;
    c.getContext('2d').drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);
    // Notenlinien im Ausschnitt merken: zum Einrasten und Anpassen der Größe beim Einfügen
    const bands = await getBands(bx.bookId, bx.page);
    const mid = (y0 + y1) / 2;
    const band = bands.find((b) => mid >= b.y0 && mid <= b.y1) || bands[0];
    // Bezug: oberstes System, dessen oberste Linie im Ausschnitt liegt
    const st = band && (stavesOf(band).find((x) => x.top >= y0 - x.sp * 0.5 && x.top <= y1) || null);
    const aspect = H / W;
    let staffOff = null, spW = ((band && band.space) || 0.008) * aspect;
    if (st) { staffOff = (st.top - y0) / (y1 - y0); spW = st.sp * aspect; }
    const src = c.toDataURL('image/png');
    await this.loadImg(src);
    this.clipboard = { src, w: x1 - x0, ar: sh / sw, staffOff, spW };
    this.setEdit('paste');
    toast('Kopiert – jetzt an die Zielstelle tippen');
  }

  pasteTarget(cx, cy) {
    const p = this.hit(cx, cy - FINGER_OFFSET);
    const cb = this.clipboard;
    if (!p || !cb) return null;
    const it = p.item, b = it.band;
    const dw = this.canvas.width * it.scale;
    const aspect = (it.h / (b.y1 - b.y0)) / dw;   // Seitenhöhe / Seitenbreite
    const st = nearestStaff(b, p.y);
    const k = st && cb.spW ? (st.sp * aspect) / cb.spW : 1;   // an den Linienabstand des Ziels anpassen
    const w = cb.w * k, h = (w * cb.ar) / aspect;
    let x = p.x - w / 2, y = p.y - h / 2;
    if (cb.staffOff != null) {
      const curTop = y + cb.staffOff * h;
      const st2 = nearestStaff(b, curTop);
      if (st2 && Math.abs(st2.top - curTop) < st2.sp * 3) y = st2.top - cb.staffOff * h;
    }
    return { bookId: p.bookId, item: it, note: { type: 'img', page: p.page, x: round4(x), y: round4(y), w: round4(w), ar: cb.ar, src: cb.src } };
  }

  getImg(src) {
    const e = this.imgCache.get(src);
    if (e && e.complete) return e;
    if (!e) this.loadImg(src).then(() => this.isOpen() && this.render());
    return null;
  }
  loadImg(src) {
    let im = this.imgCache.get(src);
    if (!im) { im = new Image(); im.src = src; this.imgCache.set(src, im); }
    return im.decode().catch(() => {});
  }
  async preloadImages(notes) {
    await Promise.all(notes.filter((n) => n.type === 'img').map((n) => this.loadImg(n.src)));
  }

  async addNote(bookId, note) {
    const book = this.books.get(bookId);
    if (!book.notes) book.notes = [];
    book.notes.push({ id: newId(), ...note });
    await this.save(book);
    if (note.type === 'nav') await this.rebuildHere(); else await this.render();
  }

  // Notiz an einer Stelle finden (oberste zuerst)
  noteAt(book, p) {
    const it = p.item, W = this.canvas.width, dw = W * it.scale, dpr = this.dpr;
    const pxPerY = it.h / (it.band.y1 - it.band.y0);
    const tol = 22 * dpr;
    const notes = book.notes || [];
    for (let i = notes.length - 1; i >= 0; i--) {
      const n = notes[i];
      if (n.page !== p.page) continue;
      if (n.pts) {
        const r = tol + (n.w * dw) / 2;
        if (n.pts.some(([x, y]) => Math.hypot((x - p.x) * dw, (y - p.y) * pxPerY) < r)) return i;
      } else if (n.type === 'nav') {
        const cy = n.y + (n.h || 0) / 2, cx = n.kind.startsWith('volta') ? n.x + 4 * n.sp * pxPerY / dw : n.x;
        if (Math.hypot((cx - p.x) * dw, (cy - p.y) * pxPerY) < Math.max(tol, 3.5 * n.sp * pxPerY)) return i;
      } else if (n.type === 'stamp') {
        if (Math.hypot((n.x - p.x) * dw, (n.y - p.y) * pxPerY) < Math.max(tol, 1.6 * n.sp * pxPerY)) return i;
      } else if (n.type === 'cover') {
        if (pointInPoly([p.x, p.y], n.poly)) return i;
      } else if (n.type === 'rect') {
        if (p.x >= n.x && p.x <= n.x + n.w && p.y >= n.y && p.y <= n.y + n.h) return i;
      } else if (n.type === 'img') {
        const h = (n.w * dw * n.ar) / pxPerY;
        if (p.x >= n.x && p.x <= n.x + n.w && p.y >= n.y && p.y <= n.y + h) return i;
      } else if (n.type === 'text') {
        const ctx = this.ctx, fs = n.size * dw;
        ctx.save(); ctx.font = `600 ${fs}px system-ui, sans-serif`;
        const tw = ctx.measureText(n.text).width / dw; ctx.restore();
        const th = (fs * 1.2) / pxPerY;
        if (p.x >= n.x - 0.01 && p.x <= n.x + tw + 0.01 && p.y >= n.y - th * 0.3 && p.y <= n.y + th * 1.3) return i;
      }
    }
    return -1;
  }

  // Bildschirmpunkt → Seitenposition
  // Seitenposition → Bildschirm (CSS-Pixel); null, wenn gerade nicht zu sehen
  pageToScreen(bookId, page, x, y) {
    if (!this.layout) return null;
    const W = this.canvas.width, dpr = this.dpr || 1;
    for (const it of this.layout.items) {
      const b = it.band;
      if (b.page !== page || b.bookId !== bookId || y < b.y0 || y > b.y1) continue;
      const dw = W * it.scale, dx = (W - dw) / 2, m = this.mapper(it, dx, dw);
      return { x: m.x(x) / dpr, y: m.y(y) / dpr, scale: it.scale };
    }
    return null;
  }

  // Bildschirm (Client-Koordinaten) → Seite
  screenToPage(cx, cy) {
    if (!this.layout) return null;
    const r = this.canvas.getBoundingClientRect(), dpr = this.dpr || 1, W = this.canvas.width;
    const X = (cx - r.left) * dpr, Y = (cy - r.top) * dpr;
    for (const it of this.layout.items) {
      if (Y < it.top || Y > it.top + it.h) continue;
      const b = it.band, dw = W * it.scale, dx = (W - dw) / 2;
      return { bookId: b.bookId, page: b.page, x: (X - dx) / dw, y: b.y0 + (Y - it.top) / it.h * (b.y1 - b.y0) };
    }
    return null;
  }

  // Vorspielen: Kästchen (oder angetippte Zeile)
  async playBox(bx, tap) {
    this.render();
    if (tap) {
      const bands = await getBands(bx.bookId, bx.page);
      const b = bands.find((k) => bx.y0 >= k.y0 && bx.y0 <= k.y1);
      if (!b) return;
      bx = { ...bx, x0: 0, x1: 1, y0: b.y0, y1: b.y1 };
    }
    try { await this.player.openRegion(bx); } catch (e) { console.error(e); toast('Erkennung fehlgeschlagen: ' + e.message, 4000); }
  }

  // Vorspielen: ganzes Stück, in dem die aktuelle Ansicht liegt
  async playPiece() {
    const it = this.layout && this.layout.items[0];
    if (!it) return;
    const book = this.books.get(it.band.bookId);
    const pos = { page: it.band.page, y: it.band.y0 + 0.001 };
    const entry = pieceAt(book, pos);
    const from = entry ? { page: entry.page, y: entry.y || 0 } : { page: pos.page, y: 0 };
    const to = entry ? pieceEnd(book, entry) : rangeEndAfter(book, from);
    const label = entry ? `Nr. ${entry.num}${entry.title ? ' ' + entry.title : ''}` : `ab S. ${from.page}`;
    try { await this.player.openRange(book.id, from, to, label); } catch (e) { console.error(e); toast('Erkennung fehlgeschlagen: ' + e.message, 4000); }
  }

  hit(cx, cy, onlyPage) {
    if (!this.layout) return null;
    const r = this.canvas.getBoundingClientRect();
    const X = (cx - r.left) * this.dpr, Y = (cy - r.top) * this.dpr;
    const W = this.canvas.width;
    for (const it of this.layout.items) {
      if (Y < it.top || Y > it.top + it.h) continue;
      if (onlyPage && it.band.page !== onlyPage) continue;
      const dw = W * it.scale, dx = (W - dw) / 2;
      const b = it.band;
      return {
        page: b.page, bookId: b.bookId, item: it,
        x: (X - dx) / dw,
        y: b.y0 + (Y - it.top) / it.h * (b.y1 - b.y0),
      };
    }
    return null;
  }

  async addMark(page, pts) {
    const book = this.books.get(this.layout.items[0].band.bookId);
    const it = this.layout.items.find((i) => i.band.page === page);
    const b = it ? this.books.get(it.band.bookId) : book;
    b.marks.push({ id: newId(), page, pts, kind: 'repeat' });
    await this.save(b);
    await this.render();
    toast('Wiederholungsmarke gesetzt');
  }

  async editTap(cx, cy) {
    const p = this.hit(cx, cy);
    if (!p) return;
    const book = this.books.get(p.bookId);
    const tool = this.edit.tool;
    if (tool === 'flow') { await this.flowTap(p); return; }
    if (tool === 'piece') {
      const prevEntry = pieceAt(book, p);
      const suggestion = prevEntry ? nextNum(prevEntry.num) : '';
      const num = await keypad('Liednummer für diesen Liedanfang', suggestion, `Seite ${p.page}`, 'Eintragen');
      if (!num) return;
      const existing = findEntry(book, num);
      if (existing) {
        const ok = await dialog({
          title: `Nr. ${num} gibt es schon`,
          body: el('p', {}, `Bisher auf Seite ${existing.page}. Verschieben?`),
          buttons: [{ label: 'Abbrechen', value: false }, { label: 'Verschieben', value: true, primary: true }],
        });
        if (!ok) return;
        book.register = book.register.filter((e) => e !== existing);
      }
      book.register.push({ num, page: p.page, y: round4(Math.max(0, p.y - 0.01)) });
      sortRegister(book);
      await this.save(book);
      await this.render();
      toast(`Nr. ${num} eingetragen`);
    } else if (tool === 'bracket') {
      const bands = await getBands(p.bookId, p.page);
      const band = bands.find((b) => p.y >= b.y0 && p.y <= b.y1) || bands[0];
      if (!this.edit.pending) {
        this.edit.pending = { page: p.page, y: band.y0, bookId: p.bookId };
        await this.render();
        return;
      }
      const a = this.edit.pending;
      this.edit.pending = null;
      if (a.bookId !== p.bookId) { toast('Anfang und Ende müssen im selben Buch liegen'); await this.render(); return; }
      let start = { page: a.page, y: a.y }, end = { page: p.page, y: band.y1 };
      if (posCmp(end, start) <= 0) {
        // falsch herum angetippt
        const bandsA = await getBands(p.bookId, a.page);
        const bandA = bandsA.find((b) => Math.abs(b.y0 - a.y) < 1e-6) || bandsA[0];
        start = { page: p.page, y: band.y0 }; end = { page: a.page, y: bandA.y1 };
      }
      // Nummernvorschlag: nächste freie Nummer innerhalb desselben Stücks
      const piece = pieceAt(book, start);
      const pFrom = piece ? { page: piece.page, y: piece.y } : { page: start.page - 3, y: 0 };
      const pTo = piece ? pieceEnd(book, piece) : { page: start.page + 4, y: 0 };
      const used = new Set(book.brackets
        .filter((b) => posCmp(b.start, pFrom) >= 0 && posCmp(b.start, pTo) < 0)
        .flatMap((b) => b.nums));
      let sug = 1; while (used.has(sug)) sug++;
      const txt = await promptText('Nummer(n) für diesen Abschnitt', String(sug), 'z. B. 1 oder 1,3');
      if (!txt) { await this.render(); return; }
      const nums = txt.split(/[,; ]+/).map(Number).filter((n) => Number.isFinite(n) && n > 0);
      if (!nums.length) { toast('Keine gültige Nummer'); await this.render(); return; }
      book.brackets.push({ id: newId(), start, end, nums });
      await this.save(book);
      if (this.settings.spielfolge) {
        const it = this.layout.items[0];
        await this.rebuild({ range: this.stream.segments[it.cursor.seg].rangeIdx, pos: { page: it.band.page, y: it.band.y0 } });
      } else await this.render();
      toast(`Abschnitt ${nums.join(',')} gesetzt`);
    } else if (tool === 'erase') {
      await this.eraseAt(p, book);
    } else if (tool === 'text') {
      const i = this.noteAt(book, p);
      const old = i >= 0 && book.notes[i].type === 'text' ? book.notes[i] : null;
      const txt = await promptText(old ? 'Text ändern (leer = löschen)' : 'Text einfügen', old ? old.text : '', 'z. B. „2. Mal lauter“');
      if (txt == null) return;
      if (old) {
        if (txt) old.text = txt; else book.notes.splice(i, 1);
        await this.save(book); await this.render();
      } else if (txt) {
        const it = p.item, dw = this.canvas.width * it.scale, pxPerY = it.h / (it.band.y1 - it.band.y0);
        const size = SIZE.text[this.style.size || 'm'];
        // Text mittig zur Tippstelle (Höhe), links beginnend an der Tippstelle
        const y = p.y - (size * dw * 0.6) / pxPerY;
        await this.addNote(p.bookId, { type: 'text', page: p.page, x: round4(p.x), y: round4(y), text: txt, size, color: this.style.text });
      }
    }
  }

  // ---------- Abdeckflächen ----------
  activeCover() {
    const ac = this.edit && this.edit.cover;
    if (!ac) return null;
    const book = this.books.get(ac.bookId);
    return (book.notes || []).find((n) => n.id === ac.id) || null;
  }

  // neues Rechteck: mit allen überlappenden Flächen derselben Seite zu einer Fläche vereinigen
  async addCover(bx) {
    const book = this.books.get(bx.bookId);
    if (!book.notes) book.notes = [];
    const rp = rectPoly(round4(bx.x0), round4(bx.y0), round4(bx.x1), round4(bx.y1));
    const hits = book.notes.filter((n) => n.page === bx.page && (n.type === 'cover' || n.type === 'rect') && overlaps(polyOf(n), rp));
    let note;
    if (hits.length) {
      const poly = union([...hits.map(polyOf), rp]).map(([x, y]) => [round4(x), round4(y)]);
      const at = book.notes.indexOf(hits[0]);
      note = { id: newId(), type: 'cover', page: bx.page, poly };
      book.notes = book.notes.filter((n) => !hits.includes(n));
      book.notes.splice(Math.min(at, book.notes.length), 0, note);
    } else {
      note = { id: newId(), type: 'cover', page: bx.page, poly: rp };
      book.notes.push(note);
    }
    await this.save(book);
    this.edit.cover = { bookId: book.id, id: note.id };
    this.syncStyle();
    await this.render();
    if (hits.length) toast('Mit der vorhandenen Fläche verbunden');
  }

  // Tippen: vorhandene Fläche zum Bearbeiten wählen bzw. Bearbeitung beenden
  async coverTap(cx, cy) {
    const p = this.hit(cx, cy);
    const book = p && this.books.get(p.bookId);
    const i = book ? this.noteAt(book, p) : -1;
    const n = i >= 0 ? book.notes[i] : null;
    this.commitCover();
    if (n && (n.type === 'cover' || n.type === 'rect')) {
      if (n.type === 'rect') { const poly = polyOf(n); delete n.x; delete n.y; delete n.w; delete n.h; n.type = 'cover'; n.poly = poly; }
      this.edit.cover = { bookId: book.id, id: n.id };
    } else if (!n) {
      toast('Zum Abdecken ein Rechteck aufziehen');
    }
    this.syncStyle();
    await this.render();
  }

  // Bearbeitung einer Fläche abschließen (Eckenverschiebungen speichern, mit Rückgängig)
  commitCover() {
    const ac = this.edit && this.edit.cover;
    if (!ac) return;
    this.edit.cover = null;
    const book = this.books.get(ac.bookId);
    if (book) this.save(book);
  }

  // Ecke der aktiven Fläche unter dem Finger?
  coverVertexAt(cx, cy) {
    const note = this.activeCover();
    if (!note || !this.layout) return null;
    const r = this.canvas.getBoundingClientRect(), dpr = this.dpr, W = this.canvas.width;
    const X = (cx - r.left) * dpr, Y = (cy - r.top) * dpr;
    let best = null, bd = 30 * dpr;
    for (const it of this.layout.items) {
      if (it.band.page !== note.page) continue;
      const dw = W * it.scale, dx = (W - dw) / 2, m = this.mapper(it, dx, dw);
      note.poly.forEach(([x, y], k) => {
        if (y < it.band.y0 - 0.002 || y > it.band.y1 + 0.002) return;
        const d = Math.hypot(m.x(x) - X, m.y(y) - Y);
        if (d < bd) { bd = d; best = { note, k }; }
      });
    }
    return best;
  }

  drawCoverHandles() {
    const note = this.activeCover();
    if (!note) return;
    const ctx = this.ctx, dpr = this.dpr, W = this.canvas.width;
    for (const it of this.layout.items) {
      if (it.band.page !== note.page) continue;
      const dw = W * it.scale, dx = (W - dw) / 2, m = this.mapper(it, dx, dw);
      ctx.save();
      ctx.beginPath(); ctx.rect(0, it.top, W, it.h); ctx.clip();
      ctx.strokeStyle = '#d32f2f'; ctx.lineWidth = 2 * dpr; ctx.setLineDash([8 * dpr, 5 * dpr]);
      ctx.beginPath();
      note.poly.forEach(([x, y], i) => (i ? ctx.lineTo(m.x(x), m.y(y)) : ctx.moveTo(m.x(x), m.y(y))));
      ctx.closePath(); ctx.stroke(); ctx.setLineDash([]);
      for (const [x, y] of note.poly) {
        ctx.fillStyle = '#fff'; ctx.strokeStyle = '#d32f2f'; ctx.lineWidth = 3 * dpr;
        ctx.beginPath(); ctx.arc(m.x(x), m.y(y), 9 * dpr, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      }
      ctx.restore();
    }
  }

  async eraseAt(p, book) {
    const dpr = this.dpr, it = p.item;
    const pxPerY = it.h / (it.band.y1 - it.band.y0);
    const tolY = (26 * dpr) / pxPerY;
    // Notizen
    const ni = this.noteAt(book, p);
    if (ni >= 0) {
      const n = book.notes[ni];
      book.notes.splice(ni, 1);
      await this.save(book);
      if (n.type === 'nav') await this.rebuildHere(); else await this.render();
      toast({ pen: 'Stiftstrich', hl: 'Markierung', rub: 'Radierung', rect: 'Abdeckung', text: 'Text', stamp: 'Zeichen', img: 'Eingefügter Bereich', nav: 'Sprungzeichen', cover: 'Abdeckung' }[n.type] + ' gelöscht');
      return;
    }
    // Marken
    let idx = book.marks.findIndex((mk) => mk.page === p.page &&
      mk.pts.some(([x, y]) => Math.abs(x - p.x) < 0.05 && Math.abs(y - p.y) < tolY));
    if (idx >= 0) { book.marks.splice(idx, 1); await this.save(book); await this.render(); toast('Marke gelöscht'); return; }
    // Liedanfänge
    idx = book.register.findIndex((e) => e.page === p.page && Math.abs(e.y - p.y) < tolY * 1.5);
    if (idx >= 0) {
      const e = book.register[idx];
      if (await askDel(`Liedanfang Nr. ${e.num} löschen?`)) { book.register.splice(idx, 1); await this.save(book); await this.render(); }
      return;
    }
    // Klammern (Tipp in den linken Randbereich oder auf das Etikett)
    if (p.x < 0.12) {
      const pos = { page: p.page, y: p.y };
      const hits = book.brackets.filter((b) => posCmp(b.start, pos) <= 0 && posCmp(b.end, pos) >= 0);
      if (hits.length) {
        const b = hits[hits.length - 1];
        if (await askDel(`Abschnitt ${b.nums.join(',')} löschen?`)) {
          book.brackets = book.brackets.filter((x) => x !== b);
          await this.save(book);
          const it0 = this.layout.items[0];
          await this.rebuild({ range: this.stream.segments[it0.cursor.seg].rangeIdx, pos: { page: it0.band.page, y: it0.band.y0 } });
        }
        return;
      }
    }
    toast('Hier ist nichts zum Löschen');
  }

  async addCurrentToSetlist() {
    const range = this.currentRange();
    if (range) this.onAddToSetlist && this.onAddToSetlist(range);
  }

  // Stück (oder Abschnitt) an der aktuellen Stelle
  currentRange() {
    const it = this.layout && this.layout.items[0];
    if (!it) return null;
    const book = this.books.get(it.band.bookId);
    const pos = { page: it.band.page, y: it.band.staffBottom };
    const piece = pieceAt(book, pos);
    let range;
    if (piece) {
      range = { bookId: book.id, from: { page: piece.page, y: piece.y }, to: pieceEnd(book, piece), label: `${book.name} Nr. ${piece.num}`, num: piece.num };
    } else if (!book.register.length && !(book.toc || []).length && book.pages <= 12) {
      // kurzes PDF ohne Register und Inhaltsverzeichnis: ein einzelnes Stück
      range = { bookId: book.id, from: { page: 1, y: 0 }, to: { page: book.pages + 1, y: 0 }, label: book.name };
    } else {
      const t = tocAt(book, pos);
      const from = t ? { page: t.page, y: t.y || 0 } : { page: it.band.page, y: 0 };
      range = { bookId: book.id, from, to: rangeEndAfter(book, from),
        label: t ? `${t.t} (${book.name})` : `${book.name} S. ${printedPage(book, it.band.page)}` };
    }
    return range;
  }
}

async function askDel(text) {
  return !!(await dialog({
    title: 'Löschen?', body: el('p', {}, text),
    buttons: [{ label: 'Abbrechen', value: false }, { label: 'Löschen', value: true, danger: true }],
  }));
}

const round4 = (v) => Math.round(v * 10000) / 10000;

// Notensysteme (je ≥4 Linien) eines Bands: [{top, bottom, n, sp}]
function stavesOf(band) {
  const ls = (band.lines || []).map(([a, b]) => (a + b) / 2).sort((a, b) => a - b);
  if (ls.length < 4) return [];
  const space = band.space || 0.008;
  const groups = [];
  let cur = [ls[0]];
  for (let i = 1; i < ls.length; i++) {
    if (ls[i] - ls[i - 1] < space * 1.6) cur.push(ls[i]); else { groups.push(cur); cur = [ls[i]]; }
  }
  groups.push(cur);
  return groups.filter((g) => g.length >= 4).map((g) => ({ top: g[0], bottom: g[g.length - 1], n: g.length, sp: (g[g.length - 1] - g[0]) / (g.length - 1) }));
}

// Nächstes Notensystem zu einer Höhe y innerhalb eines Bands
function nearestStaff(band, y) {
  let best = null, bestD = Infinity;
  for (const st of stavesOf(band)) {
    const d = y < st.top ? st.top - y : y > st.bottom ? y - st.bottom : 0;
    if (d < bestD) { bestD = d; best = st; }
  }
  if (!best || bestD > best.sp * 6) return null;
  return best;
}

// Liegt das Band (seine Notenmitte) vor der Position?
function bandBefore(b, pos) {
  return b.page < pos.page || (b.page === pos.page && (b.staffTop + b.staffBottom) / 2 < pos.y);
}

// Marker-Strich begradigen: waagerecht oder senkrecht, je nach Hauptrichtung.
// pts in Seitenanteilen; dw/pxPerY rechnen in Bildschirm-Pixel um (für den Richtungsvergleich).
function straighten(pts, dw, pxPerY) {
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const med = (a) => [...a].sort((p, q) => p - q)[Math.floor(a.length / 2)];
  if ((x1 - x0) * dw >= (y1 - y0) * pxPerY) { const y = med(ys); return [[x0, y], [x1, y]]; }
  const x = med(xs); return [[x, y0], [x, y1]];
}

// Bearbeitbarer Stand eines Buchs (für Rückgängig/Wiederholen)
function snapOf(book) {
  return JSON.stringify({ marks: book.marks, brackets: book.brackets, register: book.register, notes: book.notes || [] });
}

function tracePath(ctx, pts, fx, fy) {
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(fx(x), fy(y)) : ctx.moveTo(fx(x), fy(y))));
  if (pts.length === 1) ctx.lineTo(fx(pts[0][0]) + 0.1, fy(pts[0][1]));
}

function hexA(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
}

// Punktliste ausdünnen (für kleine Speichergröße)
function simplify(pts, minDist = 0.006) {
  if (pts.length < 3) return pts;
  const out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = out[out.length - 1], b = pts[i];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) > minDist) out.push(b);
  }
  out.push(pts[pts.length - 1]);
  return out;
}
