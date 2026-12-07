// Der "Notenstrom": eine Folge von Notenzeilen (Bändern), durch die man blättert.
//
// Ein Strom besteht aus Abschnitten (Segmenten). Jedes Segment ist ein Bereich
// in einem Buch: von Position {page, y} bis Position {page, y} (exklusiv).
// - Buch ansehen:    ein Segment über das ganze Buch
// - Setlist:         ein Segment pro Stück
// - Spielfolge an:   Bereiche mit nummerierten Klammern werden in Nummernfolge aufgefächert
//
// Ein Cursor zeigt auf ein Band: {seg, page, idx}.

import { getBands } from './lines.js';

export const posCmp = (a, b) => (a.page - b.page) || (a.y - b.y);

// Ein Band gehört zu einem Segment, wenn die Mitte seines Notenbereichs darin liegt.
function bandMid(band) { return (band.staffTop + band.staffBottom) / 2; }

export class Stream {
  constructor(segments) {
    this.segments = segments.filter((s) => posCmp(s.from, s.to) < 0);
  }

  async idxInSeg(segIdx, page) {
    const seg = this.segments[segIdx];
    if (page < seg.from.page || page > seg.to.page) return [];
    const bands = await getBands(seg.bookId, page);
    const out = [];
    bands.forEach((b, i) => {
      const p = { page, y: bandMid(b) };
      if (posCmp(p, seg.from) >= 0 && posCmp(p, seg.to) < 0) out.push(i);
    });
    return out;
  }

  lastPage(seg) { return Math.min(seg.to.y > 0 ? seg.to.page : seg.to.page - 1, seg.pages); }

  async firstOf(segIdx) {
    for (let s = segIdx; s < this.segments.length; s++) {
      const seg = this.segments[s];
      for (let p = seg.from.page; p <= this.lastPage(seg); p++) {
        const l = await this.idxInSeg(s, p);
        if (l.length) return { seg: s, page: p, idx: l[0] };
      }
    }
    return null;
  }

  async lastOf(segIdx) {
    for (let s = segIdx; s >= 0; s--) {
      const seg = this.segments[s];
      for (let p = this.lastPage(seg); p >= seg.from.page; p--) {
        const l = await this.idxInSeg(s, p);
        if (l.length) return { seg: s, page: p, idx: l[l.length - 1] };
      }
    }
    return null;
  }

  async next(c) {
    const seg = this.segments[c.seg];
    const l = await this.idxInSeg(c.seg, c.page);
    const k = l.indexOf(c.idx);
    if (k >= 0 && k + 1 < l.length) return { seg: c.seg, page: c.page, idx: l[k + 1] };
    for (let p = c.page + 1; p <= this.lastPage(seg); p++) {
      const l2 = await this.idxInSeg(c.seg, p);
      if (l2.length) return { seg: c.seg, page: p, idx: l2[0] };
    }
    return this.firstOf(c.seg + 1);
  }

  async prev(c) {
    const seg = this.segments[c.seg];
    const l = await this.idxInSeg(c.seg, c.page);
    const k = l.indexOf(c.idx);
    if (k > 0) return { seg: c.seg, page: c.page, idx: l[k - 1] };
    for (let p = c.page - 1; p >= seg.from.page; p--) {
      const l2 = await this.idxInSeg(c.seg, p);
      if (l2.length) return { seg: c.seg, page: p, idx: l2[l2.length - 1] };
    }
    return c.seg > 0 ? this.lastOf(c.seg - 1) : null;
  }

  // Band mit den tatsächlich angezeigten Grenzen (Segmentanfang/-ende schneiden zu)
  async band(c) {
    const seg = this.segments[c.seg];
    const bands = await getBands(seg.bookId, c.page);
    const b = bands[c.idx];
    let y0 = b.y0, y1 = b.y1;
    if (c.page === seg.from.page || c.page === seg.to.page) {
      const l = await this.idxInSeg(c.seg, c.page);
      if (c.page === seg.from.page && l[0] === c.idx) {
        // Segmentanfang: ab der Startposition zeigen (z. B. Titel eines Stücks mitten auf der Seite)
        y0 = cropTop(b, seg.from.y, bands[c.idx - 1]);
      }
      if (c.page === seg.to.page && l[l.length - 1] === c.idx && seg.to.y > b.staffBottom) {
        y1 = Math.min(b.y1, seg.to.y);
      }
    }
    return { ...b, y0, y1, page: c.page, idx: c.idx, bookId: seg.bookId };
  }

  // Cursor für eine Buchposition innerhalb eines Segments finden
  async cursorAt(segIdx, pos) {
    const seg = this.segments[segIdx];
    if (!seg) return null;
    const bands = await getBands(seg.bookId, pos.page);
    const l = await this.idxInSeg(segIdx, pos.page);
    // erstes Band, dessen Notenbereich nach der Position endet
    let best = l.find((i) => bands[i].staffBottom > pos.y + 1e-6);
    if (best == null) best = l[l.length - 1];
    if (best == null) return null;
    return { seg: segIdx, page: pos.page, idx: best };
  }
}

// Obere Anzeigegrenze, wenn die Ansicht bei Position y beginnen soll.
// Liegt y über den Notenlinien, wird ab y gezeigt (auch in den Zwischenraum darüber hinein,
// z. B. für einen Titel); mitten in den Notenlinien wird nicht geschnitten.
export function cropTop(band, y, prevBand) {
  const minY = prevBand ? prevBand.staffBottom + 0.004 : 0;
  if (y <= band.staffTop) return Math.min(Math.max(y, minY), band.staffTop - 0.004);
  return band.y0;
}

export const sameCursor = (a, b) => a && b && a.seg === b.seg && a.page === b.page && a.idx === b.idx;

// Segmente für einen Bereich bauen; bei eingeschalteter Spielfolge werden
// Klammerbereiche nach ihren Nummern aufgefächert.
export function buildSegments(range, book, spielfolge) {
  const base = { bookId: book.id, pages: book.pages, label: range.label || '', piece: range.piece };
  const from = range.from, to = range.to;
  if (!spielfolge || !book.brackets || !book.brackets.length) {
    return [{ ...base, from, to }];
  }
  const inside = book.brackets
    .filter((b) => posCmp(b.start, from) >= 0 && posCmp(b.start, to) < 0)
    .sort((a, b) => posCmp(a.start, b.start));
  if (!inside.length) return [{ ...base, from, to }];

  // überlappende Klammern zu Gruppen zusammenfassen (eine Gruppe = ein Stück)
  const clusters = [];
  for (const b of inside) {
    const c = clusters[clusters.length - 1];
    if (c && posCmp(b.start, c.end) <= 0) {
      c.items.push(b);
      if (posCmp(b.end, c.end) > 0) c.end = b.end;
    } else {
      clusters.push({ start: b.start, end: b.end, items: [b] });
    }
  }
  const segs = [];
  let cur = from;
  for (const c of clusters) {
    if (posCmp(cur, c.start) < 0) segs.push({ ...base, from: cur, to: c.start });
    const seq = [];
    for (const b of c.items) for (const n of b.nums) seq.push({ n, b });
    seq.sort((a, b) => a.n - b.n);
    seq.forEach((e, i) => {
      segs.push({
        ...base, from: e.b.start, to: e.b.end,
        section: { no: e.n, index: i + 1, count: seq.length, nextNo: seq[i + 1] ? seq[i + 1].n : null },
      });
    });
    cur = posCmp(c.end, cur) > 0 ? c.end : cur;
  }
  if (posCmp(cur, to) < 0) segs.push({ ...base, from: cur, to });
  return segs;
}
