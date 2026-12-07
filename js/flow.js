// Spielfolge aus den aktiven Sprungzeichen (orange Stempel) berechnen.
//
// Ergebnis sind Abschnitte (Segmente) für den Notenstrom, wie bisher bei den Klammern –
// zusätzlich mit „dims“: Teile einer Zeile, die übersprungen werden, werden abgeblendet
// (z. B. vor dem Segno, nach „D.S.“, das 1. Haus im zweiten Durchgang).
//
// Positionen innerhalb eines Bereichs: P = {page, bi (Index der Notenzeile auf der Seite), x}
// Regeln (übliche Spielpraxis):
//   𝄇  beim ersten Mal zurück zu 𝄆 (oder zum vorigen 𝄇 bzw. Stückanfang), beim zweiten Mal weiter
//   1. Haus  im zweiten Durchgang (und nach D.C./D.S.) überspringen → 2. Haus
//   D.C.  zurück zum Stückanfang, D.S. zurück zum Segno; danach keine Wiederholungen mehr (in der Coda wieder)
//   ⊕   nach D.C./D.S. vom ersten ⊕ zum letzten ⊕ (Coda) springen
//   Fine  nach D.C./D.S. dort enden
//   Liedbeginn (nach der Intonation)  Ziel für D.C. statt Stückanfang; range.introOnly = nur die Intonation,
//         range.skipIntro = erst ab Liedbeginn (für Strophen im „Lied mit Ablauf“)
import { getBands } from './lines.js';
import { pageAspect } from './pdf.js';
import { navHalfWidth } from './navmarks.js';

let measureCtx = null;

const mid = (b) => (b.staffTop + b.staffBottom) / 2;
const cmp = (a, b) => (a.page - b.page) || (a.bi - b.bi) || (a.x - b.x);
const GAP = 0.004;

function bandOf(bands, y) {
  const i = bands.findIndex((b) => y >= b.y0 && y <= b.y1);
  if (i >= 0) return i;
  let best = 0, bd = Infinity;
  bands.forEach((b, k) => { const d = Math.abs(mid(b) - y); if (d < bd) { bd = d; best = k; } });
  return best;
}
// erste Zeile, deren Mitte bei/nach y liegt (für Bereichsgrenzen)
function bandFrom(bands, y) {
  const i = bands.findIndex((b) => mid(b) >= y);
  return i < 0 ? bands.length : i;
}

const left = (m) => m.x - m.hw;
const right = (m) => m.x + m.hw;
const startAt = (m) => ({ page: m.page, bi: m.bi, x: (m.kind.startsWith('volta') || m.kind === 'text' ? m.x : left(m)) - GAP, mark: m });
const endAt = (m) => ({ page: m.page, bi: m.bi, x: right(m) + GAP, mark: m });
const endBefore = (m) => ({ page: m.page, bi: m.bi, x: m.x - GAP });

