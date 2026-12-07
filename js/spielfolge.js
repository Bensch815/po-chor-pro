// Spielfolge-PDF für die Notenscanner-App.
//
// Die Noten eines Stücks werden in Spielreihenfolge (Wiederholungen, Häuser, D.C./D.S., Coda, Fine
// aus den orangen Sprungzeichen) Takt für Takt ausgeschnitten und zu neuen, gleichmäßig gefüllten
// Zeilen gesetzt. Gedruckte Wiederholungszeichen, Hausklammern und Sprungzeichen werden entfernt,
// damit die Scanner-App nur noch ausgeschriebene Musik sieht.
//
// Ablauf:
//  1. Spielfolge (flow.js) → Zeilenstücke (Seite, Zeile, von x bis x).
//  2. Zeilenstücke an den Taktstrichen in Takte schneiden; um 𝄆/𝄇 wird nicht mitgeschnitten.
//  3. Takte auf Zeilen verteilen (alle möglichst gleich voll), vor jede Zeile Schlüssel/Vorzeichen.
//  4. Zeilen auf A4-Seiten stapeln.
import { flowParts } from './flow.js';
import { getBands, skewOf, deskew } from './lines.js';
import { renderPage } from './pdf.js';
import { recognizePage } from './omr.js';

const RW = 2000;                              // Pixel pro Seitenbreite beim Ausschneiden
export const PAGE_W = 2000;
export const PAGE_H = Math.round(PAGE_W * 1.414);
const MARGIN = 110;

const median = (a) => { const s = [...a].sort((p, q) => p - q); return s.length ? s[Math.floor(s.length / 2)] : 0; };
const lum = (d, i) => d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11;

// ---------- Seiten: Bild, Zeilen, Erkennung ----------

async function loadPage(book, page, marks) {
  const [src, bands, omr] = await Promise.all([
    renderPage(book.id, page, RW),
    getBands(book.id, page),
    recognizePage(book.id, page, null).catch(() => []),
  ]);
  // schiefe Seiten gerade drehen (Zeilen und Taktstriche sind für die gerade Seite berechnet)
  const phi = skewOf(src);
  const canvas = document.createElement('canvas');
  canvas.width = src.width; canvas.height = src.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(deskew(src, phi), 0, 0);
  const pd = { page, canvas, ctx, W: canvas.width, H: canvas.height, bands, omr, geo: [] };
  // Stempel liegen auf der Originalseite: Lage auf der geraden Seite (Anteile)
  const cs = Math.cos(phi), sn = Math.sin(phi), straight = Math.abs(phi) <= 0.0026;
  pd.fix = (x, y) => {
    if (straight) return { x, y };
    const dx = (x - 0.5) * pd.W, dy = (y - 0.5) * pd.H;
    return { x: (dx * cs + dy * sn) / pd.W + 0.5, y: (-dx * sn + dy * cs) / pd.H + 0.5 };
  };
  pd.marks = marks.filter((m) => m.page === page).map((m) => ({ ...m, ...pd.fix(m.x, m.y) }));
  pd.img = ctx.getImageData(0, 0, pd.W, pd.H).data;
  eraseMarks(pd, pd.marks);
  pd.img = ctx.getImageData(0, 0, pd.W, pd.H).data;
  return pd;
}

// Notensysteme eines Bands in Pixeln: [{top, bottom, lines:[y…]}]
function stavesOfBand(b, H) {
  const ys = (b.lines || []).map(([a, c]) => ((a + c) / 2) * H).sort((p, q) => p - q);
  const sp = (b.space || 0.008) * H;
  const groups = [];
  let cur = [];
  for (const y of ys) {
    if (cur.length && y - cur[cur.length - 1] > sp * 1.6) { groups.push(cur); cur = []; }
    cur.push(y);
  }
  if (cur.length) groups.push(cur);
  return groups.filter((g) => g.length >= 4).map((g) => ({ top: g[0], bottom: g[g.length - 1], lines: g }));
}

