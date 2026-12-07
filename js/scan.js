// Noten abfotografieren: Foto → Ecken (automatisch, verschiebbar) → entzerrt (Trapezkorrektur)
// → Schwarz-weiß → mehrere Seiten → Stückanfänge mit Nummer und Titel → als Heft speichern.
// Alles läuft auf dem Gerät, ohne Internet.
import { el, toast, dialog, promptText, keypad, nextNum } from './ui.js';
import { grayPagesToPdf } from './export.js';

const OUT_W = 2000;          // Breite der fertigen Seite in Pixeln (≈ 240 dpi bei A4)
const PHOTO_MAX = 4000;      // größere Fotos werden auf diese Kantenlänge verkleinert
const THUMB_W = 220;

// ---------- Bildverarbeitung ----------

// Datei → Leinwand (Ausrichtung aus den Kameradaten wird vom Browser berücksichtigt)
async function loadPhoto(file) {
  const bmp = await createImageBitmap(file);
  const s = Math.min(1, PHOTO_MAX / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close && bmp.close();
  return c;
}

function toGray(canvas) {
  const { width: w, height: h } = canvas;
  const d = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  const g = new Uint8Array(w * h);
  for (let i = 0, j = 0; j < g.length; i += 4, j++) g[j] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
  return { w, h, g };
}

function otsu(g) {
  const hist = new Float64Array(256);
  for (let i = 0; i < g.length; i++) hist[g[i]]++;
  let sum = 0; for (let t = 0; t < 256; t++) sum += t * hist[t];
  let sumB = 0, wB = 0, best = 0, thr = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t]; if (!wB) continue;
    const wF = g.length - wB; if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const v = wB * wF * (mB - mF) * (mB - mF);
    if (v > best) { best = v; thr = t; }
  }
  return thr;
}

// Papier im Foto finden: größte helle Fläche, Ecken = äußerste Punkte in den Diagonalrichtungen
export function detectQuad(canvas) {
  const W = canvas.width, H = canvas.height;
  const s = 400 / Math.max(W, H);
  const sw = Math.max(8, Math.round(W * s)), sh = Math.max(8, Math.round(H * s));
  const small = document.createElement('canvas');
  small.width = sw; small.height = sh;
  const sctx = small.getContext('2d', { willReadFrequently: true });
  sctx.filter = 'blur(2px)';
  sctx.drawImage(canvas, 0, 0, sw, sh);
  const { g } = toGray(small);
  const thr = otsu(g);
  const n = sw * sh, lab = new Int32Array(n).fill(-1);
  let bestArea = 0, bestId = -1, id = 0;
  const stack = new Int32Array(n);
  for (let p = 0; p < n; p++) {
    if (lab[p] !== -1 || g[p] <= thr) continue;
    let top = 0, area = 0; stack[top++] = p; lab[p] = id;
    while (top) {
      const q = stack[--top]; area++;
      const x = q % sw, y = (q / sw) | 0;
      const nb = [x > 0 ? q - 1 : -1, x < sw - 1 ? q + 1 : -1, y > 0 ? q - sw : -1, y < sh - 1 ? q + sw : -1];
      for (const r of nb) if (r >= 0 && lab[r] === -1 && g[r] > thr) { lab[r] = id; stack[top++] = r; }
    }
    if (area > bestArea) { bestArea = area; bestId = id; }
    id++;
  }
  const inset = (f) => [[W * f, H * f], [W * (1 - f), H * f], [W * (1 - f), H * (1 - f)], [W * f, H * (1 - f)]];
  if (bestId < 0 || bestArea < n * 0.12) return inset(0.04);
  let tl = [0, 0, Infinity], tr = [0, 0, -Infinity], br = [0, 0, -Infinity], bl = [0, 0, Infinity];
  for (let p = 0; p < n; p++) {
    if (lab[p] !== bestId) continue;
    const x = p % sw, y = (p / sw) | 0;
    if (x + y < tl[2]) tl = [x, y, x + y];
    if (x + y > br[2]) br = [x, y, x + y];
    if (x - y > tr[2]) tr = [x, y, x - y];
    if (x - y < bl[2]) bl = [x, y, x - y];
  }
  return [tl, tr, br, bl].map(([x, y]) => [(x + 0.5) / s, (y + 0.5) / s]);
}

