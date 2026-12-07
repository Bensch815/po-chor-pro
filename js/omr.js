// Einfache Notenerkennung (OMR) für eine Notenzeile – direkt im Gerät, ohne Internet.
//
// Erkannt werden: Notenköpfe (gefüllt/hohl), Tonhöhe aus der Lage im System, Violin-/Bassschlüssel,
// Vorzeichen am Zeilenanfang, Versetzungszeichen im Takt (gelten bis zum Taktstrich),
// grobe Notenwerte (Halbe/Viertel/Achtel über Hals, Balken, Punkt).
// Das ist bewusst einfach gehalten: für Choräle und ruhige Sätze brauchbar, bei dichten Sätzen mit Fehlern.
//
// Ergebnis je Zeile: { staves:[{top, bottom, s, clef, key}], notes:[{x, y, staff, midi, dur, hollow}] , bars:[x…] }
// x, y als Anteil der Seite; dur in Vierteln.
import { renderPage, pageAspect } from './pdf.js';
import { getBands } from './lines.js';
import { skewOf } from './lines.js';

const STEP = [0, 2, 4, 5, 7, 9, 11];                 // C D E F G A H
const SHARP_ORDER = [3, 0, 4, 1, 5, 2, 6];           // F C G D A E H
const FLAT_ORDER = [6, 2, 5, 1, 4, 0, 3];            // B E A D G C F
// Lage der Vorzeichen (Schritte über der untersten Linie) im Violinschlüssel
const SHARP_POS = [8, 5, 9, 6, 3, 7, 4];
const FLAT_POS = [4, 7, 3, 6, 2, 5, 1];
const BASE = { treble: 4 * 7 + 2, bass: 2 * 7 + 4 };  // unterste Linie: e' bzw. G

const cache = new Map();

export function midiName(m) {
  const n = ['c', 'cis', 'd', 'es', 'e', 'f', 'fis', 'g', 'as', 'a', 'b', 'h'][m % 12];
  return n + (Math.floor(m / 12) - 1);
}

// Seite in passender Auflösung (Linienabstand ≈ 20 px)
async function pageImage(bookId, page, bands) {
  const sp = bands.find((b) => b.space) ? bands.find((b) => b.space).space : 0.008;
  const aspect = await pageAspect(bookId, page).catch(() => 1.414);
  const W = Math.round(Math.min(3400, Math.max(1400, 20 / (sp * aspect))));
  return renderPage(bookId, page, W);
}

// Erkennung + gespeicherte Korrekturen (fix = book.omrFix[page]: je Zeile die korrigierte Notenliste).
// Liefert immer frische Kopien, die der Aufrufer verändern darf.
export async function recognizePage(bookId, page, fix = null) {
  const raw = await recognizeRaw(bookId, page);
  const out = raw.map((b, i) => {
    const own = fix && fix[i];
    const band = { ...b, staves: b.staves.map((st) => ({ ...st })), notes: (own || b.notes).map((n) => ({ ...n })), edited: !!own };
    if (own) applyPitch(band);
    return band;
  });
  out.skew = raw.skew;
  out.src = raw.src;
  out.edited = out.some((b) => b.edited);
  return out;
}

// Für das Speichern der Korrekturen: nur die nötigen Felder
export function fixOf(res) {
  return res.map((b) => b.notes.map(({ x, y, staff, step, mAlter, acc, dur, base, dot, tri, triAt, rest, hollow, band, added, voice, t, tie, mx }) =>
    ({ x, y, staff, step, mAlter, acc, dur, base, dot, tri, triAt, rest, hollow, band, added, voice, t, tie, mx })));
}

// Lage im System (Anteil der Seite) ↔ Notenschritt (0 = unterste Linie)
export function stepAtY(st, y) { return Math.round((st.bottom - y) / ((st.bottom - st.top) / 8)); }
export function yOfStep(st, step) { return st.bottom - step * (st.bottom - st.top) / 8; }

async function recognizeRaw(bookId, page) {
  const key = bookId + '|' + page;
  if (cache.has(key)) return cache.get(key);
  const p = (async () => {
    const bands = await getBands(bookId, page);
    const src = await pageImage(bookId, page, bands);
    const W = src.width, H = src.height;
    // schief eingescannte Seiten gerade drehen (um die Seitenmitte; die Zeilenlagen dort bleiben gleich)
    const phi = skewOf(src);
    let img = src;
    if (Math.abs(phi) > 0.0026) {
      img = document.createElement('canvas');
      img.width = W; img.height = H;
      const c = img.getContext('2d');
      c.fillStyle = '#fff'; c.fillRect(0, 0, W, H);
      c.translate(W / 2, H / 2); c.rotate(-phi); c.drawImage(src, -W / 2, -H / 2);
    }
    const data = img.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, W, H).data;
    const out = [];
    for (let bi = 0; bi < bands.length; bi++) {
      try { out.push(recognizeBand(data, W, H, bands[bi], bi)); } catch (e) { console.warn('OMR', e); out.push({ staves: [], notes: [], bars: [] }); }
    }
    harmonize(out);
    // Lagen zurück auf die Originalseite rechnen
    if (img !== src) {
      const cs = Math.cos(phi), sn = Math.sin(phi);
      for (const b of out) for (const n of b.notes) {
        const dx = (n.x - 0.5) * W, dy = (n.y - 0.5) * H;
        n.x = (dx * cs - dy * sn) / W + 0.5;
        n.y = (dx * sn + dy * cs) / H + 0.5;
      }
    }
    out.skew = phi;
    return out;
  })();
  cache.set(key, p);
  p.catch(() => cache.delete(key));
  return p;
}

// Schräglage der Notenlinien messen: Winkel, bei dem sich die dunklen Punkte am schärfsten auf Zeilen sammeln

