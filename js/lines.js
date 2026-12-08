// Erkennung der Notenzeilen (Systeme) auf einer gescannten Seite.
//
// Ablauf:
//  1. Seite in Schwarz/Weiß umwandeln.
//  2. Zeilen der Seite finden, die fast über die ganze Breite schwarz sind → Notenlinien.
//  3. Notenlinien mit gleichem Abstand zu Systemen (5 Linien) zusammenfassen.
//  4. Notensysteme, die links durch einen senkrechten Strich verbunden sind,
//     bilden zusammen eine Zeile (z. B. Sopran/Bass-System im Choralbuch).
//  5. Zwischen zwei Zeilen wird an der hellsten Stelle geschnitten.
//
// Ergebnis: Liste von Bändern [{y0, y1, staffTop, staffBottom, lines, space}] als Anteil der Seitenhöhe (0…1).
// lines: [[oben, unten], …] der einzelnen Notenlinien (für den Radierer), space: Linienabstand.
// Band 0 beginnt immer oben (inkl. Titel), das letzte endet unten.

import { db } from './db.js';
import { renderPage } from './pdf.js';

export const DETECT_WIDTH = 1400;
const VERSION = 8; // erhöhen, wenn sich der Algorithmus ändert (Cache wird dann neu berechnet)

export function detectBands(canvas) {
  const W = canvas.width, H = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const img = ctx.getImageData(0, 0, W, H).data;
  const dark = new Uint8Array(W * H);
  const rowInk = new Int32Array(H);
  for (let y = 0; y < H; y++) {
    let c = 0;
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const lum = img[i] * 0.3 + img[i + 1] * 0.59 + img[i + 2] * 0.11;
      if (lum < 185) { dark[y * W + x] = 1; c++; }
    }
    rowInk[y] = c;
  }
  const whole = [{ y0: 0, y1: 1, staffTop: 0, staffBottom: 1 }];

  // 2. Notenlinien: lange schwarze Läufe in einer Zeile
  const runThr = W * 0.3;
  const isLine = new Uint8Array(H);
  for (let y = 0; y < H; y++) {
    if (rowInk[y] < runThr) continue;
    let best = 0, run = 0, gap = 0;
    for (let x = 0; x < W; x++) {
      if (dark[y * W + x]) { run += gap + 1; gap = 0; if (run > best) best = run; }
      else if (run > 0 && gap < 3) { gap++; }
      else { run = 0; gap = 0; }
    }
    if (best >= runThr) isLine[y] = 1;
  }
  // Aufeinanderfolgende Linien-Pixelzeilen zu einer Linie zusammenfassen
  const lines = [];
  for (let y = 0; y < H; y++) {
    if (!isLine[y]) continue;
    let y2 = y;
    while (y2 + 1 < H && isLine[y2 + 1]) y2++;
    lines.push({ y: (y + y2) / 2, top: y, bottom: y2 });
    y = y2;
  }
  if (lines.length < 4) return whole;

  // 3. Linienabstand bestimmen und Systeme bilden
  const gaps = [];
  for (let i = 1; i < lines.length; i++) gaps.push(lines[i].y - lines[i - 1].y);
  const sorted = [...gaps].sort((a, b) => a - b);
  const s = sorted[Math.floor(sorted.length * 0.3)] || sorted[0];
  const staves = [];
  let cur = [lines[0]];
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].y - lines[i - 1].y <= s * 1.6) cur.push(lines[i]);
    else { staves.push(cur); cur = [lines[i]]; }
  }
  staves.push(cur);
  const goodStaves = staves.filter((st) => st.length >= 4).map((st) => ({
    top: st[0].top, bottom: st[st.length - 1].bottom, lines: st,
  }));
  if (goodStaves.length === 0) return whole;

  // linker Anfang jedes Systems (erste Spalte, in der die mittlere Linie beginnt)
  for (const st of goodStaves) {
    const ly = Math.round(st.lines[Math.floor(st.lines.length / 2)].y);
    let x0 = 0;
    for (let x = 0; x < W; x++) {
      let cnt = 0;
      for (let k = 0; k < 20 && x + k < W; k++) cnt += dark[ly * W + x + k];
      if (cnt >= 18) { x0 = x; break; }
    }
    st.x0 = x0;
  }

  // 4. Systeme, die durch einen senkrechten Strich verbunden sind, gehören zu einer Zeile
  const connected = (a, b) => {
    const xs = Math.max(0, Math.min(a.x0, b.x0) - 12), xe = Math.min(W - 2, Math.max(a.x0, b.x0) + 14);
    const y0 = a.bottom + 1, y1 = b.top - 1;
    if (y1 <= y0) return true;
    for (let x = xs; x <= xe; x++) {
      let cnt = 0;
      for (let y = y0; y <= y1; y++) {
        // kleine Toleranz: ein Nachbarpixel zählt auch
        if (dark[y * W + x] || dark[y * W + x + 1]) cnt++;
      }
      if (cnt >= (y1 - y0 + 1) * 0.85) return true;
    }
    return false;
  };
  const conn = [];
  for (let i = 1; i < goodStaves.length; i++) conn.push(connected(goodStaves[i - 1], goodStaves[i]));
  const systems = [];
  let sys = [goodStaves[0]];
  for (let i = 1; i < goodStaves.length; i++) {
    if (conn[i - 1]) sys.push(goodStaves[i]);
    else { systems.push(sys); sys = [goodStaves[i]]; }
  }
  systems.push(sys);

  // 5. Schnitte an der hellsten Stelle zwischen zwei Zeilen
  const bands = [];
  let prevCut = 0;
  for (let i = 0; i < systems.length; i++) {
    const top = systems[i][0].top;
    const bottom = systems[i][systems[i].length - 1].bottom;
    let cut = H;
    if (i + 1 < systems.length) {
      const nextTop = systems[i + 1][0].top;
      const a = Math.round(bottom + s), b = Math.round(nextTop - s);
      if (b > a) {
        let min = Infinity;
        for (let y = a; y <= b; y++) min = Math.min(min, rowInk[y]);
        // Läufe mit (fast) minimaler Tinte suchen. Liedtext gehört zur Zeile darüber,
        // daher den untersten ausreichend langen Lauf nehmen (sonst den längsten).
        const lim = min + Math.max(2, W * 0.002);
        const runs = [];
        let runStart = -1;
        for (let y = a; y <= b + 1; y++) {
          if (y <= b && rowInk[y] <= lim) { if (runStart < 0) runStart = y; }
          else if (runStart >= 0) { runs.push([runStart, y - 1]); runStart = -1; }
        }
        const longEnough = runs.filter(([r0, r1]) => r1 - r0 + 1 >= s * 0.8);
        let pick;
        if (longEnough.length) pick = longEnough[longEnough.length - 1];
        else pick = runs.reduce((p, r) => (!p || r[1] - r[0] > p[1] - p[0] ? r : p), null);
        cut = pick ? (pick[0] + pick[1]) / 2 : (a + b) / 2;
      } else {
        cut = (bottom + nextTop) / 2;
      }
    }
    const lineRows = systems[i].flatMap((st) => st.lines.map((l) => [(l.top - 0.5) / H, (l.bottom + 1.5) / H]));
    bands.push({ y0: prevCut / H, y1: cut / H, staffTop: top / H, staffBottom: bottom / H, lines: lineRows, space: s / H });
    prevCut = cut;
  }
  // Weißen Rand oben und unten abschneiden (erste/letzte Zeile mit Tinte + kleiner Abstand)
  const inkThr = Math.max(3, W * 0.004);
  let firstInk = 0, lastInk = H - 1;
  while (firstInk < H && rowInk[firstInk] < inkThr) firstInk++;
  while (lastInk > 0 && rowInk[lastInk] < inkThr) lastInk--;
  const pad = H * 0.012;
  bands[0].y0 = Math.max(0, Math.min(bands[0].staffTop * H, firstInk) - pad) / H;
  bands[bands.length - 1].y1 = Math.min(H, Math.max(bands[bands.length - 1].staffBottom * H, lastInk) + pad) / H;
  return bands;
}