// Homographie: Zielrechteck (0,0)-(w,h) → Viereck im Foto
function homography(quad, w, h) {
  const dst = [[0, 0], [w, 0], [w, h], [0, h]];
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [u, v] = dst[i], [x, y] = quad[i];
    A.push([u, v, 1, 0, 0, 0, -u * x, -v * x]); b.push(x);
    A.push([0, 0, 0, u, v, 1, -u * y, -v * y]); b.push(y);
  }
  // Gauß-Elimination
  for (let c = 0; c < 8; c++) {
    let piv = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
    [A[c], A[piv]] = [A[piv], A[c]]; [b[c], b[piv]] = [b[piv], b[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let k = c; k < 8; k++) A[r][k] -= f * A[c][k];
      b[r] -= f * b[c];
    }
  }
  return b.map((v, i) => v / A[i][i]);
}

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// Seitenverhältnis aus den Kantenlängen schätzen; nahe A4 → genau A4
function aspectOf(quad) {
  const wq = (dist(quad[0], quad[1]) + dist(quad[3], quad[2])) / 2;
  const hq = (dist(quad[0], quad[3]) + dist(quad[1], quad[2])) / 2;
  let a = hq / Math.max(1, wq);
  for (const std of [Math.SQRT2, 1 / Math.SQRT2]) if (Math.abs(a / std - 1) < 0.1) a = std;
  return a;
}

// Entzerren (Graustufen, bilinear)
function warp(gray, quad, outW, outH) {
  const [a, b, c, d, e, f, g, h] = homography(quad, outW, outH);
  const out = new Uint8Array(outW * outH);
  const { w, h: H, g: src } = gray;
  for (let v = 0; v < outH; v++) {
    for (let u = 0; u < outW; u++) {
      const den = g * u + h * v + 1;
      const x = (a * u + b * v + c) / den, y = (d * u + e * v + f) / den;
      const x0 = Math.floor(x), y0 = Math.floor(y);
      let val = 255;
      if (x0 >= 0 && y0 >= 0 && x0 < w - 1 && y0 < H - 1) {
        const fx = x - x0, fy = y - y0, i = y0 * w + x0;
        val = (src[i] * (1 - fx) + src[i + 1] * fx) * (1 - fy) + (src[i + w] * (1 - fx) + src[i + w + 1] * fx) * fy;
      }
      out[v * outW + u] = val;
    }
  }
  return out;
}

// Hintergrund ausgleichen: lokaler heller Mittelwert (Integralbild) → Papier wird weiß.
// bw: Schwarz-weiß (Schwelle relativ zum Hintergrund), sonst aufgehellte Graustufen
export function clean(g, w, h, bw = true) {
  const r = Math.max(8, Math.round(w / 40));
  const I = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) { row += g[y * w + x]; I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + row; }
  }
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      const s = I[y1 * (w + 1) + x1] - I[y0 * (w + 1) + x1] - I[y1 * (w + 1) + x0] + I[y0 * (w + 1) + x0];
      const mean = s / ((x1 - x0) * (y1 - y0));
      // Hintergrund etwas heller als der Mittelwert (Tinte zieht den Mittelwert herunter)
      const bg = Math.min(255, mean * 1.08 + 4);
      const v = g[y * w + x];
      if (bw) out[y * w + x] = v < bg * 0.78 && v < 200 ? 0 : 255;
      else out[y * w + x] = Math.max(0, Math.min(255, Math.round(((v / Math.max(1, bg)) ** 1.6) * 255)));
    }
  }
  return out;
}