// Notenlinien einer Zeile zu Systemen (je 5 Linien) gruppieren
function stavesOf(band, H) {
  const ys = (band.lines || []).map(([a, b]) => ((a + b) / 2) * H).sort((a, b) => a - b);
  const th = (band.lines || []).map(([a, b]) => (b - a) * H);
  const groups = [];
  let cur = [];
  for (let i = 0; i < ys.length; i++) {
    if (cur.length && (cur.length === 5 || ys[i] - cur[cur.length - 1] > 2.2 * ((cur.length > 1 ? (cur[cur.length - 1] - cur[0]) / (cur.length - 1) : band.space * H)))) {
      groups.push(cur); cur = [];
    }
    cur.push(ys[i]);
  }
  if (cur.length) groups.push(cur);
  const thick = th.length ? Math.max(1, Math.round(th.reduce((a, b) => a + b, 0) / th.length - 2)) : 2;
  return groups.filter((g) => g.length >= 4).map((g) => {
    const s = (g[g.length - 1] - g[0]) / (g.length - 1);
    return { lines: g, top: g[0], bottom: g[0] + 4 * s, s, thick };
  });
}

function recognizeBand(data, W, H, band, bi) {
  const staves = stavesOf(band, H);
  if (!staves.length) return { staves: [], notes: [], bars: [] };
  const s = staves.reduce((a, st) => a + st.s, 0) / staves.length;
  const y0 = Math.max(0, Math.floor(staves[0].top - 5 * s));
  const y1 = Math.min(H, Math.ceil(staves[staves.length - 1].bottom + 5 * s));
  const h = y1 - y0;
  // Schwarz/Weiß
  const bin = new Uint8Array(W * h), soft = new Uint8Array(W * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < W; x++) {
      const i = ((y + y0) * W + x) * 4;
      const v = data[i] * 0.3 + data[i + 1] * 0.59 + data[i + 2] * 0.11;
      bin[y * W + x] = v < 150 ? 1 : 0;
      soft[y * W + x] = v < 215 ? 1 : 0;     // auch blasse Ränder (für hohle Notenköpfe)
    }
  }
  const at = (x, y) => (x >= 0 && y >= 0 && x < W && y < h ? bin[y * W + x] : 0);

  // Linker und rechter Rand des Systems: längste Läufe entlang der Notenlinien (Median über die 5 Linien)
  const sat = (x, y) => (x >= 0 && y >= 0 && x < W && y < h ? soft[y * W + x] : 0);
  for (const st of staves) {
    const lefts = [], rights = [];
    for (const lyAbs of st.lines) {
      const ly = Math.round(lyAbs - y0);
      let run = 0, first = -1, last = -1, gap = 0;
      for (let x = 0; x < W; x++) {
        const dark = sat(x, ly) || sat(x, ly - 1) || sat(x, ly + 1) || sat(x, ly - 2) || sat(x, ly + 2);
        if (dark) { run++; gap = 0; } else if (++gap > 2) run = 0;
        if (run > 3 * s) { if (first < 0) first = x - run; last = x; }
      }
      if (first >= 0) { lefts.push(first); rights.push(last); }
    }
    const med = (a) => a.sort((p, q) => p - q)[Math.floor(a.length / 2)];
    st.left = lefts.length ? Math.max(0, med(lefts)) : 0;
    st.right = rights.length ? Math.min(W - 1, Math.max(...rights)) : W - 1;
  }

  // Linienstärke im Bild messen (Median der senkrechten Läufe auf den Linien)
  for (const st of staves) {
    const runs = [];
    for (const ly of st.lines) {
      const c = Math.round(ly - y0);
      for (let k = 1; k < 40; k++) {
        const x = Math.round(st.left + (st.right - st.left) * k / 40);
        let yy = c - 3; while (yy < c + 3 && !at(x, yy)) yy++;
        if (!at(x, yy)) continue;
        let a = yy, b = yy;
        while (at(x, a - 1) && c - a < 6) a--;
        while (at(x, b + 1) && b - c < 6) b++;
        runs.push(b - a + 1);
      }
    }
    runs.sort((a, b) => a - b);
    if (runs.length) st.thick = Math.max(1, runs[Math.floor(runs.length / 2)]);
  }

  // Notenlinien entfernen (nur dort, wo nichts darüber/darunter weitergeht)
  const clean = bin.slice();
  for (const st of staves) {
    for (const ly of st.lines) {
      const c = Math.round(ly - y0), half = st.thick + 2;
      for (let x = st.left; x <= st.right; x++) {
        let a = c - half, b = c + half;
        while (a < c && !at(x, a)) a++;
        while (b > c && !at(x, b)) b--;
        if (a > b) continue;
        if (!at(x, a - 1) && !at(x, b + 1) && b - a + 1 <= st.thick + 2) {
          for (let y = a; y <= b; y++) clean[y * W + x] = 0;
          for (let y = a - 2; y <= b + 2; y++) if (y >= 0 && y < h && !clean[y * W + x]) soft[y * W + x] = 0;
        }
      }
      // kurze entfernte Stücke zwischen zwei Zeichenteilen wieder einsetzen (z. B. Bauch eines ♭ an der Linie)
      const kept = (x) => { for (let y = c - half; y <= c + half; y++) if (y >= 0 && y < h && clean[y * W + x] && at(x, y)) return true; return false; };
      const gone = (x) => { for (let y = c - half; y <= c + half; y++) if (y >= 0 && y < h && at(x, y) && !clean[y * W + x]) return true; return false; };
      for (let x = st.left + 1; x < st.right; x++) {
        if (!gone(x) || !kept(x - 1)) continue;
        let e = x;
        while (e < st.right && gone(e) && !kept(e)) e++;
        // nur wenn auf einer Seite ein dünner Strich steht (Hals eines ♭, Strich eines ♮/♯), nicht zwischen zwei Köpfen
        let lw = 0; while (lw < s && kept(x - 1 - lw)) lw++;
        let rw = 0; while (rw < s && kept(e + rw)) rw++;
        if (e - x <= 0.45 * s && kept(e) && (lw <= 0.35 * s || rw <= 0.35 * s)) {
          for (let xx = x; xx < e; xx++) for (let y = c - half; y <= c + half; y++) if (y >= 0 && y < h && at(xx, y)) clean[y * W + xx] = 1;
        }
        x = e;
      }
    }
  }
  const cat = (x, y) => (x >= 0 && y >= 0 && x < W && y < h ? clean[y * W + x] : 0);

  // Abstand zum nächsten weißen Punkt (Schachbrett-Näherung) → dicke Stellen = Notenköpfe
  const dt = new Float32Array(W * h);
  const INF = 1e9;
  for (let i = 0; i < dt.length; i++) dt[i] = clean[i] ? INF : 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x; if (!dt[i]) continue;
    let v = dt[i];
    if (x > 0) v = Math.min(v, dt[i - 1] + 1);
    if (y > 0) v = Math.min(v, dt[i - W] + 1);
    if (x > 0 && y > 0) v = Math.min(v, dt[i - W - 1] + 1.414);
    if (x < W - 1 && y > 0) v = Math.min(v, dt[i - W + 1] + 1.414);
    dt[i] = v;
  }
  for (let y = h - 1; y >= 0; y--) for (let x = W - 1; x >= 0; x--) {
    const i = y * W + x; if (!dt[i]) continue;
    let v = dt[i];
    if (x < W - 1) v = Math.min(v, dt[i + 1] + 1);
    if (y < h - 1) v = Math.min(v, dt[i + W] + 1);
    if (x < W - 1 && y < h - 1) v = Math.min(v, dt[i + W + 1] + 1.414);
    if (x > 0 && y < h - 1) v = Math.min(v, dt[i + W - 1] + 1.414);
    dt[i] = v;
  }

  // Zusammenhängende Flächen einer Maske
  const components = (test) => {
    const lab = new Int32Array(W * h).fill(-1), list = [];
    const stack = [];
    for (let p = 0; p < W * h; p++) {
      if (lab[p] !== -1 || !test(p)) continue;
      const c = { x0: W, y0: h, x1: 0, y1: 0, n: 0, sx: 0, sy: 0, border: false };
      stack.push(p); lab[p] = list.length;
      while (stack.length) {
        const q = stack.pop();
        const x = q % W, y = (q / W) | 0;
        c.n++; c.sx += x; c.sy += y;
        if (x < c.x0) c.x0 = x; if (x > c.x1) c.x1 = x; if (y < c.y0) c.y0 = y; if (y > c.y1) c.y1 = y;
        if (x === 0 || y === 0 || x === W - 1 || y === h - 1) c.border = true;
        if (x > 0 && lab[q - 1] === -1 && test(q - 1)) { lab[q - 1] = list.length; stack.push(q - 1); }
        if (x < W - 1 && lab[q + 1] === -1 && test(q + 1)) { lab[q + 1] = list.length; stack.push(q + 1); }
        if (y > 0 && lab[q - W] === -1 && test(q - W)) { lab[q - W] = list.length; stack.push(q - W); }
        if (y < h - 1 && lab[q + W] === -1 && test(q + W)) { lab[q + W] = list.length; stack.push(q + W); }
      }
      c.cx = c.sx / c.n; c.cy = c.sy / c.n; c.w = c.x1 - c.x0 + 1; c.h = c.y1 - c.y0 + 1;
      list.push(c);
    }
    return { list, lab };
  };

  // System, zu dem eine Höhe gehört (mit Hilfslinien-Bereich)
  const staffAt = (y) => {
    let best = -1, bd = Infinity;
    staves.forEach((st, k) => {
      const top = st.top - y0, bot = st.bottom - y0;
      const d = y < top ? top - y : y > bot ? y - bot : 0;
      if (d < bd) { bd = d; best = k; }
    });
    return bd <= 3.6 * s ? best : -1;
  };

  // Notenschlüssel: ragt die Tinte am Zeilenanfang weit über/unter das System → Violinschlüssel
  for (const st of staves) {
    const xa = st.left + Math.round(0.3 * s), xb = st.left + Math.round(3.4 * s);
    const ya = Math.max(0, Math.round(st.top - y0 - 3 * s)), yb = Math.min(h, Math.round(st.bottom - y0 + 3 * s));
    let minY = Infinity, maxY = -Infinity;
    for (let x = xa; x < xb; x++) {
      // senkrechte Verbindungsstriche (Systemklammer, Taktstrich) überspringen
      let ink = 0;
      for (let y = Math.round(st.top - y0); y <= Math.round(st.bottom - y0); y++) ink += cat(x, y);
      if (ink >= (st.bottom - st.top) * 0.95) continue;
      for (let y = ya; y < yb; y++) {
        if (cat(x, y)) { if (y < minY) minY = y; if (y > maxY) maxY = y; }
      }
    }
    const above = (st.top - y0) - minY, below = maxY - (st.bottom - y0);
    st.clef = above > 1.0 * s && below > 0.6 * s ? 'treble' : 'bass';
  }

  // Notenköpfe, gefüllt: Kerne mit großem Abstand zum Rand
  const coreThr = 0.3 * s;
  const coreSet = components((p) => dt[p] >= coreThr);
  const cores = [];
  coreSet.list.forEach((c, id) => {
    if (c.w < 0.15 * s) return;
    if (c.w <= 1.3 * s && c.h <= 1.0 * s) { cores.push(c); return; }
    if (c.w > 3 * s || c.h > 3.4 * s) return;
    // zusammengewachsene Köpfe (Sekunde im Akkord): an den dicksten Stellen trennen
    const px = [];
    for (let y = c.y0; y <= c.y1; y++) for (let x = c.x0; x <= c.x1; x++) if (coreSet.lab[y * W + x] === id) px.push([dt[y * W + x], x, y]);
    px.sort((a, b) => b[0] - a[0]);
    const peaks = [];
    for (const [v, x, y] of px) {
      if (v < 0.36 * s) break;
      if (peaks.every((p) => Math.hypot(p.cx - x, p.cy - y) > 0.8 * s)) peaks.push({ cx: x, cy: y, w: s, h: 0.8 * s, n: 1 });
    }
    if (peaks.length >= 2 && peaks.length <= 4) cores.push(...peaks);
  });
  // hohle Notenköpfe: eingeschlossene weiße Flächen passender Größe
  const softOrig = new Uint8Array(W * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < W; x++) {
    const i = ((y + y0) * W + x) * 4;
    softOrig[y * W + x] = data[i] * 0.3 + data[i + 1] * 0.59 + data[i + 2] * 0.11 < 215 ? 1 : 0;
  }
  const holeOk = (c) => !c.border && c.n >= 0.06 * s * s && c.n <= 0.75 * s * s && c.w >= 0.34 * s && c.w <= 1.2 * s && c.h >= 0.18 * s && c.h <= 0.9 * s;
  // Löcher mit Notenlinien (Kopf im Zwischenraum) und ohne (Kopf auf der Linie)
  const holes = [...components((p) => !softOrig[p]).list.filter(holeOk), ...components((p) => !clean[p] && !soft[p]).list]
    .filter((c) => !c.border && c.n >= 0.06 * s * s && c.n <= 0.75 * s * s && c.w >= 0.34 * s && c.w <= 1.2 * s && c.h >= 0.18 * s && c.h <= 0.9 * s);

  // Bereich nach Schlüssel, Vorzeichen und Taktart: erst ab hier Noten
  // kleine Teile (Vorzeichen, Punkte, Pausen) aus dem bereinigten Bild
  const { list: parts, lab: partLab } = components((p) => clean[p] === 1);
  const heads = [];
  for (const c of cores) {
    const part = parts[partLab[Math.round(c.cy) * W + Math.round(c.cx)]];
    // ganze/halbe Pause: fast volles Rechteck, breiter als hoch
    if (part && part.n / (part.w * part.h) > 0.86 && part.w > 1.3 * part.h) continue;
    // einzelner kleiner Klecks ohne Hals (Wiederholungspunkte, Staccato, Punkt) → kein Notenkopf
    if (part && part.h < 1.25 * s && part.w < 1.6 * s) continue;
    // auf einem Balken (lange waagerechte Tinte durch die Mitte) → kein Notenkopf
    let run = 1, yy = Math.round(c.cy);
    for (let x = Math.round(c.cx) + 1; x < W && clean[yy * W + x]; x++) run++;
    for (let x = Math.round(c.cx) - 1; x >= 0 && clean[yy * W + x]; x--) run++;
    if (run > 2.6 * s) continue;
    heads.push({ x: c.cx, y: c.cy, hollow: false });
  }
  for (const c of holes) {
    // Ring drumherum prüfen (oben und unten Tinte)
    const k = staffAt(c.cy);
    if (k < 0 || c.cy < staves[k].top - y0 - 2.1 * s || c.cy > staves[k].bottom - y0 + 2.1 * s) continue;
    // Ring drumherum: oben, unten, links und rechts nah Tinte
    const ring = (dx, dy) => {
      for (let i = 1; i <= Math.ceil(0.45 * s); i++) {
        const x = Math.round(c.cx) + dx * i, y = Math.round(c.cy) + dy * i;
        if (x >= 0 && y >= 0 && x < W && y < h && softOrig[y * W + x]) return true;
      }
      return false;
    };
    // zwischen Taktstrichen (Wiederholungszeichen): links/rechts ein Strich durchs ganze System → kein Kopf
    const st = staves[k];
    const spans = (x) => {
      let ink = 0;
      const a = Math.round(st.top - y0), b = Math.round(st.bottom - y0);
      for (let y = a; y <= b; y++) ink += softOrig[y * W + x] ? 1 : 0;
      return ink >= (b - a + 1) * 0.9;
    };
    if (spans(Math.max(0, c.x0 - 1)) || spans(Math.min(W - 1, c.x1 + 1)) || spans(Math.max(0, c.x0 - 2)) || spans(Math.min(W - 1, c.x1 + 2))) continue;
    // Notenkopf-Loch liegt quer (breiter als hoch); Löcher in ♮ und ♯ stehen eher hoch
    if (c.w < 1.05 * c.h) continue;
    // die Form um das Loch muss so breit wie ein Notenkopf sein (♮ ist schmaler)
    let ringPart = null;
    for (let d = 1; d <= 4 && !ringPart; d++) for (const yy of [Math.round(c.cy), c.y0 + 1, c.y1 - 1]) {
      const id = partLab[yy * W + Math.max(0, c.x0 - d)];
      if (id >= 0) { ringPart = parts[id]; break; }
    }
    if (!ringPart || ringPart.w < 1.1 * s) continue;
    // ♭: kleine Form mit Loch unten (kürzer als Notenkopf + Hals)
    if (ringPart.h < 3.1 * s && ringPart.w < 1.35 * s) continue;
    // ♮/♯: links UND rechts vom Loch ein langer senkrechter Strich
    const longV = (x) => {
      let best = 0, run = 0;
      for (let y = Math.max(0, Math.round(c.cy - 2 * s)); y < Math.min(h, Math.round(c.cy + 2 * s)); y++) {
        if (sat(x, y) || cat(x, y)) { run++; if (run > best) best = run; } else run = 0;
      }
      return best >= 1.8 * s;
    };
    const sideV = (x0, dir) => { for (let d = 1; d <= 3; d++) if (longV(x0 + dir * d)) return true; return false; };
    if (sideV(c.x0, -1) && sideV(c.x1, 1)) continue;
    if (ring(0, -1) && ring(0, 1) && ring(-1, 0) && ring(1, 0)) { heads.push({ x: c.cx, y: c.cy, hollow: true }); }
  }


  // Vorzeichen am Zeilenanfang
  const classify = (c) => {
    // senkrechte Striche zählen (Spalten mit langem senkrechtem Lauf)
    const cols = [];
    for (let x = c.x0; x <= c.x1; x++) {
      let run = 0, best = 0, top = 0, bt = 0, bb = 0;
      for (let y = c.y0; y <= c.y1; y++) {
        if (clean[y * W + x]) { if (!run) top = y; run++; if (run > best) { best = run; bt = top; bb = y; } } else run = 0;
      }
      cols.push({ x, best, bt, bb });
    }
    const strokes = [];
    for (const col of cols) {
      if (col.best < 1.4 * s) continue;
      const last = strokes[strokes.length - 1];
      if (last && col.x - last.x1 <= 1) { last.x1 = col.x; last.top = Math.min(last.top, col.bt); last.bot = Math.max(last.bot, col.bb); }
      else strokes.push({ x0: col.x, x1: col.x, top: col.bt, bot: col.bb });
    }
    if (strokes.length === 1) return 'flat';
    if (strokes.length >= 2) {
      const [a, b] = strokes;
      return Math.abs(a.top - b.top) > 0.45 * s && Math.abs(a.bot - b.bot) > 0.45 * s ? 'natural' : 'sharp';
    }
    return null;
  };
  const accY = (c, kind) => (kind === 'flat' ? c.y1 - 0.55 * s : (c.y0 + c.y1) / 2);
  const stepOf = (st, y) => Math.round(((st.bottom - y0) - y) / (s / 2));

  for (const st of staves) {
    st.key = { type: null, n: 0 };
    // Schlüssel-Ende: rechter Rand der großen Form am Anfang
    const clefPart = parts.filter((c) => c.x0 < st.left + 2 * s && c.x1 > st.left && c.h > 2.8 * s && c.cy > st.top - y0 - 3 * s && c.cy < st.bottom - y0 + 3 * s)
      .sort((a, b) => b.n - a.n)[0];
    let x = clefPart ? clefPart.x1 : st.left + 3 * s;
    const cand = parts.filter((c) => c.x0 > x && c.x0 < x + 9 * s && c.h > 1.5 * s && c.h < 3.8 * s && c.w < 1.4 * s && c.w >= 0.42 * s &&
      c.cy > st.top - y0 - 1.5 * s && c.cy < st.bottom - y0 + 1.5 * s).sort((a, b) => a.x0 - b.x0);
    const shift = st.clef === 'bass' ? -2 : 0;
    for (const type of ['sharp', 'flat']) {
      const pos = type === 'sharp' ? SHARP_POS : FLAT_POS;
      let n = 0, lastX = x;
      for (const c of cand) {
        if (n >= 7 || c.x0 - lastX > 2.2 * s) break;
        if (classify(c) !== type) break;
        if (Math.abs(stepOf(st, accY(c, type)) - (pos[n] + shift)) > 1) break;
        n++; lastX = c.x1;
      }
      if (n > st.key.n) st.key = { type, n, end: lastX };
    }
    let cx = st.key.n ? st.key.end : x;
    // Taktart (zwei übereinander stehende Ziffern) überspringen
    const digits = parts.filter((c) => c.x0 > cx - 0.2 * s && c.x0 < cx + 3 * s && c.h > 1.3 * s && c.h < 2.9 * s && c.w > 0.6 * s && c.w < 2.2 * s &&
      c.y0 >= st.top - y0 - 0.4 * s && c.y1 <= st.bottom - y0 + 0.4 * s);
    const upper = digits.filter((c) => c.cy < (st.top + st.bottom) / 2 - y0), lower = digits.filter((c) => c.cy >= (st.top + st.bottom) / 2 - y0);
    if (upper.length || lower.length) cx = Math.max(...digits.map((c) => c.x1));
    st.contentX = cx + 0.5 * s;
  }

  // Taktstriche je System: Spalten, die das System von oben bis unten durchziehen, ohne Notenkopf daneben
  const barsOf = staves.map((st, k) => {
    const list = [];
    const a = Math.round(st.top - y0), b = Math.round(st.bottom - y0);
    let runStart = -1;
    for (let x = Math.round(st.contentX); x <= st.right + 1; x++) {
      let ink = 0;
      for (let y = a; y <= b; y++) ink += sat(x, y);
      const full = ink >= (b - a + 1) * 0.93;
      if (full && runStart < 0) runStart = x;
      if (!full && runStart >= 0) {
        const cx = (runStart + x - 1) / 2;
        if (x - runStart < 0.9 * s && !heads.some((hd) => Math.abs(hd.x - cx) < 1.1 * s && staffAt(hd.y) === k)) list.push(cx);
        runStart = -1;
      }
    }
    return list;
  });
  const bars = barsOf[0];

  // Noten: Tonhöhe, Hals/Balken/Punkt → Dauer, Versetzungszeichen im Takt
  const notes = [];
  // doppelt gefundene Köpfe (z. B. Loch durch Notenlinie geteilt) zusammenfassen
  for (let i = heads.length - 1; i >= 0; i--) {
    const j = heads.findIndex((o, k) => k < i && Math.abs(o.x - heads[i].x) < 0.6 * s && Math.abs(o.y - heads[i].y) < 0.6 * s);
    if (j >= 0) { heads[j].y = (heads[j].y + heads[i].y) / 2; heads[j].hollow = heads[j].hollow || heads[i].hollow; heads.splice(i, 1); }
  }
  // hohler „Kopf“ direkt neben einem gefüllten auf gleicher Höhe: meist Loch zwischen Vorzeichen und Kopf
  for (let i = heads.length - 1; i >= 0; i--) {
    const hd = heads[i];
    if (hd.hollow && heads.some((o) => !o.hollow && Math.abs(o.x - hd.x) < 1.4 * s && Math.abs(o.y - hd.y) < 0.8 * s)) heads.splice(i, 1);
  }
  const sortedHeads = heads.filter((hd) => {
    const k = staffAt(hd.y);
    return k >= 0 && hd.x > staves[k].contentX && hd.x < staves[k].right;
  }).sort((a, b) => a.x - b.x);
  const measureAcc = staves.map(() => new Map());
  const barIdx = staves.map(() => 0);
  const vrun = (x, y, dir) => {           // senkrechte Tintenlänge ab y in Richtung dir
    let n = 0, gap = 0;
    for (let yy = y; yy >= 0 && yy < h; yy += dir) {
      if (sat(Math.round(x), yy)) { n++; gap = 0; } else if (++gap > 2) break;
    }
    return n;
  };
  for (const hd of sortedHeads) {
    const k = staffAt(hd.y), st = staves[k];
    while (barIdx[k] < barsOf[k].length && barsOf[k][barIdx[k]] < hd.x) { barIdx[k]++; measureAcc[k].clear(); }
    const step = stepOf(st, hd.y);
    // weit außerhalb des Systems nur mit Hilfslinie (sonst z. B. Tempoangabe oder Text)
    if (step > 9 || step < -1) {
      const ly = step > 9 ? Math.round(st.top - y0 - s) : Math.round(st.bottom - y0 + s);
      // Hilfslinie: dünne waagerechte Linie, die links und rechts über den Kopf hinausragt
      let ok = false;
      const gap = st.thick + 2;
      const thin = (x, y) => at(x, y) && !at(x, y - gap) && !at(x, y + gap);
      for (let dy = -3; dy <= 3 && !ok; dy++) {
        let l = 0, r = 0;
        for (let x = Math.round(hd.x - 1.2 * s); x < hd.x - 0.45 * s; x++) l += thin(x, ly + dy);
        for (let x = Math.round(hd.x + 0.45 * s); x <= hd.x + 1.2 * s; x++) r += thin(x, ly + dy);
        if (l >= 0.12 * s && r >= 0.12 * s) ok = true;
      }
      if (!ok) continue;
    }
    // Versetzungszeichen links vom Kopf (gilt bis zum Taktstrich)
    let accKind;
    const acc = parts.find((c) => c.x1 < hd.x - 0.45 * s && c.x1 > hd.x - 3.2 * s && c.h > 1.5 * s && c.h < 3.8 * s && c.w < 1.4 * s && c.w >= 0.42 * s &&
      Math.abs(accY(c, classify(c) || 'sharp') - hd.y) < 0.5 * s);
    if (acc) {
      const kind = classify(acc);
      if (kind) { accKind = kind; measureAcc[k].set(step, kind === 'sharp' ? 1 : kind === 'flat' ? -1 : 0); }
    }
    const mAlter = measureAcc[k].has(step) ? measureAcc[k].get(step) : null;
    // Hals suchen (rechts nach oben oder links nach unten)
    let stem = 0, stemX = 0, dir = 0, upLen = 0, dnLen = 0;
    for (let dx = 0.2; dx <= 1.0; dx += 0.06) {
      for (const side of [1, -1]) {
        const up = vrun(hd.x + side * dx * s, Math.round(hd.y - 0.2 * s), -1);
        if (up > stem) { stem = up; stemX = hd.x + side * dx * s; dir = -1; }
        const dn = vrun(hd.x + side * dx * s, Math.round(hd.y + 0.2 * s), 1);
        if (dn > stem) { stem = dn; stemX = hd.x + side * dx * s; dir = 1; }
        // Hals nach oben steht rechts am Kopf, nach unten links
        if (side === 1) upLen = Math.max(upLen, up); else dnLen = Math.max(dnLen, dn);
      }
    }
    // gefüllte Köpfe haben immer einen Hals (sonst Text, Dynamik o. Ä.)
    if (!hd.hollow && stem < 2.0 * s) continue;
    if (hd.hollow && stem < 2.2 * s) {
      // ohne Hals nur als ganze Note (breiter Kopf), sonst eher ein Buchstabe
      const part = parts[partLab[Math.round(hd.y) * W + Math.round(hd.x - 0.45 * s)]] || parts[partLab[Math.round(hd.y) * W + Math.round(hd.x + 0.45 * s)]];
      if (!part || part.w < 1.35 * s || part.h > 1.3 * s) continue;
    }
    let dur = hd.hollow ? 2 : 1;
    if (stem < 2.2 * s) { if (hd.hollow) dur = 4; }
    else if (!hd.hollow) {
      // Balken/Fähnchen am Halsende: dicke waagerechte Tinte neben dem Hals
      const tip = Math.round(hd.y + dir * (stem + 0.2 * s));
      let beams = 0;
      for (const side of [-1, 1]) {
        let cnt = 0, inBeam = false;
        const xs = Math.round(stemX + side * 0.7 * s);
        for (let i = 0; i < Math.min(2.0 * s, stem - 1.3 * s); i++) {
          const yy = tip - dir * i;
          const v = cat(xs, yy) && cat(xs + side * Math.round(0.3 * s), yy);
          if (v && !inBeam) { cnt++; inBeam = true; } else if (!v) inBeam = false;
        }
        beams = Math.max(beams, cnt);
      }
      if (beams >= 2) dur = 0.25; else if (beams === 1) dur = 0.5;
    }
    // Punkt rechts neben dem Kopf
    const dot = parts.find((c) => c.w <= 0.6 * s && c.h <= 0.6 * s && c.w >= 0.18 * s && c.cx > hd.x + 0.8 * s && c.cx < hd.x + 1.8 * s && Math.abs(c.cy - hd.y) < 0.8 * s);
    if (dot) dur *= 1.5;
    notes.push({ x: hd.x / W, y: (hd.y + y0) / H, staff: k, step, mAlter, acc: accKind, dur, hollow: hd.hollow, band: bi,
      up: upLen >= 2.0 * s, down: dnLen >= 2.0 * s, px: hd.x });
  }
  // Stimmen im System: oberer Kopf einer Spalte = obere Stimme (Hals nach oben, z. B. Sopran),
  // unterer Kopf = untere Stimme (Hals nach unten, z. B. Alt). Einzelner Kopf: nach der Halsrichtung;
  // Hälse in beide Richtungen (Einklang) oder ganze Note = beide Stimmen.
  staves.forEach((st, k) => {
    const own = notes.filter((n) => n.staff === k).sort((a, b) => a.px - b.px);
    const cols = [];
    for (const n of own) {
      const c = cols[cols.length - 1];
      if (c && Math.abs(n.px - c.x) < 0.7 * s) c.ns.push(n); else cols.push({ x: n.px, ns: [n] });
    }
    for (const c of cols) {
      const ns = c.ns.sort((a, b) => a.y - b.y);
      if (ns.length === 1) {
        const n = ns[0];
        n.voice = n.up && !n.down ? 'up' : n.down && !n.up ? 'down' : 'both';
        continue;
      }
      const anyUp = ns.some((n) => n.up), anyDown = ns.some((n) => n.down);
      if (anyUp && anyDown) {
        // zwei Stimmen: obere Hälfte ↑, untere ↓ (bei ungerader Zahl entscheidet der Hals)
        ns.forEach((n, i) => {
          const m = (ns.length - 1) / 2;
          n.voice = i < m ? 'up' : i > m ? 'down' : (n.up && !n.down ? 'up' : 'down');
        });
      } else {
        // ein gemeinsamer Hals: oberster Kopf = obere Stimme, unterster = untere
        ns.forEach((n, i) => { n.voice = i === 0 ? 'up' : i === ns.length - 1 ? 'down' : 'both'; });
      }
    }
    for (const n of own) { delete n.up; delete n.down; delete n.px; }
  });
  // Triolen: kleine „3“ über/unter dem System, mittig über einer Gruppe aus drei Noten
  const isThree = (c, id) => {
    if (c.h < 0.8 * s || c.h > 1.9 * s || c.w < 0.45 * s || c.w > 1.3 * s || c.h < c.w) return false;
    const fill = c.n / (c.w * c.h);
    if (fill < 0.2 || fill > 0.62) return false;
    const runsV = (x) => { let r = 0, on = false; for (let y = c.y0; y <= c.y1; y++) { const v = partLab[y * W + x] === id; if (v && !on) r++; on = v; } return r; };
    const runsH = (y) => { const xs = []; let on = false; for (let x = c.x0; x <= c.x1; x++) { const v = partLab[y * W + x] === id; if (v && !on) xs.push(x); on = v; } return xs; };
    const mid = Math.round(c.x0 + c.w * 0.5), lft = Math.round(c.x0 + c.w * 0.2);
    if (runsV(mid) !== 3 || runsV(lft) > 2) return false;
    // in der Mitte: Querstrich nur rechts, links weiß (sonst 8, 9, 6 …)
    const ym = runsH(Math.round(c.y0 + c.h * 0.5));
    if (ym.length !== 1 || ym[0] < c.x0 + c.w * 0.25) return false;
    // oben und unten (zwischen den Bögen) nur rechts Tinte – unterscheidet die 3 vom „s“
    for (const f of [0.3, 0.7]) {
      const r = runsH(Math.round(c.y0 + c.h * f));
      if (r.length !== 1 || r[0] < c.x0 + c.w * 0.45) return false;
    }
    return true;
  };
  parts.forEach((c, id) => {
    if (c.x0 < (staves[0].left || 0) + 4 * s) return;   // Taktzahlen am Zeilenanfang
    let k = -1, above = false;
    staves.forEach((st, i) => {
      const top = st.top - y0, bot = st.bottom - y0;
      if (c.y1 < top - 0.2 * s && c.y1 > top - 5 * s) { if (k < 0 || !above) { k = i; above = true; } }
      else if (c.y0 > bot + 0.2 * s && c.y0 < bot + 5 * s && k < 0) { k = i; above = false; }
    });
    if (k < 0 || !isThree(c, id)) return;
    const own = notes.filter((n) => n.staff === k && !n.tri).sort((a, b) => a.x - b.x);
    const groups = [];
    for (const n of own) {
      const g = groups[groups.length - 1];
      if (g && Math.abs(n.x * W - g.x) < 0.6 * s) g.ns.push(n); else groups.push({ x: n.x * W, ns: [n] });
    }
    let i = -1, bd = Infinity;
    groups.forEach((g, j) => { const d = Math.abs(g.x - c.cx); if (d < bd) { bd = d; i = j; } });
    if (i < 1 || i > groups.length - 2 || bd > 1.3 * s) return;
    const a = groups[i - 1], m = groups[i], b = groups[i + 1];
    if (m.x - a.x > 4.5 * s || b.x - m.x > 4.5 * s || Math.abs((m.x - a.x) - (b.x - m.x)) > 1.8 * s) return;
    for (const g of [a, m, b]) for (const n of g.ns) { n.tri = true; n.triAt = [c.cx / W, (c.cy + y0) / H]; n.dur = n.dur * 2 / 3; }
  });
  return {
    staves: staves.map((st) => ({ top: st.top / H, bottom: st.bottom / H, s: st.s / H, clef: st.clef, keyType: st.key.type, keyN: st.key.n, contentX: st.contentX / W })),
    notes, bars: bars.map((x) => x / W), sPage: s / H,
  };
}

