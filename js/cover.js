// Weiße Abdeckflächen als rechtwinklige Vielecke.
// Sich überschneidende Rechtecke werden zu einer Fläche vereinigt; jede Ecke lässt sich verschieben.
// Koordinaten: x Anteil der Seitenbreite, y Anteil der Seitenhöhe. poly = [[x, y], …] (abwechselnd waagerechte/senkrechte Kanten)

export const rectPoly = (x0, y0, x1, y1) => {
  const a = Math.min(x0, x1), b = Math.max(x0, x1), c = Math.min(y0, y1), d = Math.max(y0, y1);
  return [[a, c], [b, c], [b, d], [a, d]];
};

// Fläche einer Notiz als Vieleck (alte Rechteck-Notizen werden umgerechnet)
export function polyOf(n) {
  if (n.type === 'cover') return n.poly;
  if (n.type === 'rect') return rectPoly(n.x, n.y, n.x + n.w, n.y + n.h);
  return null;
}

export function pointInPoly([px, py], poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// Raster aus allen vorkommenden x/y-Werten; Zelle gefüllt, wenn ihre Mitte in einer Fläche liegt
function grid(polys) {
  const xs = [...new Set(polys.flat().map((p) => p[0]))].sort((a, b) => a - b);
  const ys = [...new Set(polys.flat().map((p) => p[1]))].sort((a, b) => a - b);
  const cell = (i, j, list) => {
    const c = [(xs[i] + xs[i + 1]) / 2, (ys[j] + ys[j + 1]) / 2];
    return list.some((p) => pointInPoly(c, p));
  };
  return { xs, ys, cell };
}

// Überschneiden sich zwei Flächen (echte gemeinsame Fläche, nicht nur Berührung)?
export function overlaps(a, b) {
  const { xs, ys, cell } = grid([a, b]);
  for (let i = 0; i + 1 < xs.length; i++)
    for (let j = 0; j + 1 < ys.length; j++)
      if (cell(i, j, [a]) && cell(i, j, [b])) return true;
  return false;
}

// Vereinigung mehrerer rechtwinkliger Flächen → Umriss (äußerer Rand; Löcher werden mit abgedeckt)
export function union(polys) {
  const { xs, ys, cell } = grid(polys);
  const nx = xs.length - 1, ny = ys.length - 1;
  const filled = [];
  for (let i = 0; i < nx; i++) { filled[i] = []; for (let j = 0; j < ny; j++) filled[i][j] = cell(i, j, polys); }
  const f = (i, j) => i >= 0 && j >= 0 && i < nx && j < ny && filled[i][j];
  // Randkanten so gerichtet, dass die Fläche rechts liegt (Bildschirm-Koordinaten, y nach unten)
  const edges = new Map();   // Start "i,j" → [Ziel …]
  const add = (a, b) => { const k = a.join(','); if (!edges.has(k)) edges.set(k, []); edges.get(k).push(b); };
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
    if (!f(i, j)) continue;
    if (!f(i, j - 1)) add([i, j], [i + 1, j]);           // oben: nach rechts
    if (!f(i + 1, j)) add([i + 1, j], [i + 1, j + 1]);   // rechts: nach unten
    if (!f(i, j + 1)) add([i + 1, j + 1], [i, j + 1]);   // unten: nach links
    if (!f(i - 1, j)) add([i, j + 1], [i, j]);           // links: nach oben
  }
  // Schleifen verfolgen, die größte ist der äußere Rand
  const loops = [];
  while (edges.size) {
    const [k0] = edges.keys();
    let cur = k0.split(',').map(Number);
    const loop = [];
    for (let guard = 0; guard < 100000; guard++) {
      const k = cur.join(',');
      const nexts = edges.get(k);
      if (!nexts) break;
      const nxt = nexts.shift();
      if (!nexts.length) edges.delete(k);
      loop.push(cur);
      cur = nxt;
      if (cur.join(',') === k0) break;
    }
    loops.push(loop);
  }
  const area = (l) => Math.abs(l.reduce((s, p, i) => {
    const q = l[(i + 1) % l.length];
    return s + (xs[p[0]] * ys[q[1]] - xs[q[0]] * ys[p[1]]);
  }, 0));
  loops.sort((a, b) => area(b) - area(a));
  return simplify(loops[0].map(([i, j]) => [xs[i], ys[j]]));
}

// Punkte auf geraden Strecken entfernen
function simplify(poly) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[(i - 1 + poly.length) % poly.length], b = poly[i], c = poly[(i + 1) % poly.length];
    const collinear = (a[0] === b[0] && b[0] === c[0]) || (a[1] === b[1] && b[1] === c[1]);
    if (!collinear) out.push(b);
  }
  return out;
}

// Ecke k verschieben; die Nachbarecken gehen mit, damit alle Kanten waagerecht/senkrecht bleiben
export function moveVertex(poly, k, x, y) {
  const n = poly.length;
  const p = poly.map((q) => [...q]);
  const prev = (k - 1 + n) % n, next = (k + 1) % n;
  const [ox, oy] = p[k];
  for (const nb of [prev, next]) {
    if (p[nb][1] === oy && p[nb][0] !== ox) p[nb][1] = y;        // waagerechte Kante
    else if (p[nb][0] === ox) p[nb][0] = x;                        // senkrechte Kante
  }
  p[k] = [x, y];
  return p;
}

export function bbox(poly) {
  const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}