function simulate(ps, pe, M) {
  const parts = [];
  let pos = ps, jumped = false, noRep = false, label = '', mark = null, guard = 0;
  const taken = new Set();
  const codas = M.filter((m) => m.kind === 'coda');
  const dcds = M.filter((m) => m.kind === 'dc' || m.kind === 'ds');
  let codaTarget = null;
  if (codas.length >= 2) codaTarget = codas[codas.length - 1];
  else if (codas.length === 1 && dcds.length && cmp(codas[0], dcds[dcds.length - 1]) > 0) codaTarget = codas[0];
  const segno = M.find((m) => m.kind === 'segno');
  const textStart = M.find((m) => m.kind === 'text');
  const push = (e) => parts.push({ s: pos, e, label, mark });

  outer: while (guard++ < 60) {
    for (const m of M) {
      if (cmp(m, pos) <= 0) continue;
      if (m.kind === 'repEnd' && !noRep && !taken.has(m)) {
        taken.add(m);
        push(endAt(m));
        let t = null, prevEnd = null;
        for (const k of M) {
          if (cmp(k, m) >= 0) break;
          if (k.kind === 'repEnd') { prevEnd = k; t = null; }
          if (k.kind === 'repStart') t = k;
        }
        pos = t ? startAt(t) : prevEnd ? { page: prevEnd.page, bi: prevEnd.bi, x: right(prevEnd) + GAP } : ps;
        label = 'Wiederholung'; mark = t;
        continue outer;
      }
      if (m.kind === 'volta1') {
        const re = M.find((k) => k.kind === 'repEnd' && cmp(k, m) > 0);
        const v2 = M.find((k) => k.kind === 'volta2' && cmp(k, m) > 0);
        if (v2 && (noRep || (re && taken.has(re)))) {
          push(endBefore(m));
          pos = startAt(v2); label = '2. Haus'; mark = v2;
          continue outer;
        }
        continue;
      }
      if ((m.kind === 'dc' || m.kind === 'ds') && !jumped) {
        if (m.kind === 'ds' && !segno) continue;
        jumped = true; noRep = true;
        push(endAt(m));
        const toText = m.kind === 'dc' && textStart && cmp(textStart, m) < 0;
        pos = m.kind === 'ds' ? startAt(segno) : toText ? startAt(textStart) : ps;
        label = m.kind === 'ds' ? 'D.S. – ab Segno' : toText ? 'D.C. – ab Liedbeginn' : 'D.C. – von vorn';
        mark = m.kind === 'ds' ? segno : toText ? textStart : (ps.mark || null);
        continue outer;
      }
      if (m.kind === 'coda' && jumped && codaTarget && cmp(m, codaTarget) < 0) {
        push(endAt(m));
        pos = startAt(codaTarget); label = 'Coda'; mark = codaTarget;
        noRep = false;
        continue outer;
      }
      if (m.kind === 'fine' && jumped) { push(endAt(m)); return parts; }
    }
    push(pe);
    return parts;
  }
  return parts;
}

// Spielfolge eines Bereichs: Teile {s, e} (Positionen wie oben, „raw“ = Bereichsgrenze per y)
// und die Sprungzeichen darin. always: auch ohne Sprungzeichen ein Ergebnis liefern.
async function analyse(range, book, always) {
  const navs = (book.notes || []).filter((n) => n.type === 'nav' && n.page >= range.from.page && n.page <= range.to.page);
  if (!navs.length && !always) return null;
  const cache = new Map();
  const bandsOf = async (page) => {
    if (page < 1 || page > book.pages) return [];
    if (!cache.has(page)) cache.set(page, await getBands(book.id, page));
    return cache.get(page);
  };
  const rawP = async (pos) => ({ page: pos.page, bi: bandFrom(await bandsOf(pos.page), pos.y), x: -1, raw: pos });
  let ps0 = await rawP(range.from), pe0 = await rawP(range.to);

  let marks = [];
  for (const n of navs) {
    const bands = await bandsOf(n.page);
    if (!bands.length) continue;
    // halbe Breite aus Linienabstand und Seitenformat (passt auch zu früher gesetzten Zeichen)
    measureCtx = measureCtx || document.createElement('canvas').getContext('2d');
    const aspect = await pageAspect(book.id, n.page).catch(() => 1.414);
    const hw = n.sp ? navHalfWidth(n.kind, measureCtx) * n.sp * aspect : (n.hw || 0.01);
    const m = { ...n, bi: bandOf(bands, n.kind.startsWith('rep') ? n.y + (n.h || 0) / 2 : n.y), hw };
    if (cmp(m, ps0) >= 0 && cmp(m, pe0) < 0) marks.push(m);
  }
  if (!marks.length && !always) return null;
  marks.sort(cmp);
  // dasselbe Zeichen oben und unten im System (z. B. Segno über beiden Notenzeilen) zählt nur einmal
  for (let i = marks.length - 1; i > 0; i--) {
    if (marks.slice(0, i).some((k) => k.kind === marks[i].kind && k.page === marks[i].page && k.bi === marks[i].bi && Math.abs(k.x - marks[i].x) < 0.06)) marks.splice(i, 1);
  }

  // Intonation abtrennen (Stempel „Liedbeginn“)
  const tm = marks.find((m) => m.kind === 'text');
  if (tm && range.introOnly) { pe0 = { page: tm.page, bi: tm.bi, x: tm.x - GAP }; marks = marks.filter((m) => cmp(m, pe0) < 0); }
  else if (tm && range.skipIntro) { ps0 = startAt(tm); marks = marks.filter((m) => cmp(m, ps0) >= 0); }

  // Stückanfänge: Liedanfänge aus dem Register und „Stückanfang“-Zeichen
  const starts = [ps0];
  for (const e of book.register) {
    const p = await rawP({ page: e.page, y: e.y });
    if (cmp(p, ps0) > 0 && cmp(p, pe0) < 0) starts.push(p);
  }
  for (const m of marks) {
    if (m.kind !== 'start') continue;
    const bands = await bandsOf(m.page);
    starts.push({ page: m.page, bi: m.bi, x: -1, raw: { page: m.page, y: bands[m.bi].y0 }, mark: m });
  }
  starts.sort(cmp);
  const uniq = starts.filter((p, i) => !i || cmp(p, starts[i - 1]) !== 0);

  const parts = [];
  for (let i = 0; i < uniq.length; i++) {
    const ps = uniq[i], pe = uniq[i + 1] || pe0;
    const M = marks.filter((m) => cmp(m, ps) >= 0 && cmp(m, pe) < 0);
    parts.push(...simulate(ps, pe, M));
  }
  return { parts, marks, bandsOf };
}