// Längster dunkler Lauf entlang einer Pixelzeile (kleine Lücken überbrückt) → [links, rechts]
function rowRun(pd, y, xFrom = 0, xTo = pd.W - 1) {
  const { W, img } = pd;
  let best = null, start = -1, last = -1, gap = 0;
  for (let x = xFrom; x <= xTo; x++) {
    let dark = false;
    for (let dy = -1; dy <= 1 && !dark; dy++) {
      const yy = Math.round(y) + dy;
      if (yy >= 0 && yy < pd.H && lum(img, (yy * W + x) * 4) < 170) dark = true;
    }
    if (dark) { if (start < 0) start = x; last = x; gap = 0; }
    else if (start >= 0 && ++gap > 3) {
      if (!best || last - start > best[1] - best[0]) best = [start, last];
      start = -1; gap = 0;
    }
  }
  if (start >= 0 && (!best || last - start > best[1] - best[0])) best = [start, last];
  return best;
}

// Senkrechte Bereiche (Pixelzeilen) der Notensysteme eines Bands, die nicht gelöscht werden dürfen
function staffZones(pd, bi) {
  const b = pd.bands[bi];
  if (!b) return [];
  const sp = (b.space || 0.008) * pd.H;
  return stavesOfBand(b, pd.H).map((st) => [st.top - 0.35 * sp, st.bottom + 0.35 * sp]);
}

// Rechteck weiß füllen, aber die Notensysteme auslassen
function whiteOut(pd, x0, y0, x1, y1, zones) {
  const cuts = [[y0, y1]];
  for (const [a, b] of zones) {
    for (let i = cuts.length - 1; i >= 0; i--) {
      const [c, d] = cuts[i];
      if (b <= c || a >= d) continue;
      cuts.splice(i, 1, ...[[c, a], [b, d]].filter(([p, q]) => q - p > 0.5));
    }
  }
  pd.ctx.fillStyle = '#fff';
  for (const [c, d] of cuts) pd.ctx.fillRect(Math.floor(x0), Math.floor(c), Math.ceil(x1 - x0), Math.ceil(d - c));
}

// Gedruckte Hausklammern und Sprungzeichen dort entfernen, wo die orangen Stempel liegen
function eraseMarks(pd, marks) {
  const { W, H } = pd;
  for (const m of marks) {
    const sp = (m.sp || (pd.bands[m.bi] && pd.bands[m.bi].space) || 0.008) * H;
    const zones = staffZones(pd, m.bi);
    const x = m.x * W, y = m.y * H;
    if (m.kind === 'volta1' || m.kind === 'volta2') {
      // waagerechter Strich der Klammer: längster Lauf nahe der Stempel-Oberkante
      let end = x + 5 * sp;
      for (let yy = Math.round(y - 0.6 * sp); yy <= y + 0.6 * sp; yy++) {
        const r = rowRun(pd, yy, Math.max(0, Math.round(x - 1.2 * sp)), W - 1);
        if (r && r[0] < x + 1.2 * sp && r[1] - r[0] > 2.5 * sp) end = Math.max(end, r[1]);
      }
      const stTop = zones.length ? zones[0][0] : y + 2.4 * sp;
      whiteOut(pd, x - 0.7 * sp, y - 0.8 * sp, end + 0.5 * sp, Math.min(y + 2.4 * sp, stTop), zones);
    } else if (['segno', 'coda', 'dc', 'ds', 'fine'].includes(m.kind)) {
      const text = m.kind === 'dc' || m.kind === 'ds' || m.kind === 'fine';
      const hw = (m.hw || 0.01) * W + (text ? 2.5 : 0.6) * sp;
      whiteOut(pd, x - hw, y - 2 * sp, x + hw, y + 2 * sp, zones);
      // Segno/Coda stehen oft über und unter dem System: ganze Zeilenhöhe (außer den Notenlinien)
      const b = pd.bands[m.bi];
      if (!text && b) whiteOut(pd, x - hw, b.y0 * H, x + hw, b.y1 * H, zones);
    }
  }
}