function rotate90(g, w, h) {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[x * h + (h - 1 - y)] = g[y * w + x];
  return out;
}

function grayToCanvas(g, w, h, maxW = w) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(w, h);
  for (let i = 0, j = 0; j < g.length; i += 4, j++) { img.data[i] = img.data[i + 1] = img.data[i + 2] = g[j]; img.data[i + 3] = 255; }
  ctx.putImageData(img, 0, 0);
  if (maxW >= w) return c;
  const t = document.createElement('canvas');
  t.width = maxW; t.height = Math.round(h * maxW / w);
  t.getContext('2d').drawImage(c, 0, 0, t.width, t.height);
  return t;
}

// Seite aus Foto und Ecken neu berechnen
async function processPage(pg, bw) {
  const photo = await loadPhoto(pg.file);
  if (!pg.quad) pg.quad = detectQuad(photo);
  const aspect = aspectOf(pg.quad);
  let w = OUT_W, h = Math.round(OUT_W * aspect);
  if (aspect < 1) { h = Math.round(OUT_W / Math.SQRT2); w = Math.round(h / aspect); }   // Querformat: Höhe begrenzen
  let g = clean(warp(toGray(photo), pg.quad, w, h), w, h, bw);
  for (let k = 0; k < (pg.rot || 0); k++) { g = rotate90(g, w, h); [w, h] = [h, w]; }
  pg.out = { w, h, g };
  pg.thumb = grayToCanvas(g, w, h, Math.round(THUMB_W * (window.devicePixelRatio || 1)));
}