// Für die Spielfolge-PDF: immer Teile liefern
export async function flowParts(range, book) {
  return analyse(range, book, true);
}

// Segmente für einen Bereich; null, wenn darin keine Sprungzeichen liegen
export async function buildNavSegments(range, book) {
  const a = await analyse(range, book, false);
  if (!a) return null;
  const { parts, bandsOf } = a;

  // Teile → Abschnitte (Seitenpositionen) mit Abblendungen
  const segs = [];
  for (const p of parts) {
    const sb = await bandsOf(p.s.page), eb = await bandsOf(p.e.page);
    const from = p.s.raw || { page: p.s.page, y: sb[p.s.bi] ? sb[p.s.bi].y0 : 0 };
    const to = p.e.raw || { page: p.e.page, y: eb[p.e.bi] ? eb[p.e.bi].y1 : 1 };
    const dims = [];
    if (!p.s.raw && p.s.x > 0.01) dims.push({ page: p.s.page, bi: p.s.bi, x0: 0, x1: p.s.x });
    if (!p.e.raw && p.e.x < 0.99) dims.push({ page: p.e.page, bi: p.e.bi, x0: p.e.x, x1: 1 });
    const seg = { from, to, dims, s: p.s, e: p.e, flowLabel: p.label, startMark: p.mark || null };
    const prev = segs[segs.length - 1];
    if (prev) {
      // nahtlos anschließend (z. B. Stückgrenze ohne Sprung) → zusammenfassen
      if (prev.e.raw && p.s.raw && prev.to.page === from.page && prev.to.y === from.y) {
        prev.to = to; prev.e = p.e; prev.dims.push(...dims); continue;
      }
      // kurzer Sprung vorwärts in derselben oder der nächsten Zeile (1. → 2. Haus): nur abblenden
      if (!prev.e.raw && !p.s.raw) {
        const pb = await bandsOf(prev.e.page);
        const sameBand = prev.e.page === p.s.page && prev.e.bi === p.s.bi && p.s.x >= prev.e.x;
        const nextBand = (prev.e.page === p.s.page && p.s.bi === prev.e.bi + 1) ||
          (p.s.page === prev.e.page + 1 && p.s.bi === 0 && prev.e.bi === pb.length - 1);
        if (sameBand || nextBand) {
          prev.dims = prev.dims.filter((d) => !(d.page === prev.e.page && d.bi === prev.e.bi && d.x1 === 1));
          const rest = dims.filter((d) => !(d.page === p.s.page && d.bi === p.s.bi && d.x0 === 0));
          if (sameBand) prev.dims.push({ page: p.s.page, bi: p.s.bi, x0: prev.e.x, x1: p.s.x });
          else {
            if (prev.e.x < 0.99) prev.dims.push({ page: prev.e.page, bi: prev.e.bi, x0: prev.e.x, x1: 1 });
            if (p.s.x > 0.01) prev.dims.push({ page: p.s.page, bi: p.s.bi, x0: 0, x1: p.s.x });
          }
          prev.dims.push(...rest);
          prev.to = to; prev.e = p.e;
          continue;
        }
      }
    }
    segs.push(seg);
  }
  const base = { bookId: book.id, pages: book.pages, label: range.label || '', piece: range.piece };
  return segs.map(({ s, e, ...seg }) => ({ ...base, ...seg }));
}