// Frei schwebende Tinte weit weg von den Notenlinien entfernen (Liedtext, Texte, Fermaten, Klammern):
// zusammenhängende Teile, die ganz außerhalb von ±2 Linienabständen um die Systeme liegen.
function cleanBand(pd, staves, sp, y0, y1) {
  const { W, img } = pd;
  y0 = Math.max(0, Math.floor(y0)); y1 = Math.min(pd.H - 1, Math.ceil(y1));
  const h = y1 - y0 + 1;
  const ink = new Uint8Array(W * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < W; x++) if (lum(img, ((y + y0) * W + x) * 4) < 170) ink[y * W + x] = 1;
  const near = staves.map((st) => [st.top - 2 * sp - y0, st.bottom + 2 * sp - y0]);
  const touchesStaff = (a, b) => near.some(([p, q]) => b >= p && a <= q);
  const seen = new Uint8Array(W * h);
  const stack = new Int32Array(W * h);
  let changed = false;
  for (let s = 0; s < ink.length; s++) {
    if (!ink[s] || seen[s]) continue;
    let n = 0, top = 0, mn = h, mx = 0;
    const list = [];
    stack[top++] = s; seen[s] = 1;
    while (top) {
      const i = stack[--top];
      list.push(i);
      const y = (i / W) | 0, x = i - y * W;
      if (y < mn) mn = y; if (y > mx) mx = y;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const yy = y + dy, xx = x + dx;
        if (yy < 0 || yy >= h || xx < 0 || xx >= W) continue;
        const j = yy * W + xx;
        if (ink[j] && !seen[j]) { seen[j] = 1; stack[top++] = j; }
      }
      n++;
    }
    if (touchesStaff(mn, mx)) continue;
    for (const i of list) { const k = (i + y0 * W) * 4; img[k] = img[k + 1] = img[k + 2] = 255; }
    changed = true;
  }
  if (changed) pd.ctx.putImageData(new ImageData(img, W, pd.H), 0, 0, 0, y0, W, h);
}

// Gedrucktes Wiederholungszeichen in Stempelnähe ausmessen: Striche, die durch alle Systeme gehen,
// plus Wiederholungspunkte (nur im 2. und 3. Zwischenraum) links und rechts davon → [links, rechts]
function repExtent(pd, staves, sp, lineW, xc) {
  const { W, img } = pd;
  const dark = (x, y) => lum(img, (Math.round(y) * W + Math.round(x)) * 4) < 170;
  const tolL = Math.max(2, lineW) + 1.5;
  const onLine = (st, y) => st.lines.some((ly) => Math.abs(y - ly) <= tolL);
  const col = (x) => {
    let full = true, dot = 0, other = 0;
    for (const st of staves) {
      let ink = 0;
      const n = Math.round(st.bottom) - Math.round(st.top) + 1;
      for (let y = Math.round(st.top); y <= st.bottom; y++) if (dark(x, y)) ink++;
      if (ink < n * 0.88) full = false;
      const s4 = (st.bottom - st.top) / 4;
      for (let y = Math.round(st.top - 0.5 * sp); y <= st.bottom + 0.5 * sp; y++) {
        if (onLine(st, y) || !dark(x, y)) continue;
        const k = (y - st.top) / s4;
        if (k > 1 && k < 3) dot++; else other++;
      }
    }
    return { full, dot: dot >= 2, other: other >= 3 };
  };
  let bl = null, br = null;
  for (let x = Math.round(xc - 2.5 * sp); x <= xc + 2.5 * sp; x++) {
    if (x < 0 || x >= W) continue;
    if (col(x).full) { if (bl == null) bl = x; br = x; }
  }
  if (bl == null) return [xc - 1.5 * sp, xc + 1.5 * sp];
  const grow = (from, dir) => {
    let x = from, edge = from, gap = 0, dots = false;
    while (Math.abs(x - from) < 1.8 * sp) {
      x += dir;
      const c = col(x);
      if (c.full) { edge = x; gap = 0; continue; }
      if (c.other && Math.abs(x - edge) <= Math.max(3, 0.25 * sp)) { edge = x; continue; }   // unscharfer Rand des Strichs
      if (c.other) break;
      if (c.dot) { dots = true; edge = x; gap = 0; continue; }
      if (++gap > (dots ? 0.25 : 0.7) * sp) break;
    }
    return edge;
  };
  return [grow(bl, -1) - 0.25 * sp, grow(br, 1) + 0.25 * sp];
}