// ---------- Ecken einstellen ----------
function editCorners(photo, quad) {
  return new Promise((resolve) => {
    const dpr = window.devicePixelRatio || 1;
    const cv = el('canvas', { class: 'sc-canvas' });
    const root = el('div', { class: 'sc-corners' },
      el('div', { class: 'sc-bar' },
        el('span', { class: 'sc-title' }, 'Ecken an die Blattecken ziehen'),
        el('button', { class: 'btn', onclick: () => { q = detectQuad(photo); paint(); } }, 'Erkennen'),
        el('button', { class: 'btn', onclick: () => { const W = photo.width, H = photo.height; q = [[0, 0], [W, 0], [W, H], [0, H]]; paint(); } }, 'Ganzes Foto'),
        el('button', { class: 'btn', onclick: () => done(null) }, 'Abbrechen'),
        el('button', { class: 'btn primary', onclick: () => done(q) }, 'Übernehmen')),
      el('div', { class: 'sc-stage' }, cv));
    document.body.append(root);
    let q = quad.map((p) => [...p]), scale = 1, offX = 0, offY = 0, drag = -1, finger = null;
    const stage = root.querySelector('.sc-stage');
    const layout = () => {
      const bw = stage.clientWidth, bh = stage.clientHeight;
      scale = Math.min(bw / photo.width, bh / photo.height) * 0.94;
      cv.width = Math.round(bw * dpr); cv.height = Math.round(bh * dpr);
      cv.style.width = bw + 'px'; cv.style.height = bh + 'px';
      offX = (bw - photo.width * scale) / 2; offY = (bh - photo.height * scale) / 2;
      paint();
    };
    const toScr = ([x, y]) => [(offX + x * scale) * dpr, (offY + y * scale) * dpr];
    const paint = () => {
      const ctx = cv.getContext('2d');
      ctx.fillStyle = '#222'; ctx.fillRect(0, 0, cv.width, cv.height);
      ctx.drawImage(photo, offX * dpr, offY * dpr, photo.width * scale * dpr, photo.height * scale * dpr);
      const pts = q.map(toScr);
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      ctx.beginPath(); ctx.rect(0, 0, cv.width, cv.height);
      ctx.moveTo(...pts[0]); for (const p of [pts[3], pts[2], pts[1]]) ctx.lineTo(...p); ctx.closePath();
      ctx.fill('evenodd');
      ctx.strokeStyle = '#ff7300'; ctx.lineWidth = 3 * dpr;
      ctx.beginPath(); ctx.moveTo(...pts[0]); for (const p of pts.slice(1)) ctx.lineTo(...p); ctx.closePath(); ctx.stroke();
      for (const [x, y] of pts) {
        ctx.beginPath(); ctx.arc(x, y, 16 * dpr, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255,115,0,0.25)'; ctx.fill(); ctx.lineWidth = 3 * dpr; ctx.stroke();
      }
      // Lupe beim Ziehen (über dem Finger)
      if (drag >= 0 && finger) {
        const R = 70 * dpr, Z = 3;
        const [cx, cy] = pts[drag];
        const lx = Math.min(cv.width - R - 4, Math.max(R + 4, cx)), ly = cy - R - 50 * dpr < R ? cy + R + 50 * dpr : cy - R - 50 * dpr;
        ctx.save();
        ctx.beginPath(); ctx.arc(lx, ly, R, 0, Math.PI * 2); ctx.clip();
        ctx.fillStyle = '#222'; ctx.fillRect(lx - R, ly - R, 2 * R, 2 * R);
        const [px, py] = q[drag];
        const s = scale * dpr * Z;
        ctx.drawImage(photo, lx - px * s, ly - py * s, photo.width * s, photo.height * s);
        ctx.strokeStyle = '#ff7300'; ctx.lineWidth = 2 * dpr;
        ctx.beginPath(); ctx.moveTo(lx - 14 * dpr, ly); ctx.lineTo(lx + 14 * dpr, ly); ctx.moveTo(lx, ly - 14 * dpr); ctx.lineTo(lx, ly + 14 * dpr); ctx.stroke();
        ctx.restore();
        ctx.beginPath(); ctx.arc(lx, ly, R, 0, Math.PI * 2); ctx.strokeStyle = '#fff'; ctx.lineWidth = 3 * dpr; ctx.stroke();
      }
    };
    const fromEvent = (e) => {
      const r = cv.getBoundingClientRect();
      return [(e.clientX - r.left - offX) / scale, (e.clientY - r.top - offY) / scale];
    };
    let grab = [0, 0];
    cv.addEventListener('pointerdown', (e) => {
      const p = fromEvent(e);
      let best = -1, bd = 60 / scale;
      q.forEach((c, i) => { const d = dist(c, p); if (d < bd) { bd = d; best = i; } });
      if (best < 0) return;
      drag = best; finger = p; grab = [q[best][0] - p[0], q[best][1] - p[1]];
      cv.setPointerCapture(e.pointerId);
      paint();
    });
    cv.addEventListener('pointermove', (e) => {
      if (drag < 0) return;
      const p = fromEvent(e);
      finger = p;
      q[drag] = [Math.max(0, Math.min(photo.width, p[0] + grab[0])), Math.max(0, Math.min(photo.height, p[1] + grab[1]))];
      paint();
    });
    const up = () => { drag = -1; finger = null; paint(); };
    cv.addEventListener('pointerup', up);
    cv.addEventListener('pointercancel', up);
    const ro = new ResizeObserver(layout); ro.observe(stage);
    const done = (v) => { ro.disconnect(); root.remove(); resolve(v); };
  });
}

