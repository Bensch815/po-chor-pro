// Notenstempel: einfache, selbst gezeichnete Notenzeichen (keine Schriftdatei nötig).
// Alle Maße in Linienabständen (sp); Ursprung = Mitte des Notenkopfs bzw. des Zeichens.
// Punktierte Zeichen haben die Kennung des Grundzeichens mit angehängtem Punkt („q.“ = punktierte Viertel).

const BASE = [
  // Noten
  { id: 'w', label: 'Ganze', head: true, group: 'note', dots: true },
  { id: 'h', label: 'Halbe', head: true, group: 'note', dots: true },
  { id: 'q', label: 'Viertel', head: true, group: 'note', dots: true },
  { id: 'e', label: 'Achtel', head: true, group: 'note', dots: true },
  { id: 's', label: 'Sechzehntel', head: true, group: 'note', dots: true },
  { id: 'head', label: 'Notenkopf', head: true, group: 'note' },
  // Pausen
  { id: 'rw', label: 'Ganze Pause', snap: true, group: 'rest', dots: true },
  { id: 'rh', label: 'Halbe Pause', snap: true, group: 'rest', dots: true },
  { id: 'rq', label: 'Viertelpause', group: 'rest', dots: true },
  { id: 're', label: 'Achtelpause', group: 'rest', dots: true },
  { id: 'rs', label: 'Sechzehntelpause', group: 'rest', dots: true },
  // Vorzeichen
  { id: 'sharp', label: 'Kreuz', snap: true, group: 'acc' },
  { id: 'flat', label: 'B', snap: true, group: 'acc' },
  { id: 'nat', label: 'Auflöser', snap: true, group: 'acc' },
  // Dynamik
  ...['ppp', 'pp', 'p', 'mp', 'mf', 'f', 'ff', 'fff', 'sfz', 'sf', 'fp'].map((t) => ({ id: t, label: t, text: true, group: 'dyn' })),
  { id: 'cresc', label: 'Crescendo-Gabel (ziehen)', group: 'dyn', drag: true, free: true },
  { id: 'decresc', label: 'Decrescendo-Gabel (ziehen)', group: 'dyn', drag: true, free: true },
  // Schlüssel (Violin- und Bassschlüssel rasten auf ihre Linie ein, C-Schlüssel frei auf eine Linie)
  { id: 'gclef', label: 'Violinschlüssel', group: 'clef', clefLine: 3, box: [1.6, 4.9, 3.0] },
  { id: 'fclef', label: 'Bassschlüssel', group: 'clef', clefLine: 1, box: [1.8, 1.3, 2.6] },
  { id: 'cclef', label: 'C-Schlüssel (Alt/Tenor)', group: 'clef', snap: true, lineOnly: true, box: [1.6, 2.3, 2.3] },
  // Artikulation
  { id: 'stac', label: 'Staccato', group: 'art' },
  { id: 'ten', label: 'Tenuto', group: 'art' },
  { id: 'acc', label: 'Akzent', group: 'art' },
  { id: 'marc', label: 'Marcato', group: 'art' },
  { id: 'ferm', label: 'Fermate', group: 'art' },
  { id: 'breath', label: 'Atemzeichen', group: 'art' },
  // Bögen (Länge durch Ziehen)
  { id: 'tie', label: 'Halte-/Bindebogen (ziehen)', group: 'arc', drag: true },
  // Extra
  { id: 'smile', label: 'Bitte lächeln!', group: 'misc', box: [5.0, 3.4, 5.0] },
  // nur noch für früher gesetzte Zeichen
  { id: 'dot', label: 'Punkt', snap: true, hidden: true },
];

export const STAMPS = [];
for (const s of BASE) {
  STAMPS.push(s);
  if (s.dots) STAMPS.push({ ...s, id: s.id + '.', label: 'punktierte ' + s.label, dotted: true, dots: false });
}
export const STAMP_GROUPS = [
  ['note', 'Noten'], ['rest', 'Pausen'], ['acc', 'Vorzeichen'], ['dyn', 'Dynamik'], ['art', 'Artikulation'], ['arc', 'Bögen'], ['clef', 'Schlüssel'], ['misc', 'Extra'],
];
export const stampInfo = (id) => STAMPS.find((s) => s.id === id) || STAMPS.find((s) => s.id === 'q');