// Maße einer Zeile (Band) in Pixeln
function bandGeo(pd, bi, marks) {
  if (pd.geo[bi] !== undefined) return pd.geo[bi];
  const b = pd.bands[bi], { W, H } = pd;
  const staves = b ? stavesOfBand(b, H) : [];
  if (!staves.length) return (pd.geo[bi] = null);
  const sp = (b.space || 0.008) * H;
  cleanBand(pd, staves, sp, Math.max(b.y0 * H, staves[0].top - 5 * sp), Math.min(b.y1 * H, staves[staves.length - 1].bottom + 5 * sp));
  const lineW = Math.max(1, median((b.lines || []).map(([a, c]) => (c - a) * H)) - 1);
  // links/rechts: Median der längsten Läufe auf allen Notenlinien (einzelne Linien haben im Scan Lücken)
  const ls = [], rs = [];
  for (const st of staves) for (const ly of st.lines) {
    const r = rowRun(pd, ly);
    if (r && r[1] - r[0] > W * 0.3) { ls.push(r[0]); rs.push(r[1]); }
  }
  let left = ls.length ? median(ls) : W * 0.05, right = rs.length ? median(rs) : W * 0.95;
  if (left >= right) { left = W * 0.05; right = W * 0.95; }
  const o = pd.omr[bi] || {};
  // Taktstriche nur, wenn sie durch alle Systeme der Zeile gehen (sonst z. B. ein Notenhals)
  const fullCol = (x, st) => {
    for (let xx = Math.round(x - 0.6 * sp); xx <= x + 0.6 * sp; xx++) {
      let ink = 0;
      const a = Math.round(st.top), b = Math.round(st.bottom);
      for (let y = a; y <= b; y++) if (lum(pd.img, (y * W + xx) * 4) < 205) ink++;
      if (ink >= (b - a + 1) * 0.8) return true;
    }
    return false;
  };
  const bars = (o.bars || []).map((x) => x * W).filter((x) => x > left + 2 * sp && x < right + sp)
    .filter((x) => staves.length < 2 || staves.every((st) => fullCol(x, st)));
  const reps = pd.marks.filter((m) => m.bi === bi && (m.kind === 'repStart' || m.kind === 'repEnd'));

  // Ende von Schlüssel/Vorzeichen (Taktart): aus der Erkennung, sonst Lücke vor der ersten Note
  let pre = null;
  const cx = (o.staves || []).map((s) => s.contentX).filter((v) => v > 0);
  if (cx.length) pre = Math.max(...cx) * W - 0.3 * sp;
  else {
    const xs = (o.notes || []).map((n) => n.x * W).filter((x) => x > left + 2.5 * sp);
    const first = xs.length ? Math.min(...xs) : left + 7 * sp;
    pre = first - 1.8 * sp;
    // rechte Lücke (nur Notenlinien) zwischen Vorzeichen und erster Note/Versetzungszeichen
    const isLineRow = new Set();
    for (const st of staves) for (const ly of st.lines) for (let d = -Math.ceil(lineW); d <= Math.ceil(lineW); d++) isLineRow.add(Math.round(ly) + d);
    const empty = (x) => staves.every((st) => {
      let ink = 0;
      for (let y = Math.round(st.top - 0.5 * sp); y <= st.bottom + 0.5 * sp; y++) if (!isLineRow.has(y) && lum(pd.img, (y * W + Math.round(x)) * 4) < 170) ink++;
      return ink <= 1;
    });
    let x = first - 0.9 * sp, runEnd = -1;
    for (; x > first - 3.5 * sp; x--) {
      if (empty(x)) { if (runEnd < 0) runEnd = x; } else if (runEnd >= 0) break;
    }
    if (runEnd >= 0) pre = (x + runEnd) / 2;
  }
  // ein Taktstrich oder 𝄆 direkt nach den Vorzeichen gehört nicht mehr dazu
  for (const x of bars) if (x > left + 2.5 * sp && x < pre) pre = Math.min(pre, x - 0.5 * sp);
  for (const m of reps) if (m.x * W - 1.5 * sp < pre && m.x * W > left + 2.5 * sp) pre = Math.min(pre, m.x * W - 1.5 * sp);
  pre = Math.max(left + 2 * sp, pre);

  // Bereiche, die nie in einen Takt kommen: Taktstriche und gedruckte 𝄆/𝄇 (am Bild ausgemessen)
  const iv = [...bars.map((x) => [x - 0.45 * sp, x + 0.45 * sp]), ...reps.map((m) => repExtent(pd, staves, sp, lineW, m.x * W))]
    .sort((p, q) => p[0] - q[0]);
  const ivs = [];
  for (const r of iv) {
    const l = ivs[ivs.length - 1];
    if (l && r[0] - l[1] < 0.6 * sp) l[1] = Math.max(l[1], r[1]); else ivs.push([...r]);
  }
  const cropTop = Math.max(b.y0 * H, staves[0].top - 4.5 * sp);
  const cropBottom = Math.min(b.y1 * H, staves[staves.length - 1].bottom + 4.5 * sp);
  return (pd.geo[bi] = { pd, bi, staves, sp, lineW, left, right, pre, ivs, cropTop, cropBottom });
}

