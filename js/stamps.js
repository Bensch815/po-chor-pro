// Notenstempel: einfache, selbst gezeichnete Notenzeichen (keine Schriftdatei nötig).
// Alle Maße in Linienabständen (sp); Ursprung = Mitte des Notenkopfs bzw. des Zeichens.

export const STAMPS = [
  { id: 'q', label: 'Viertel', head: true },
  { id: 'h', label: 'Halbe', head: true },
  { id: 'w', label: 'Ganze', head: true },
  { id: 'e', label: 'Achtel', head: true },
  { id: 'head', label: 'Notenkopf', head: true },
  { id: 'dot', label: 'Punkt', snap: true },
  { id: 'sharp', label: 'Kreuz', snap: true },
  { id: 'flat', label: 'B', snap: true },
  { id: 'nat', label: 'Auflöser', snap: true },
  { id: 'rq', label: 'Viertelpause' },
  { id: 're', label: 'Achtelpause' },
  { id: 'rh', label: 'Halbe Pause', snap: true },
  { id: 'rw', label: 'Ganze Pause', snap: true },
  { id: 'acc', label: 'Akzent' },
  { id: 'ferm', label: 'Fermate' },
  { id: 'breath', label: 'Atemzeichen' },
  { id: 'pp', label: 'pp', text: true },
  { id: 'p', label: 'p', text: true },
  { id: 'mp', label: 'mp', text: true },
  { id: 'mf', label: 'mf', text: true },
  { id: 'f', label: 'f', text: true },
  { id: 'ff', label: 'ff', text: true },
];
export const stampInfo = (id) => STAMPS.find((s) => s.id === id) || STAMPS[0];