// Schlüssel und Tonart gelten meist für die ganze Seite: Mehrheit je Systemposition übernehmen,
// danach Tonhöhen berechnen.
function harmonize(bands) {
  const vote = (items) => {
    const m = new Map();
    for (const v of items) m.set(v, (m.get(v) || 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1])[0];
  };
  const maxSt = Math.max(0, ...bands.map((b) => b.staves.length));
  for (let k = 0; k < maxSt; k++) {
    const sts = bands.filter((b) => b.staves.length === maxSt).map((b) => b.staves[k]);
    if (sts.length < 2) continue;
    const [clef, nc] = vote(sts.map((st) => st.clef));
    if (nc > sts.length / 2) for (const b of bands) if (b.staves.length === maxSt) b.staves[k].clef = clef;
  }
  // Tonart: unter den Systemen mit erkannten Vorzeichen die häufigste – gilt für alle Systeme der Seite
  const all = bands.flatMap((b) => b.staves);
  const withKey = all.filter((st) => st.keyN > 0).map((st) => st.keyType + st.keyN);
  if (withKey.length && withKey.length >= all.length * 0.3) {
    const [key] = vote(withKey);
    const type = key.startsWith('sharp') ? 'sharp' : 'flat', n = Number(key.replace(/\D/g, ''));
    for (const st of all) { st.keyType = type; st.keyN = n; }
  }
  for (const b of bands) {
    for (const st of b.staves) st.key = st.keyN ? `${st.keyN}${st.keyType === 'sharp' ? '♯' : '♭'}` : '';
    applyPitch(b);
  }
}