// Zeichen an (x, y) mit Linienabstand sp (Pixel) zeichnen.
// opts.down: Notenhals nach unten (beim Bogen: Bogen nach unten gewölbt); opts.onLine: Kopf sitzt auf
// einer Linie (Punkt dann in den Zwischenraum darüber); opts.len: Bogenlänge in Linienabständen.
export function drawStamp(ctx, id, x, y, sp, opts = {}) {
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = ctx.strokeStyle = opts.color || '#111';
  ctx.lineCap = 'butt';
  const dotted = id.endsWith('.') && id.length > 1;
  const base = dotted ? id.slice(0, -1) : id;
  const down = !!opts.down;
  const line = (w, ...pts) => {
    ctx.lineWidth = w * sp;
    ctx.beginPath();
    pts.forEach(([px, py], i) => (i ? ctx.lineTo(px * sp, py * sp) : ctx.moveTo(px * sp, py * sp)));
    ctx.stroke();
  };
  const dot = (px, py) => { ctx.beginPath(); ctx.arc(px * sp, py * sp, 0.2 * sp, 0, Math.PI * 2); ctx.fill(); };
  switch (base) {
    case 'head': case 'q': case 'e': case 's': head(ctx, sp, 'black'); break;
    case 'h': head(ctx, sp, 'half'); break;
    case 'w': head(ctx, sp, 'whole'); break;
  }
  if (base === 'q' || base === 'h' || base === 'e' || base === 's') {
    const sx = down ? -0.6 : 0.6;
    const y1 = down ? 3.4 : -3.4;
    line(0.12, [sx, down ? 0.15 : -0.15], [sx, y1]);
    const flags = base === 'e' ? 1 : base === 's' ? 2 : 0;
    const d = down ? -1 : 1;  // Fähnchen zeigt vom Hals weg nach rechts, Richtung Notenkopf
    for (let f = 0; f < flags; f++) {
      const fy = y1 + f * 0.85 * d;
      ctx.beginPath();
      ctx.moveTo(sx * sp, fy * sp);
      ctx.bezierCurveTo((sx + 0.1) * sp, (fy + 1.0 * d) * sp, (sx + 1.3) * sp, (fy + 1.5 * d) * sp, (sx + 0.85) * sp, (fy + 2.9 * d) * sp);
      ctx.bezierCurveTo((sx + 1.0) * sp, (fy + 1.9 * d) * sp, (sx + 0.4) * sp, (fy + 1.5 * d) * sp, sx * sp, (fy + 1.2 * d) * sp);
      ctx.closePath();
      ctx.fill();
    }
  }
  switch (base) {
    case 'dot': dot(0, 0); break;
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
    case 're': case 'rs': {
      // Achtelpause: ein Köpfchen; Sechzehntelpause: zwei, Strich entsprechend länger
      const n = base === 'rs' ? 2 : 1;
      for (let i = 0; i < n; i++) {
        const oy = i * 1.0, ox = -i * 0.3;
        ctx.beginPath(); ctx.arc((-0.3 + ox) * sp, (-0.55 + oy) * sp, 0.25 * sp, 0, Math.PI * 2); ctx.fill();
        ctx.lineWidth = 0.14 * sp;
        ctx.beginPath(); ctx.moveTo((-0.3 + ox) * sp, (-0.35 + oy) * sp);
        ctx.quadraticCurveTo((0.1 + ox) * sp, (-0.3 + oy) * sp, (0.45 + ox) * sp, (-0.75 + oy) * sp); ctx.stroke();
      }
      line(0.14, [0.45, -0.75], [-0.05 - (n - 1) * 0.35, 1.0 + (n - 1) * 1.0]);
      break;
    }
    case 'rh': ctx.fillRect(-0.6 * sp, -0.5 * sp, 1.2 * sp, 0.5 * sp); break;   // liegt auf der Linie
    case 'rw': ctx.fillRect(-0.6 * sp, 0, 1.2 * sp, 0.5 * sp); break;           // hängt an der Linie
    case 'acc': line(0.14, [-0.7, -0.4], [0.7, 0], [-0.7, 0.4]); break;
    case 'marc': ctx.lineJoin = 'miter'; line(0.2, [-0.5, 0.5], [0, -0.6], [0.5, 0.5]); break;
    case 'stac': ctx.beginPath(); ctx.arc(0, 0, 0.22 * sp, 0, Math.PI * 2); ctx.fill(); break;
    case 'ten': ctx.fillRect(-0.65 * sp, -0.09 * sp, 1.3 * sp, 0.18 * sp); break;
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
    case 'cresc': case 'decresc': {
      // Gabel von 0 bis len (in sp), Öffnung 1.3 sp
      const L = Math.max(1, opts.len || 3), o = 0.65, cr = base === 'cresc';
      line(0.14, [cr ? L : 0, -o], [cr ? 0 : L, 0], [cr ? L : 0, o]);
      break;
    }
    case 'gclef': {
      // Ursprung = g-Linie (2. Linie von unten)
      ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      ctx.lineWidth = 0.2 * sp;
      const P = (x, y) => [x * sp, y * sp];
      ctx.beginPath();
      ctx.moveTo(...P(0.3, 0.3));
      ctx.bezierCurveTo(...P(-0.35, 0.45), ...P(-0.55, -0.5), ...P(0.15, -0.6));
      ctx.bezierCurveTo(...P(1.0, -0.65), ...P(1.15, 0.75), ...P(0.1, 1.0));
      ctx.bezierCurveTo(...P(-1.05, 1.05), ...P(-1.4, -0.4), ...P(-0.55, -1.25));
      ctx.bezierCurveTo(...P(0.25, -2.0), ...P(0.75, -2.6), ...P(0.65, -3.6));
      ctx.bezierCurveTo(...P(0.6, -4.45), ...P(0.15, -4.8), ...P(-0.05, -4.4));
      ctx.bezierCurveTo(...P(-0.5, -3.7), ...P(-0.3, -2.6), ...P(-0.05, -1.0));
      ctx.lineTo(...P(0.3, 1.9));
      ctx.bezierCurveTo(...P(0.4, 2.65), ...P(-0.1, 2.9), ...P(-0.5, 2.55));
      ctx.stroke();
      // äußerer Bogen etwas kräftiger
      ctx.lineWidth = 0.34 * sp;
      ctx.beginPath();
      ctx.moveTo(...P(0.75, 0.0));
      ctx.bezierCurveTo(...P(0.8, 0.6), ...P(0.5, 0.95), ...P(0.1, 1.0));
      ctx.bezierCurveTo(...P(-1.05, 1.05), ...P(-1.4, -0.4), ...P(-0.55, -1.25));
      ctx.stroke();
      ctx.beginPath(); ctx.arc(-0.42 * sp, 2.3 * sp, 0.33 * sp, 0, Math.PI * 2); ctx.fill();
      break;
    }
    case 'fclef': {
      // Ursprung = f-Linie (2. Linie von oben)
      ctx.beginPath(); ctx.arc(-0.7 * sp, 0, 0.38 * sp, 0, Math.PI * 2); ctx.fill();
      ctx.lineCap = 'round';
      ctx.lineWidth = 0.3 * sp;
      ctx.beginPath();
      ctx.moveTo(-0.95 * sp, -0.05 * sp);
      ctx.bezierCurveTo(-0.85 * sp, -1.05 * sp, 1.15 * sp, -1.3 * sp, 1.05 * sp, 0.1 * sp);
      ctx.bezierCurveTo(1.0 * sp, 1.25 * sp, 0.0, 2.0 * sp, -1.0 * sp, 2.45 * sp);
      ctx.stroke();
      ctx.beginPath(); ctx.arc(1.6 * sp, -0.5 * sp, 0.19 * sp, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(1.6 * sp, 0.5 * sp, 0.19 * sp, 0, Math.PI * 2); ctx.fill();
      break;
    }
    case 'cclef': {
      // Ursprung = Linie des c' (Mitte des Schlüssels)
      ctx.fillRect(-1.25 * sp, -2 * sp, 0.5 * sp, 4 * sp);
      ctx.fillRect(-0.55 * sp, -2 * sp, 0.16 * sp, 4 * sp);
      ctx.lineWidth = 0.3 * sp; ctx.lineCap = 'round';
      for (const d of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(-0.35 * sp, 0);
        ctx.lineTo(0.05 * sp, 0.55 * d * sp);
        ctx.bezierCurveTo(1.45 * sp, 0.45 * d * sp, 1.5 * sp, 2.1 * d * sp, 0.45 * sp, 1.95 * d * sp);
        ctx.bezierCurveTo(0.05 * sp, 1.9 * d * sp, 0.0, 1.55 * d * sp, 0.3 * sp, 1.45 * d * sp);
        ctx.stroke();
      }
      break;
    }
    case 'smile': {
      // „Bitte lächeln!“ – Smiley mit Sonnenbrille (etwas größer als die Notenzeichen)
      if (!opts.noText) ctx.scale(1.4, 1.4);
      const r = 2.0 * sp;
      ctx.fillStyle = '#ffd23f';
      ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#111'; ctx.lineWidth = 0.14 * sp; ctx.stroke();
      ctx.fillStyle = '#111';
      // Brille: zwei Gläser, Steg, Bügel
      for (const d of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(d * 0.12 * sp, -0.75 * sp);
        ctx.lineTo(d * 1.45 * sp, -0.75 * sp);
        ctx.quadraticCurveTo(d * 1.45 * sp, 0.2 * sp, d * 0.85 * sp, 0.15 * sp);
        ctx.quadraticCurveTo(d * 0.15 * sp, 0.1 * sp, d * 0.12 * sp, -0.75 * sp);
        ctx.fill();
      }
      line(0.14, [-1.45, -0.72], [-1.93, -0.55]);
      line(0.14, [1.45, -0.72], [1.93, -0.55]);
      line(0.14, [-0.15, -0.7], [0.15, -0.7]);
      // Glanz auf den Gläsern
      ctx.strokeStyle = 'rgba(255,255,255,0.75)'; ctx.lineWidth = 0.1 * sp;
      for (const d of [-1, 1]) { ctx.beginPath(); ctx.moveTo(d * 0.55 * sp, -0.55 * sp); ctx.lineTo(d * 0.85 * sp, -0.3 * sp); ctx.stroke(); }
      // breites Lächeln
      ctx.strokeStyle = '#111'; ctx.lineWidth = 0.16 * sp; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.arc(0, 0.35 * sp, 1.05 * sp, 0.15 * Math.PI, 0.85 * Math.PI); ctx.stroke();
      if (!opts.noText) {
        ctx.font = `bold ${0.95 * sp}px system-ui, sans-serif`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'top';
        ctx.lineWidth = 0.3 * sp; ctx.strokeStyle = '#fff'; ctx.lineJoin = 'round';
        ctx.strokeText('Bitte lächeln!', 0, 2.3 * sp);
        ctx.fillStyle = '#c0392b';
        ctx.fillText('Bitte lächeln!', 0, 2.3 * sp);
      }
      break;
    }
    case 'tie': {
      // Bogen von 0 bis len (in sp), Mitte um 0.8 sp gewölbt; als gefüllte Sichel (in der Mitte dicker)
      const L = Math.max(1, opts.len || 3) * sp, d = down ? 1 : -1;
      const h1 = Math.min(1.1, 0.35 + (opts.len || 3) * 0.08) * sp * d, h2 = h1 - 0.22 * sp * d;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.bezierCurveTo(L * 0.25, h1 * 1.33, L * 0.75, h1 * 1.33, L, 0);
      ctx.bezierCurveTo(L * 0.75, h2 * 1.33, L * 0.25, h2 * 1.33, 0, 0);
      ctx.fill();
      break;
    }
  }
  if (dotted) {
    if (stampInfo(base).group === 'rest') dot(base === 'rw' || base === 'rh' ? 1.1 : 0.95, base === 'rw' ? 0.5 : -0.5);
    else dot(base === 'w' ? 1.35 : 1.1, opts.onLine ? -0.5 : 0);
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

// Kleines Bild eines Stempels für die Werkzeugleiste (down: Hals nach unten)
export function stampIcon(id, px = 40, down = false) {
  const c = document.createElement('canvas');
  const dpr = window.devicePixelRatio || 1;
  c.width = c.height = Math.round(px * dpr);
  c.style.width = c.style.height = px + 'px';
  const ctx = c.getContext('2d');
  const sp = c.height / 9;
  const info = stampInfo(id);
  const base = id.replace(/\.$/, '');
  const stem = info.head && base !== 'head' && base !== 'w';
  const y = stem ? (down ? c.height * 0.28 : c.height * 0.72) : c.height / 2;
  const x = info.dotted ? c.width * 0.42 : c.width / 2;
  if (base === 'tie') drawStamp(ctx, 'tie', c.width * 0.1, c.height * 0.6, sp * 1.4, { len: 5.7, down });
  else if (base === 'cresc' || base === 'decresc') drawStamp(ctx, base, c.width * 0.12, c.height / 2, sp * 1.3, { len: 5.4 });
  else if (base === 'gclef') drawStamp(ctx, base, c.width / 2, c.height * 0.6, c.height / 8.2);
  else if (base === 'fclef') drawStamp(ctx, base, c.width * 0.45, c.height * 0.36, c.height / 4.6);
  else if (base === 'cclef') drawStamp(ctx, base, c.width * 0.55, c.height / 2, c.height / 4.9);
  else if (base === 'smile') drawStamp(ctx, base, c.width / 2, c.height / 2, c.height / 4.4, { noText: true });
  else if (info.text) {
    // Schriftgröße so wählen, dass das Zeichen ins Feld passt
    let fs = c.height * 0.62;
    ctx.font = `italic bold ${fs}px "Times New Roman", Georgia, serif`;
    fs = Math.min(fs, fs * (c.width * 0.8) / ctx.measureText(id).width);
    ctx.font = `italic bold ${fs}px "Times New Roman", Georgia, serif`;
    ctx.fillStyle = '#111'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(id, c.width / 2, c.height * 0.5);
  }
  else drawStamp(ctx, id, x, y, sp * 1.6 * (base === 'rs' ? 0.85 : 1), { down });
  return c;
}