// Zeichen an (x, y) mit Linienabstand sp (Pixel) zeichnen. opts.down: Notenhals nach unten.
export function drawStamp(ctx, id, x, y, sp, opts = {}) {
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = ctx.strokeStyle = opts.color || '#111';
  ctx.lineCap = 'butt';
  const down = !!opts.down;
  const line = (w, ...pts) => {
    ctx.lineWidth = w * sp;
    ctx.beginPath();
    pts.forEach(([px, py], i) => (i ? ctx.lineTo(px * sp, py * sp) : ctx.moveTo(px * sp, py * sp)));
    ctx.stroke();
  };
  switch (id) {
    case 'head': case 'q': head(ctx, sp, 'black'); break;
    case 'h': head(ctx, sp, 'half'); break;
    case 'w': head(ctx, sp, 'whole'); break;
    case 'e': head(ctx, sp, 'black'); break;
  }
  if (id === 'q' || id === 'h' || id === 'e') {
    const sx = down ? -0.6 : 0.6;
    const y1 = down ? 3.4 : -3.4;
    line(0.12, [sx, down ? 0.15 : -0.15], [sx, y1]);
    if (id === 'e') {
      const d = down ? -1 : 1;  // Fähnchen zeigt vom Hals weg nach rechts, Richtung Notenkopf
      ctx.beginPath();
      ctx.moveTo(sx * sp, y1 * sp);
      ctx.bezierCurveTo((sx + 0.1) * sp, (y1 + 1.0 * d) * sp, (sx + 1.3) * sp, (y1 + 1.5 * d) * sp, (sx + 0.85) * sp, (y1 + 2.9 * d) * sp);
      ctx.bezierCurveTo((sx + 1.0) * sp, (y1 + 1.9 * d) * sp, (sx + 0.4) * sp, (y1 + 1.5 * d) * sp, sx * sp, (y1 + 1.2 * d) * sp);
      ctx.closePath();
      ctx.fill();
    }
  }
  switch (id) {
    case 'dot':
      ctx.beginPath(); ctx.arc(0, 0, 0.2 * sp, 0, Math.PI * 2); ctx.fill(); break;
    case 'sharp':
      line(0.1, [-0.3, -1.3], [-0.3, 1.45]);
      line(0.1, [0.3, -1.45], [0.3, 1.3]);
      line(0.32, [-0.62, -0.32], [0.62, -0.62]);
      line(0.32, [-0.62, 0.62], [0.62, 0.32]);
      break;
    case 'flat':
      line(0.1, [-0.35, -2.3], [-0.35, 0.55]);
      ctx.lineWidth = 0.2 * sp;
      ctx.beginPath();
      ctx.moveTo(-0.35 * sp, 0.55 * sp);
      ctx.bezierCurveTo(0.5 * sp, 0.0, 0.75 * sp, -0.85 * sp, -0.35 * sp, -0.4 * sp);
      ctx.stroke();
      break;
    case 'nat':
      line(0.1, [-0.3, -1.45], [-0.3, 0.75]);
      line(0.1, [0.3, -0.75], [0.3, 1.45]);
      line(0.3, [-0.3, -0.3], [0.3, -0.5]);
      line(0.3, [-0.3, 0.5], [0.3, 0.3]);
      break;
    case 'rq':
      ctx.lineJoin = 'bevel';
      line(0.3, [-0.25, -1.5], [0.4, -0.75], [-0.15, 0.05], [0.4, 0.85]);
      ctx.lineWidth = 0.28 * sp;
      ctx.beginPath(); ctx.moveTo(0.4 * sp, 0.85 * sp);
      ctx.quadraticCurveTo(-0.6 * sp, 0.55 * sp, -0.05 * sp, 1.5 * sp); ctx.stroke();
      break;
    case 're':
      ctx.beginPath(); ctx.arc(-0.3 * sp, -0.55 * sp, 0.25 * sp, 0, Math.PI * 2); ctx.fill();
      ctx.lineWidth = 0.14 * sp;
      ctx.beginPath(); ctx.moveTo(-0.3 * sp, -0.35 * sp);
      ctx.quadraticCurveTo(0.1 * sp, -0.3 * sp, 0.45 * sp, -0.75 * sp);
      ctx.lineTo(-0.05 * sp, 1.0 * sp); ctx.stroke();
      break;
    case 'rh': ctx.fillRect(-0.6 * sp, -0.5 * sp, 1.2 * sp, 0.5 * sp); break;   // liegt auf der Linie
    case 'rw': ctx.fillRect(-0.6 * sp, 0, 1.2 * sp, 0.5 * sp); break;           // hängt an der Linie
    case 'acc': line(0.14, [-0.7, -0.4], [0.7, 0], [-0.7, 0.4]); break;
    case 'ferm':
      ctx.lineWidth = 0.2 * sp;
      ctx.beginPath(); ctx.arc(0, 0.35 * sp, 1.1 * sp, Math.PI, 2 * Math.PI); ctx.stroke();
      ctx.beginPath(); ctx.arc(0, 0.1 * sp, 0.2 * sp, 0, Math.PI * 2); ctx.fill();
      break;
    case 'breath':
      ctx.beginPath(); ctx.arc(0, -0.2 * sp, 0.3 * sp, 0, Math.PI * 2); ctx.fill();
      ctx.lineWidth = 0.16 * sp;
      ctx.beginPath(); ctx.moveTo(0.25 * sp, -0.1 * sp); ctx.quadraticCurveTo(0.3 * sp, 0.6 * sp, -0.25 * sp, 0.9 * sp); ctx.stroke();
      break;
  }
  if (stampInfo(id).text) {
    ctx.font = `italic bold ${2.3 * sp}px "Times New Roman", Georgia, serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(id, 0, 0);
  }
  ctx.restore();
}

function head(ctx, sp, kind) {
  ctx.beginPath();
  if (kind === 'whole') {
    ctx.ellipse(0, 0, 0.82 * sp, 0.52 * sp, 0, 0, Math.PI * 2);
    ctx.ellipse(0, 0, 0.36 * sp, 0.3 * sp, 1.0, 0, Math.PI * 2, true);
    ctx.fill('evenodd');
    return;
  }
  ctx.ellipse(0, 0, 0.66 * sp, 0.45 * sp, -0.35, 0, Math.PI * 2);
  if (kind === 'half') {
    ctx.ellipse(0, 0, 0.52 * sp, 0.2 * sp, -0.6, 0, Math.PI * 2, true);
    ctx.fill('evenodd');
  } else ctx.fill();
}

// Kleines Bild eines Stempels für die Werkzeugleiste
export function stampIcon(id, px = 40) {
  const c = document.createElement('canvas');
  const dpr = window.devicePixelRatio || 1;
  c.width = c.height = Math.round(px * dpr);
  c.style.width = c.style.height = px + 'px';
  const ctx = c.getContext('2d');
  const sp = c.height / 9;
  const info = stampInfo(id);
  const y = info.head && id !== 'head' && id !== 'w' ? c.height * 0.72 : c.height / 2;
  drawStamp(ctx, id, c.width / 2, y, info.text ? sp * 1.4 : sp * 1.6);
  return c;
}