// Takte eines Zeilenstücks (x0/x1 als Anteil der Breite, null = Zeilenanfang/-ende)
// text: {x, hw} in Pixeln, wenn das Stück an einem D.C./D.S./Fine endet
function measuresOf(g, x0, x1, text) {
  const { pd, sp, ivs } = g, W = pd.W, tol = 2.5 * sp;
  // nächster Taktstrich; sonst der nächste in Richtung dir (Anfang: links, Ende: rechts) bis 8 Linienabstände
  const near = (x, dir) => {
    let best = null, bd = tol;
    for (const r of ivs) {
      const d = x < r[0] ? r[0] - x : x > r[1] ? x - r[1] : 0;
      if (d <= bd) { bd = d; best = r; }
    }
    if (best) return best;
    for (const r of dir > 0 ? ivs : [...ivs].reverse()) {
      if (dir > 0 && r[0] > x && r[0] - x < 8 * sp) return r;
      if (dir < 0 && r[1] < x && x - r[1] < 8 * sp) return r;
    }
    return null;
  };
  let start = g.pre;
  if (x0 != null && x0 * W > g.pre + 0.5 * sp) {
    const r = near(x0 * W, -1);
    start = r ? r[1] : x0 * W - 8 * sp <= g.pre ? g.pre : x0 * W;
  }
  let end = g.right;
  if (text) {
    // Doppelstrich/Wiederholungszeichen im Bereich des Textes, sonst nächster Taktstrich rechts der Textmitte
    const a = text.x - text.hw - 2.5 * sp, b = text.x + text.hw + 2.5 * sp;
    const dbl = ivs.filter((r) => r[1] - r[0] > 1.3 * sp && r[1] > a && r[0] < b)
      .sort((p, q) => Math.abs((p[0] + p[1]) / 2 - text.x) - Math.abs((q[0] + q[1]) / 2 - text.x))[0];
    const next = ivs.find((r) => r[0] >= text.x);
    end = dbl ? dbl[0] : next ? next[0] : g.right;
  } else if (x1 != null && x1 * W < g.right - 0.5 * sp) {
    const r = near(x1 * W, 1);
    end = r ? r[0] : x1 * W + 8 * sp >= g.right ? g.right : x1 * W;
  }
  // Taktstrich/𝄆 direkt am Anfang bzw. Ende nicht mitnehmen (auch knapp daneben)
  for (const r of ivs) if (r[1] > start && r[0] < start + 1.5 * sp) start = r[1];
  for (const r of [...ivs].reverse()) if (r[0] < end && r[1] > end - 1.5 * sp) end = r[0];
  const cuts = [start];
  for (const r of ivs) if (r[0] > start + 0.5 * sp && r[1] < end - 0.5 * sp) cuts.push(r[0], r[1]);
  cuts.push(end);
  const out = [];
  for (let i = 0; i + 1 < cuts.length; i += 2) {
    if (cuts[i + 1] - cuts[i] >= 1.5 * sp) out.push({ g, x0: cuts[i], x1: cuts[i + 1], ...vLimits(g, cuts[i], cuts[i + 1]) });
  }
  return out;
}

// Oben/unten nur so weit mitnehmen, wie die Noten reichen: an der ersten Lücke (≥ 0,75 Linienabstände
// ohne Tinte) abschneiden. So bleiben Liedtext, Fußzeilen und Texte wie „Fine“ draußen.
function vLimits(g, x0, x1) {
  const { pd, sp, staves, lineW } = g, W = pd.W;
  const xa = Math.max(0, Math.round(x0)), xb = Math.min(W - 1, Math.round(x1));
  const ink = (y) => {
    let c = 0;
    for (let x = xa; x <= xb; x++) if (lum(pd.img, (y * W + x) * 4) < 170 && ++c >= 2) return true;
    return false;
  };
  const need = Math.max(3, Math.round(0.75 * sp));
  const scan = (from, to, dir) => {
    let run = 0;
    for (let y = from; dir < 0 ? y >= to : y <= to; y += dir) {
      if (ink(y)) run = 0;
      else if (++run >= need) return y - dir * (run - 1) + dir * Math.round(0.2 * sp);
    }
    return to;
  };
  const top = scan(Math.round(staves[0].top - lineW - 2), Math.ceil(g.cropTop), -1);
  const last = staves[staves.length - 1];
  const bot = scan(Math.round(last.bottom + lineW + 2), Math.floor(g.cropBottom), 1);
  return { top, bot };
}