// ---------- Stückanfang auf einer Seite setzen ----------
async function pickStart(pg, suggestion) {
  const dpr = window.devicePixelRatio || 1;
  const cssW = Math.min(460, window.innerWidth - 80);
  const img = grayToCanvas(pg.out.g, pg.out.w, pg.out.h, Math.round(cssW * dpr));
  const cv = el('canvas', { class: 'pm-split' });
  cv.width = img.width; cv.height = img.height; cv.style.width = cssW + 'px';
  let y = null;
  const paint = () => {
    const c = cv.getContext('2d');
    c.drawImage(img, 0, 0);
    for (const s of pg.starts) {
      const yy = s.y * cv.height;
      c.fillStyle = 'rgba(0,110,200,0.8)'; c.fillRect(0, yy - 1.5 * dpr, cv.width, 3 * dpr);
    }
    if (y != null) { c.fillStyle = '#d32f2f'; c.fillRect(0, y * cv.height - 2 * dpr, cv.width, 4 * dpr); }
  };
  cv.addEventListener('pointerdown', (e) => { const r = cv.getBoundingClientRect(); y = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)); paint(); });
  paint();
  const ok = await dialog({
    title: 'Stückanfang',
    body: el('div', {}, el('p', {}, 'Oberhalb des Titels antippen (rote Linie). Alles darunter gehört zum neuen Stück; das vorige endet hier.'), el('div', { class: 'pm-splitbox' }, cv)),
    buttons: [{ label: 'Abbrechen', value: false }, { label: 'Weiter', value: true, primary: true }],
  });
  if (!ok) return null;
  if (y == null) y = 0;
  const num = await keypad('Nummer des Stücks', suggestion, 'z. B. Nummer im Programm oder Liednummer', 'Weiter');
  if (num == null) return null;
  const title = await promptText('Titel des Stücks', '', 'z. B. Bluesiana');
  if (title == null) return null;
  return { y: Math.round(Math.max(0, y - 0.005) * 10000) / 10000, num: num || suggestion, title: title.trim() };
}