// Schräglage einer Seite (Winkel im Bogenmaß; positiv = Zeilen fallen nach rechts ab)
export function skewOf(canvas) {
  const sc = Math.min(1, 1000 / canvas.width);
  const w = Math.round(canvas.width * sc), h = Math.round(canvas.height * sc);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(canvas, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  const xs = [], ys = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    if (d[i] + d[i + 1] + d[i + 2] < 300) { xs.push(x - w / 2); ys.push(y); }
  }
  if (xs.length < 500) return 0;
  const hist = new Float64Array(h + 200);
  let best = 0, bestScore = -1;
  for (let a = -0.03; a <= 0.0301; a += 0.0005) {
    hist.fill(0);
    for (let i = 0; i < xs.length; i++) {
      const r = Math.round(ys[i] - xs[i] * a) + 100;
      if (r >= 0 && r < hist.length) hist[r]++;
    }
    let score = 0;
    for (let r = 0; r < hist.length; r++) score += hist[r] * hist[r];
    if (score > bestScore) { bestScore = score; best = a; }
  }
  return Math.atan(best);
}

// Schief eingescannte Seite um die Mitte gerade drehen (sonst unverändert zurück)
export function deskew(canvas, phi = skewOf(canvas)) {
  if (Math.abs(phi) <= 0.0026) return canvas;
  const W = canvas.width, H = canvas.height;
  const img = document.createElement('canvas');
  img.width = W; img.height = H;
  const c = img.getContext('2d');
  c.fillStyle = '#fff'; c.fillRect(0, 0, W, H);
  c.translate(W / 2, H / 2); c.rotate(-phi); c.drawImage(canvas, -W / 2, -H / 2);
  return img;
}