// ---------- Spielfolge → Takte ----------

const CENTER = new Set(['segno', 'coda', 'text']);
const TEXT = new Set(['dc', 'ds', 'fine']);

async function measuresOfRange(range, book, cache, onStep) {
  const flow = await flowParts(range, book);
  const marks = flow.marks;
  measuresOfRange.marks = (measuresOfRange.marks || 0) + marks.length;
  const pageOf = (p) => {
    if (!cache.has(p)) cache.set(p, loadPage(book, p, marks));
    return cache.get(p);
  };
  const out = [];
  for (const part of flow.parts) {
    const { s, e } = part;
    let page = s.page, bi = s.bi;
    const endBi = e.raw ? e.bi - 1 : e.bi;
    let guard = 0;
    while ((page < e.page || (page === e.page && bi <= endBi)) && page <= book.pages && guard++ < 400) {
      const bands = await flow.bandsOf(page);
      if (bi >= bands.length) { page++; bi = 0; continue; }
      onStep && onStep(page);
      const pd = await pageOf(page);
      const g = bandGeo(pd, bi, marks);
      if (g) {
        const yMid = (bands[bi].staffTop + bands[bi].staffBottom) / 2;
        // bei Segno/Coda zählt die Mitte des Zeichens (steht über dem Taktstrich); Texte (D.C./D.S./Fine) gelten am Taktende
        const ref = (pos) => (pos.mark && CENTER.has(pos.mark.kind) ? pd.fix(pos.mark.x, yMid).x : pd.fix(pos.x, yMid).x);
        const x0 = page === s.page && bi === s.bi && !s.raw ? ref(s) : null;
        const x1 = page === e.page && bi === e.bi && !e.raw ? ref(e) : null;
        const jm = e.mark && TEXT.has(e.mark.kind) && page === e.page && bi === e.bi && !e.raw ? e.mark : null;
        const text = jm ? { x: pd.fix(jm.x, yMid).x * pd.W, hw: (jm.hw || 0.01) * pd.W } : null;
        out.push(...measuresOf(g, x0, x1, text));
      }
      bi++;
    }
  }
  return out;
}

// ---------- Umbruch ----------

// Takte so auf Zeilen verteilen, dass alle Zeilen möglichst gleich voll sind
function breakLines(ms, TW, PAD) {
  const n = ms.length;
  const best = new Array(n + 1).fill(Infinity), from = new Array(n + 1).fill(0);
  best[0] = 0;
  for (let j = 1; j <= n; j++) {
    let sum = 0;
    for (let i = j - 1; i >= 0; i--) {
      sum += ms[i].x1 - ms[i].x0 + PAD;
      const g = ms[i].g;
      const nat = (g.pre - g.left) + sum;
      const fill = nat / TW;
      if (fill > 1.15 && i < j - 1) break;
      const c = (fill <= 1 ? (1 - fill) ** 2 : 3 * (fill - 1) ** 2) + 0.01;
      if (best[i] + c < best[j]) { best[j] = best[i] + c; from[j] = i; }
    }
  }
  const lines = [];
  for (let j = n; j > 0; j = from[j]) lines.unshift(ms.slice(from[j], j));
  return lines;
}