// ---------- Hauptansicht ----------
export function openScanner({ save }) {
  const pages = [];
  let bw = true;
  const grid = el('div', { class: 'pm-grid' });
  const countEl = el('span', { class: 'meta' });
  const camInput = el('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true });
  const galInput = el('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true });
  const bwBox = el('input', { type: 'checkbox', checked: true, onchange: async (e) => { bw = e.target.checked; await reprocessAll(); } });
  const root = el('div', { class: 'pm sc' },
    el('header', { class: 'pm-head' },
      el('h2', {}, 'Noten fotografieren'),
      countEl,
      el('div', { class: 'pm-acts' },
        el('button', { class: 'btn', onclick: () => close() }, 'Abbrechen'),
        el('button', { class: 'btn primary', onclick: () => finish() }, 'Als Heft speichern'))),
    el('div', { class: 'row sc-row' },
      el('button', { class: 'btn primary big', onclick: () => camInput.click() }, '📷 Foto aufnehmen'),
      el('button', { class: 'btn', onclick: () => galInput.click() }, '🖼 Aus der Galerie'),
      el('label', { class: 'check' }, bwBox, 'Schwarz-weiß')),
    el('p', { class: 'pm-hint' }, 'Tipp: Blatt flach auf einen dunkleren Tisch legen, gutes Licht, ohne Schatten von oben fotografieren. ✎ Ecken nachziehen · ⟳ drehen · ◀ ▶ verschieben · ♪ Stückanfang mit Nummer und Titel · ✕ entfernen.'),
    grid, camInput, galInput);
  document.body.append(root);
  document.body.classList.add('pm-open');
  const close = () => { root.remove(); document.body.classList.remove('pm-open'); };

  const busy = (msg) => toast(msg, 1500);

  const addFiles = async (files) => {
    for (const file of files) {
      const pg = { file, rot: 0, starts: [] };
      busy('Foto wird bearbeitet …');
      try {
        const photo = await loadPhoto(file);
        const q = await editCorners(photo, detectQuad(photo));
        if (!q) continue;
        pg.quad = q;
        await processPage(pg, bw);
        pages.push(pg);
        draw();
      } catch (e) { console.error(e); toast('Foto konnte nicht gelesen werden: ' + e.message, 4000); }
    }
  };
  camInput.onchange = async () => { const f = [...camInput.files]; camInput.value = ''; await addFiles(f); };
  galInput.onchange = async () => { const f = [...galInput.files]; galInput.value = ''; await addFiles(f); };

  const reprocessAll = async () => {
    for (let i = 0; i < pages.length; i++) { busy(`Seite ${i + 1}/${pages.length} …`); await processPage(pages[i], bw); }
    draw();
  };

  const suggestNum = (i) => {
    let last = null;
    for (let k = 0; k <= i; k++) for (const s of pages[k].starts) last = s.num;
    return last ? nextNum(last) : '1';
  };

  const draw = () => {
    countEl.textContent = pages.length ? `${pages.length} Seite${pages.length > 1 ? 'n' : ''}` : 'noch keine Seiten';
    grid.replaceChildren(...pages.map((pg, i) => tile(pg, i)));
    if (!pages.length) grid.append(el('p', { class: 'empty' }, 'Tippe auf „📷 Foto aufnehmen“. Nach jedem Foto die Ecken prüfen – dann das nächste Blatt.'));
  };

  const tile = (pg, i) => {
    const thumb = el('canvas', { class: 'pm-thumb' });
    thumb.width = pg.thumb.width; thumb.height = pg.thumb.height;
    const tctx = thumb.getContext('2d');
    tctx.drawImage(pg.thumb, 0, 0);
    for (const s of pg.starts) {
      tctx.fillStyle = 'rgba(0,110,200,0.85)'; tctx.fillRect(0, s.y * thumb.height - 2, thumb.width, 4);
    }
    const act = (sym, title, fn, dis) => el('button', { class: 'btn small', title, disabled: !!dis, onclick: fn }, sym);
    return el('div', { class: 'pm-tile' },
      el('div', { class: 'pm-thumbbox' }, thumb),
      el('div', { class: 'pm-label' }, `${i + 1}. Seite`),
      ...pg.starts.map((s, k) => el('div', { class: 'sc-piece' }, `♪ Nr. ${s.num}${s.title ? ' – ' + s.title : ''} `,
        el('button', { class: 'btn small', title: 'Stückanfang entfernen', onclick: () => { pg.starts.splice(k, 1); draw(); } }, '✕'))),
      el('div', { class: 'pm-btns' },
        act('◀', 'nach vorne', () => { [pages[i - 1], pages[i]] = [pages[i], pages[i - 1]]; draw(); }, i === 0),
        act('▶', 'nach hinten', () => { [pages[i + 1], pages[i]] = [pages[i], pages[i + 1]]; draw(); }, i === pages.length - 1),
        act('✎', 'Ecken nachziehen', async () => {
          const photo = await loadPhoto(pg.file);
          const q = await editCorners(photo, pg.quad);
          if (q) { pg.quad = q; await processPage(pg, bw); draw(); }
        }),
        act('⟳', 'drehen', async () => { pg.rot = ((pg.rot || 0) + 1) % 4; await processPage(pg, bw); draw(); }),
        act('♪', 'Stückanfang eintragen', async () => {
          const s = await pickStart(pg, suggestNum(i));
          if (s) { pg.starts.push(s); pg.starts.sort((a, b) => a.y - b.y); draw(); }
        }),
        act('✕', 'Seite entfernen', () => { pages.splice(i, 1); draw(); })));
  };

  const finish = async () => {
    if (!pages.length) { toast('Noch keine Seiten fotografiert.'); return; }
    const first = pages.flatMap((p) => p.starts)[0];
    const name = await promptText('Name des Hefts', first && first.title ? first.title : 'Fotografierte Noten');
    if (!name) return;
    toast('Heft wird erstellt …', 2500);
    try {
      const blob = await grayPagesToPdf(pages.map((p) => p.out));
      const entries = [];
      pages.forEach((p, i) => { for (const s of p.starts) entries.push({ num: String(s.num), page: i + 1, y: s.y, ...(s.title ? { title: s.title } : {}) }); });
      close();
      await save(blob, name, entries);
    } catch (e) {
      console.error(e);
      toast('Speichern fehlgeschlagen: ' + e.message, 4000);
    }
  };

  draw();
}