// Bänder einer Seite holen (aus dem Cache oder neu berechnen)
const memo = new Map();
// Einfügungen, die gerade verschoben werden: ihre umgebauten Zeilen vorübergehend nicht verwenden
export const fixHidden = new Set();
export function getBands(bookId, pageNo) {
  const key = bookId + '|' + pageNo;
  if (memo.has(key)) return memo.get(key);
  const p = (async () => {
    const dbKey = `${bookId}|${pageNo}`;
    // Seite durch „Zwischen die Zeilen einfügen“ umgebaut: eigene Zeilen, solange die Einfügung besteht
    const fix = await db.get('bands', dbKey + '|fix');
    if (fix && !fixHidden.has(fix.noteId)) {
      const book = await db.get('books', bookId);
      if (book && (book.notes || []).some((n) => n.id === fix.noteId)) return fix.bands;
    }
    const cached = await db.get('bands', dbKey);
    if (cached && cached.v === VERSION) return cached.bands;
    const canvas = await renderPage(bookId, pageNo, DETECT_WIDTH);
    let bands;
    try { bands = detectBands(deskew(canvas)); } catch (e) { console.warn(e); bands = [{ y0: 0, y1: 1, staffTop: 0, staffBottom: 1 }]; }
    await db.put('bands', dbKey, { v: VERSION, bands });
    return bands;
  })();
  memo.set(key, p);
  p.catch(() => memo.delete(key));
  return p;
}

// Zeilen einer umgebauten Seite merken (gehören zur Einfügung noteId; fällt sie weg, gelten wieder die alten)
export async function setBandFix(bookId, pageNo, noteId, bands) {
  await db.put('bands', `${bookId}|${pageNo}|fix`, { noteId, bands });
  memo.delete(bookId + '|' + pageNo);
}

export function forgetBands(bookId) {
  for (const k of [...memo.keys()]) if (k.startsWith(bookId + '|')) memo.delete(k);
}