// Eine Zeile zeichnen
function drawLine(ms, TW, PAD, final) {
  const g0 = ms[0].g, sp = g0.sp, nSt = g0.staves.length;
  // Lage der Systeme in der neuen Zeile: größte Abstände aller beteiligten Zeilen
  const pv = vLimits(g0, g0.left, g0.pre);
  let above = g0.staves[0].top - pv.top, below = pv.bot - g0.staves[nSt - 1].bottom;
  const gaps = new Array(nSt).fill(0);
  for (const m of ms) {
    const st = m.g.staves;
    above = Math.max(above, st[0].top - m.top);
    below = Math.max(below, m.bot - st[st.length - 1].bottom);
    for (let j = 1; j < nSt; j++) gaps[j] = Math.max(gaps[j], st[j].top - st[j - 1].top);
  }
  const T = [Math.ceil(above)];
  for (let j = 1; j < nSt; j++) T.push(T[j - 1] + gaps[j]);
  const staffH = g0.staves[nSt - 1].bottom - g0.staves[nSt - 1].top;
  const height = Math.ceil(T[nSt - 1] + staffH + below);

  // mehrere Systeme: vorne Klammer und durchgehender Anfangsstrich (sonst liest die Scanner-App sie als getrennte Zeilen)
  const BR = nSt > 1 ? Math.round(1.4 * sp) : 0;
  const preW = BR + g0.pre - g0.left;
  const sumW = ms.reduce((a, m) => a + m.x1 - m.x0, 0);
  const k = Math.max(0.85, Math.min(1.35, (TW - preW - PAD * ms.length) / sumW));
  const c = document.createElement('canvas');
  c.width = Math.ceil(TW); c.height = height;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  ctx.imageSmoothingQuality = 'high';

  // Ausschnitt einer Zeile systemweise an die neue Lage legen
  const blit = (g, sx0, sx1, dx, kx, lim) => {
    const st = g.staves;
    for (let j = 0; j < st.length && j < nSt; j++) {
      const s0 = j === 0 ? lim.top : (st[j - 1].bottom + st[j].top) / 2;
      const s1 = j === st.length - 1 ? lim.bot : (st[j].bottom + st[j + 1].top) / 2;
      const dy = T[j] + (s0 - st[j].top);
      ctx.drawImage(g.pd.canvas, sx0, s0, sx1 - sx0, s1 - s0, dx, dy, (sx1 - sx0) * kx, s1 - s0);
    }
  };
  // Notenlinien und Taktstrich in den Fugen
  const lineYs = g0.staves.map((st, j) => st.lines.map((y) => T[j] + (y - st.top)));
  const lw = g0.lineW;
  const staffLines = (xa, xb) => {
    ctx.fillStyle = '#000';
    for (const ys of lineYs) for (const y of ys) ctx.fillRect(xa, y - lw / 2, xb - xa, lw);
  };
  const sysTop = lineYs[0][0], sysBot = lineYs[nSt - 1][lineYs[nSt - 1].length - 1];
  // Taktstriche durch das ganze System (auch über die Lücke zwischen den Notenzeilen)
  const barline = (x, w = Math.max(2, lw * 1.6)) => {
    ctx.fillStyle = '#000';
    ctx.fillRect(x - w / 2, sysTop - lw / 2, w, sysBot - sysTop + lw);
  };

  blit(g0, g0.left, g0.pre, BR, 1, pv);
  if (BR) {
    barline(BR + lw, Math.max(2, lw * 1.6));
    // eckige Klammer mit kleinen Haken
    ctx.fillStyle = '#000';
    const bx = Math.round(0.2 * sp), bw = Math.max(3, Math.round(0.45 * sp));
    ctx.fillRect(bx, sysTop - 0.5 * sp, bw, sysBot - sysTop + sp);
    ctx.lineWidth = Math.max(2, lw * 1.4); ctx.strokeStyle = '#000';
    ctx.beginPath();
    ctx.moveTo(bx, sysTop - 0.5 * sp); ctx.quadraticCurveTo(bx + 0.6 * sp, sysTop - 0.5 * sp, bx + 1.1 * sp, sysTop - 1.0 * sp);
    ctx.moveTo(bx, sysBot + 0.5 * sp); ctx.quadraticCurveTo(bx + 0.6 * sp, sysBot + 0.5 * sp, bx + 1.1 * sp, sysBot + 1.0 * sp);
    ctx.stroke();
  }
  let x = preW;
  ms.forEach((m, i) => {
    const w = (m.x1 - m.x0) * k;
    blit(m.g, m.x0, m.x1, x, k, m);
    x += w;
    // folgt der nächste Takt auch im Original direkt (einfacher Taktstrich): Originalstreifen übernehmen,
    // damit Haltebögen über den Taktstrich ganz bleiben
    const n = ms[i + 1];
    if (n && n.g === m.g && n.x0 > m.x1 && n.x0 - m.x1 < 1.6 * m.g.sp) {
      const lim = { top: Math.min(m.top, n.top), bot: Math.max(m.bot, n.bot) };
      blit(m.g, m.x1, n.x0, x, 1, lim);
      x += n.x0 - m.x1;
      return;
    }
    staffLines(x - 1, x + PAD);
    if (i === ms.length - 1 && final) {
      barline(x + PAD * 0.45, Math.max(2, lw * 1.6));
      barline(x + PAD * 0.45 + 0.6 * sp, 0.5 * sp);
      x += PAD * 0.45 + 0.85 * sp;
      return;
    }
    barline(x + PAD / 2);
    x += PAD;
  });
  // kürzere Zeile (zu wenig Takte): dort enden
  const used = Math.min(c.width, Math.ceil(x + (final ? 0 : -PAD / 2 + lw)));
  return { canvas: c, width: used, sp };
}

