// Aktive Wiederholungs- und Sprungzeichen (orange Stempel).
// Sie werden auf die gedruckten Zeichen gelegt und steuern mit „Spielfolge: an“ das Blättern.
// Gespeichert als Notiz {type:'nav', kind, page, x, y, sp, hw, h?}:
//   x, y  Mitte (bei 𝄆/𝄇: x Mitte, y Oberkante des Notensystems; bei Klammern 1./2.: linker Haken)
//   sp    Linienabstand (Anteil der Seitenhöhe), hw halbe Breite (Anteil der Seitenbreite), h Höhe des Systems

export const NAV_COLOR = 'rgba(255,115,0,0.92)';
// Zeichen (außer 𝄆/𝄇, die so hoch wie das Notensystem sind) größer als gedruckt, damit sie auffallen
const BIG = 1.6;
const isRep = (kind) => kind === 'repStart' || kind === 'repEnd';

export const NAV_KINDS = [
  { id: 'repStart', label: 'Wiederholung Anfang 𝄆' },
  { id: 'repEnd', label: 'Wiederholung Ende 𝄇' },
  { id: 'volta1', label: '1. Haus (Klammer 1)' },
  { id: 'volta2', label: '2. Haus (Klammer 2)' },
  { id: 'segno', label: 'Segno 𝄋' },
  { id: 'coda', label: 'Coda ⊕ (Absprung und Coda-Anfang)' },
  { id: 'dc', label: 'D.C. (da capo)' },
  { id: 'ds', label: 'D.S. (dal segno)' },
  { id: 'fine', label: 'Fine' },
  { id: 'start', label: 'Stückanfang (Ziel für D.C.)' },
  { id: 'text', label: 'Liedbeginn nach Intonation (D.C. springt hierher)' },
];

const TEXT = { dc: 'D.C.', ds: 'D.S.', fine: 'Fine' };
const textFont = (sp) => `italic bold ${2.3 * sp}px Georgia, 'Times New Roman', serif`;

// Halbe Breite in Linienabständen (für Texte gemessen)
export function navHalfWidth(kind, ctx) {
  if (TEXT[kind]) {
    ctx.save(); ctx.font = textFont(10); const w = ctx.measureText(TEXT[kind]).width / 10; ctx.restore();
    return (w / 2 + 0.2) * BIG;
  }
  if (isRep(kind)) return 1.2;
  return ({ segno: 1.1, coda: 1.5, volta1: 0, volta2: 0, start: 1.0, text: 1.0 }[kind] ?? 1) * BIG;
}