// Tonhöhen einer Zeile aus Schlüssel, Tonart, Schritt und Versetzungszeichen berechnen
export function applyPitch(b) {
  for (const n of b.notes) {
    const st = b.staves[n.staff];
    if (!st) continue;
    const d = BASE[st.clef] + n.step;
    const letter = ((d % 7) + 7) % 7, oct = Math.floor(d / 7);
    let alter = 0;
    if (st.keyType === 'sharp' && SHARP_ORDER.slice(0, st.keyN).includes(letter)) alter = 1;
    if (st.keyType === 'flat' && FLAT_ORDER.slice(0, st.keyN).includes(letter)) alter = -1;
    if (n.mAlter != null) alter = n.mAlter;
    n.midi = 12 * (oct + 1) + STEP[letter] + alter;
  }
}

// Noten → Zeitablauf. Gleichzeitige Köpfe (gleiche x-Lage) bilden einen Akkord;
// der nächste Einsatz folgt nach der kürzesten noch klingenden Note.
export function schedule(noteLists) {
  const events = [];
  let t = 0;
  for (const notes of noteLists) {
    if (!notes.length) continue;
    // Bekannte Einsatzzeit jeder Note (z. B. aus MusicXML): direkt verwenden
    const known = notes.filter((n) => typeof n.t === 'number');
    if (known.length && known.length >= notes.length * 0.5) {
      // von Hand ergänzte Noten: Zeit der nächstgelegenen Note (gleiches System bevorzugt)
      for (const n of notes) {
        if (typeof n.t === 'number') continue;
        let best = null, bd = Infinity;
        for (const m of known) { const d = Math.abs(m.x - n.x) + (m.staff === n.staff ? 0 : 0.005); if (d < bd) { bd = d; best = m; } }
        n.t = best.t;
      }
      const t0 = Math.min(...notes.map((n) => n.t));
      const timed = [...notes].sort((a, b) => a.t - b.t || a.x - b.x);
      let end = t;
      const sounding = [];
      for (const n of timed) {
        const at = t + n.t - t0;
        end = Math.max(end, at + n.dur);
        if (n.rest) continue;
        // Haltebogen: den vorigen gleichen Ton verlängern statt neu anzustoßen
        if (n.tie) {
          const prev = sounding.find((e) => e.midi === n.midi && e.note.staff === n.staff && Math.abs(e.t + e.dur - at) < 0.05);
          if (prev) { prev.dur += n.dur; prev.tied = (prev.tied || []).concat(n); continue; }
        }
        const ev = { t: at, dur: n.dur, midi: n.midi, note: n };
        events.push(ev); sounding.push(ev);
      }
      t = end;
      continue;
    }
    const sp = notes.sPage || 0.01;
    const sorted = [...notes].sort((a, b) => a.x - b.x);
    const groups = [];
    for (const n of sorted) {
      const g = groups[groups.length - 1];
      if (g && Math.abs(n.x - g.x) < 0.012) g.notes.push(n);
      else groups.push({ x: n.x, notes: [n] });
    }
    let active = [];     // {end}
    for (const g of groups) {
      // Start: frühestens, wenn die kürzeste laufende Note endet
      if (active.length) t = Math.min(...active.map((a) => a.end));
      active = active.filter((a) => a.end > t + 1e-6);
      for (const n of g.notes) {
        events.push({ t, dur: n.dur, midi: n.midi, note: n });
        active.push({ end: t + n.dur });
      }
    }
    if (active.length) t = Math.max(...active.map((a) => a.end));
    void sp;
  }
  return { events, length: t };
}