// ---------- Gesamt ----------

// items: [{range, book, title}] → { pages: [canvas], measures, map }
export async function buildScannerPages(items, onProgress) {
  const sections = [];
  let total = 0;
  measuresOfRange.marks = 0;
  for (const it of items) {
    const cache = new Map();
    const ms = await measuresOfRange(it.range, it.book, cache, (p) => onProgress && onProgress(`Seite ${p} wird vorbereitet …`));
    sections.push({ title: it.title, ms });
    total += ms.length;
  }
  if (!total) return { pages: [], measures: 0 };

  const all = sections.flatMap((s) => s.ms);
  const sp = median(all.map((m) => m.g.sp));
  const TW = Math.min(PAGE_W - 2 * MARGIN, median(all.map((m) => m.g.right - m.g.left)));
  const PAD = 1.2 * sp;
  const gapY = Math.round(0.8 * sp);

  const pages = [];
  let page = null, ctx = null, y = 0;
  const newPage = () => {
    page = document.createElement('canvas');
    page.width = PAGE_W; page.height = PAGE_H;
    ctx = page.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, PAGE_W, PAGE_H);
    pages.push(page);
    y = MARGIN;
  };
  const xOff = Math.round((PAGE_W - TW) / 2);
  for (const sec of sections) {
    if (!sec.ms.length) continue;
    newPage();                                         // jedes Stück auf einer neuen Seite
    if (sec.title) {
      ctx.fillStyle = '#000';
      ctx.font = `bold ${Math.round(2.4 * sp)}px Georgia, 'Times New Roman', serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      ctx.fillText(sec.title, PAGE_W / 2, y);
      y += Math.round(3.6 * sp);
    }
    // Zeilen mit anderer Systemzahl (z. B. ein- statt zweizeilig) nicht mischen
    const runs = [];
    for (const m of sec.ms) {
      const last = runs[runs.length - 1];
      if (last && last[0].g.staves.length === m.g.staves.length) last.push(m); else runs.push([m]);
    }
    runs.forEach((run, ri) => {
      const lines = breakLines(run, TW, PAD);
      lines.forEach((ms, li) => {
        const isFinal = ri === runs.length - 1 && li === lines.length - 1;
        const ln = drawLine(ms, TW, PAD, isFinal);
        if (y + ln.canvas.height > PAGE_H - MARGIN * 0.6 && y > MARGIN + 1) newPage();
        ctx.drawImage(ln.canvas, 0, 0, ln.width, ln.canvas.height, xOff, y, ln.width, ln.canvas.height);
        y += ln.canvas.height + gapY;
      });
    });
  }
  // Zuordnung neuer Takt → Originalstelle (Seite, Zeile, x von–bis auf der geraden Seite)
  const map = all.map((m) => ({ page: m.g.pd.page, bi: m.g.bi, x0: +(m.x0 / m.g.pd.W).toFixed(4), x1: +(m.x1 / m.g.pd.W).toFixed(4) }));
  return { pages, measures: total, map, marks: measuresOfRange.marks };
}

// Seitenbild → Graustufen für grayPagesToPdf
export function canvasToGray(c) {
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  const g = new Uint8Array(c.width * c.height);
  for (let i = 0, j = 0; j < g.length; i += 4, j++) g[j] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
  return { w: c.width, h: c.height, g };
}