// Zeichnen: X, Y in Pixeln (siehe oben), sp = Linienabstand in Pixeln, h = Systemhöhe in Pixeln
export function drawNav(ctx, kind, X, Y, sp, h = 4 * sp) {
  if (!isRep(kind)) sp *= BIG;
  ctx.save();
  ctx.fillStyle = NAV_COLOR; ctx.strokeStyle = NAV_COLOR; ctx.lineCap = 'butt';
  if (kind === 'repStart' || kind === 'repEnd') {
    const dir = kind === 'repStart' ? 1 : -1;
    const thick = 0.8 * sp, thin = 0.3 * sp;
    const xThick = X - dir * 0.75 * sp;              // dicker Strich außen
    ctx.fillRect(xThick - thick / 2, Y - 0.3 * sp, thick, h + 0.6 * sp);
    const xThin = xThick + dir * 0.95 * sp;
    ctx.fillRect(xThin - thin / 2, Y - 0.3 * sp, thin, h + 0.6 * sp);
    const xDot = xThin + dir * 0.7 * sp;
    for (const k of [1.5, 2.5]) {                     // Punkte im 2. und 3. Zwischenraum
      ctx.beginPath(); ctx.arc(xDot, Y + (k / 4) * h, 0.38 * sp, 0, Math.PI * 2); ctx.fill();
    }
  } else if (kind === 'volta1' || kind === 'volta2') {
    const w = 5 * sp, hook = 1.6 * sp;
    ctx.lineWidth = 0.22 * sp;
    ctx.beginPath(); ctx.moveTo(X, Y + hook); ctx.lineTo(X, Y); ctx.lineTo(X + w, Y); ctx.stroke();
    ctx.font = `bold ${1.7 * sp}px system-ui, sans-serif`; ctx.textBaseline = 'top'; ctx.textAlign = 'left';
    ctx.fillText(kind === 'volta1' ? '1.' : '2.', X + 0.4 * sp, Y + 0.25 * sp);
  } else if (kind === 'segno') {
    ctx.font = `italic bold ${3.2 * sp}px Georgia, 'Times New Roman', serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('S', X, Y + 0.1 * sp);
    ctx.lineWidth = 0.22 * sp;
    ctx.beginPath(); ctx.moveTo(X - 1.0 * sp, Y + 1.3 * sp); ctx.lineTo(X + 1.0 * sp, Y - 1.3 * sp); ctx.stroke();
    for (const [dx, dy] of [[-0.8, 0.25], [0.8, -0.05]]) {
      ctx.beginPath(); ctx.arc(X + dx * sp, Y + dy * sp, 0.25 * sp, 0, Math.PI * 2); ctx.fill();
    }
  } else if (kind === 'coda') {
    ctx.lineWidth = 0.24 * sp;
    ctx.beginPath(); ctx.ellipse(X, Y, 0.75 * sp, 1.0 * sp, 0, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(X - 1.5 * sp, Y); ctx.lineTo(X + 1.5 * sp, Y);
    ctx.moveTo(X, Y - 1.5 * sp); ctx.lineTo(X, Y + 1.5 * sp); ctx.stroke();
  } else if (TEXT[kind]) {
    ctx.font = textFont(sp); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(TEXT[kind], X, Y);
  } else if (kind === 'start') {
    ctx.beginPath(); ctx.moveTo(X - 0.8 * sp, Y - 1.0 * sp); ctx.lineTo(X + 0.9 * sp, Y); ctx.lineTo(X - 0.8 * sp, Y + 1.0 * sp); ctx.closePath(); ctx.fill();
  } else if (kind === 'text') {
    // senkrechter Strich (die Stelle) mit „Lied“ daneben
    ctx.fillRect(X - 0.12 * sp, Y - 1.6 * sp, 0.24 * sp, 3.2 * sp);
    ctx.font = `italic bold ${1.6 * sp}px Georgia, 'Times New Roman', serif`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText('Lied', X + 0.3 * sp, Y - 0.9 * sp);
  }
  ctx.restore();
}

// Kleines Symbol für die Auswahlleiste
export function navIcon(kind, size = 38) {
  const dpr = window.devicePixelRatio || 1;
  const c = document.createElement('canvas');
  c.width = c.height = Math.round(size * dpr);
  c.style.width = c.style.height = size + 'px';
  const ctx = c.getContext('2d');
  const sp = c.width / 9;
  if (kind === 'repStart' || kind === 'repEnd') drawNav(ctx, kind, c.width / 2, c.height / 2 - 2 * sp, sp, 4 * sp);
  else if (kind === 'volta1' || kind === 'volta2') drawNav(ctx, kind, c.width * 0.18, c.height * 0.22, c.width / 6.2 / BIG);
  else if (TEXT[kind]) drawNav(ctx, kind, c.width / 2, c.height / 2, (kind === 'fine' ? sp * 1.0 : sp * 1.15) / BIG);
  else if (kind === 'text') drawNav(ctx, kind, c.width * 0.22, c.height * 0.58, sp * 1.75 / BIG);
  else drawNav(ctx, kind, c.width / 2, c.height / 2, sp * 1.6 / BIG);
  return c;
}

// Pixelrahmen für das Aufschwellen (Mittelpunkt und Größe), relativ zu X/Y
export function navBox(kind, sp, h) {
  if (isRep(kind)) return { cx: 0, cy: h / 2, r: Math.max(h / 2, 1.5 * sp) + sp };
  if (kind === 'volta1' || kind === 'volta2') return { cx: 2.5 * BIG * sp, cy: 0.8 * BIG * sp, r: 3.2 * BIG * sp };
  return { cx: 0, cy: 0, r: 2.6 * BIG * sp };
}
