// MusicXML (z. B. aus einer Notenscanner-App) einlesen und auf die Notenzeilen der Seite legen.
//
// Die Datei kennt Töne, Rhythmus und Stimmen, aber meist keine Lage auf der Seite. Darum:
// Takte der Reihe nach auf die erkannten Takte der Zeilen verteilen, jede Note an ihren
// Zeitpunkt im Takt setzen und auf den nächsten erkannten Notenkopf gleicher Höhe rücken.
import { yOfStep } from './omr.js';

const LETTER = { C: 0, D: 1, E: 2, F: 3, G: 4, A: 5, B: 6 };
const BASE = { treble: 4 * 7 + 2, bass: 2 * 7 + 4 };   // unterste Linie: e' bzw. G (wie omr.js)
const TYPE = { whole: 4, half: 2, quarter: 1, eighth: 0.5, '16th': 0.25, '32nd': 0.125, breve: 8 };

// → { staves: [{clef}], measures: [{len, notes:[{staff, t, dur, base, dot, rest, letter, oct, alter, acc, stem, voice, tie}]}] }
export function parseMusicXML(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('Datei ist keine lesbare MusicXML');
  const parts = [...doc.querySelectorAll('score-partwise > part')];
  if (!parts.length) throw new Error('Keine Stimmen in der Datei (nur „partwise“-MusicXML wird unterstützt)');
  const staves = [];
  const measures = [];
  for (const part of parts) {
    const first = part.querySelector('attributes staves');
    const nSt = first ? Number(first.textContent) || 1 : 1;
    const base = staves.length;
    for (let s = 0; s < nSt; s++) staves.push({ clef: 'treble' });
    let div = 1;
    [...part.querySelectorAll(':scope > measure')].forEach((m, mi) => {
      const meas = measures[mi] || (measures[mi] = { len: 0, notes: [] });
      let t = 0, lastStart = 0;
      for (const e of m.children) {
        if (e.tagName === 'attributes') {
          const d = e.querySelector('divisions'); if (d) div = Number(d.textContent) || div;
          for (const c of e.querySelectorAll('clef')) {
            const k = base + (Number(c.getAttribute('number') || 1) - 1);
            const sign = (c.querySelector('sign') || {}).textContent;
            if (staves[k]) staves[k].clef = sign === 'F' ? 'bass' : 'treble';
          }
        } else if (e.tagName === 'backup') {
          t -= Number(e.querySelector('duration').textContent) / div;
        } else if (e.tagName === 'forward') {
          t += Number(e.querySelector('duration').textContent) / div;
        } else if (e.tagName === 'note') {
          if (e.querySelector('grace')) continue;
          const chord = !!e.querySelector('chord');
          const dur = Number((e.querySelector('duration') || {}).textContent || 0) / div;
          const at = chord ? lastStart : t;
          const type = (e.querySelector('type') || {}).textContent;
          const dot = e.querySelectorAll('dot').length;
          const n = {
            staff: base + (Number((e.querySelector('staff') || {}).textContent || 1) - 1),
            t: at, dur, base: TYPE[type] || dur / (dot ? 1.5 : 1), dot: dot > 0,
            voice: (e.querySelector('voice') || {}).textContent || '1',
            stem: (e.querySelector('stem') || {}).textContent || '',
            tie: [...e.querySelectorAll('tie')].some((x) => x.getAttribute('type') === 'stop'),
            tri: !!e.querySelector('time-modification'),
          };
          const p = e.querySelector('pitch');
          if (e.querySelector('rest') || !p) n.rest = true;
          else {
            n.letter = LETTER[p.querySelector('step').textContent];
            n.oct = Number(p.querySelector('octave').textContent);
            n.alter = Number((p.querySelector('alter') || {}).textContent || 0);
            const acc = (e.querySelector('accidental') || {}).textContent;
            if (acc === 'sharp' || acc === 'flat' || acc === 'natural') n.acc = acc;
          }
          meas.notes.push(n);
          if (!chord) { lastStart = t; t += dur; }
          meas.len = Math.max(meas.len, at + dur);
        }
      }
    });
  }
  return { staves, measures };
}

// Takte einer erkannten Zeile: Kanten aus den Taktstrichen (doppelte zusammengefasst)
function measureEdges(band) {
  const xs = [...(band.bars || [])].sort((a, b) => a - b).filter((x, j, a) => !j || x - a[j - 1] > 0.012);
  const notes = band.notes.filter((n) => !n.rest);
  const left = band.left != null ? band.left : Math.min(xs[0] != null ? xs[0] : 1, ...notes.map((n) => n.x - 0.03));
  const edges = [left, ...xs.filter((x) => x > left + 0.02)];
  const right = Math.max(...notes.map((n) => n.x + 0.02), edges[edges.length - 1]);
  if (right - edges[edges.length - 1] > 0.04) edges.push(right);   // Schlussstrich nicht erkannt
  return edges;
}

// Legt die Takte auf die Zeilen (bands: [{page, bi, band}] in Spielreihenfolge).
// Liefert { perBand: Map('page|bi' → notes), warn }
export function placeMusicXML(mx, bands) {
  const slots = [];
  for (const b of bands) {
    const e = measureEdges(b.band);
    for (let j = 0; j + 1 < e.length; j++) slots.push({ ...b, x0: e[j], x1: e[j + 1] });
  }
  // Übersehene oder überzählige Taktstriche ausgleichen: breitesten Takt teilen bzw. schmalsten anhängen
  const want = mx.measures.length;
  for (let guard = 0; guard < 20 && slots.length !== want && slots.length; guard++) {
    const ws = slots.map((s) => s.x1 - s.x0).sort((a, b) => a - b);
    const med = ws[Math.floor(ws.length / 2)];
    if (slots.length < want) {
      let i = 0;
      slots.forEach((s, j) => { if (s.x1 - s.x0 > slots[i].x1 - slots[i].x0) i = j; });
      if (slots[i].x1 - slots[i].x0 < med * 1.5) break;
      // Taktstrich hinter so vielen erkannten Notenspalten, wie der Takt in der Datei Zeitpunkte hat
      const s = slots[i];
      let mid = (s.x0 + s.x1) / 2;
      const m = mx.measures[i];
      if (m) {
        const n = new Set(m.notes.filter((q) => !q.rest && q.staff === 0).map((q) => q.t)).size;
        const xs = s.band.notes.filter((r) => !r.rest && r.staff === 0 && r.x > s.x0 && r.x < s.x1).map((r) => r.x).sort((a, b) => a - b);
        const cols = xs.filter((x, j) => !j || x - xs[j - 1] > 0.016);
        if (n > 0 && cols.length > n) mid = (cols[n - 1] + cols[n]) / 2;
      }
      slots.splice(i, 1, { ...s, x1: mid }, { ...s, x0: mid });
    } else {
      let i = -1;
      slots.forEach((s, j) => {
        const nb = (j > 0 && slots[j - 1].page === s.page && slots[j - 1].bi === s.bi) || (j + 1 < slots.length && slots[j + 1].page === s.page && slots[j + 1].bi === s.bi);
        if (nb && (i < 0 || s.x1 - s.x0 < slots[i].x1 - slots[i].x0)) i = j;
      });
      if (i < 0 || slots[i].x1 - slots[i].x0 > med * 0.6) break;
      const s = slots[i];
      const j = i > 0 && slots[i - 1].page === s.page && slots[i - 1].bi === s.bi ? i - 1 : i + 1;
      const a = Math.min(i, j);
      slots.splice(a, 2, { ...slots[a], x0: Math.min(slots[a].x0, slots[a + 1].x0), x1: Math.max(slots[a].x1, slots[a + 1].x1) });
    }
  }
  let warn = '';
  if (slots.length !== mx.measures.length) {
    warn = `Takte passen nicht genau: Datei ${mx.measures.length}, auf den Seiten erkannt ${slots.length}.`;
  }
  const perBand = new Map();
  const offset = new Map();   // Zeit seit Zeilenanfang
  const count = Math.min(slots.length, mx.measures.length);
  for (let i = 0; i < count; i++) {
    const m = mx.measures[i], sl = slots[i], band = sl.band;
    const key = sl.page + '|' + sl.bi;
    if (!perBand.has(key)) perBand.set(key, []);
    const out = perBand.get(key);
    const t0 = offset.get(key) || 0;
    const len = m.len || 4;
    offset.set(key, t0 + len);
    const w = sl.x1 - sl.x0, pad = Math.min(0.03, w * 0.12);
    // je System: Zeitpunkte der Reihe nach den erkannten Notenspalten zuordnen (immer weiter nach rechts)
    const groups = new Map();
    for (const n of m.notes) {
      const k = n.staff + '|' + n.t;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(n);
    }
    const xOf = new Map();
    for (const sIdx of new Set(m.notes.map((n) => n.staff))) {
      const k = Math.min(sIdx, band.staves.length - 1);
      const clef = (mx.staves[sIdx] || {}).clef || (band.staves[k] || {}).clef || 'treble';
      const heads = band.notes.filter((r) => !r.rest && r.staff === k && r.x > sl.x0 && r.x < sl.x1).sort((p, q) => p.x - q.x);
      const cols = [];
      for (const r of heads) {
        const c = cols[cols.length - 1];
        if (c && r.x - c.x < 0.016) c.steps.push(r.step); else cols.push({ x: r.x, steps: [r.step] });
      }
      const times = [...groups.entries()].filter(([key]) => Number(key.split('|')[0]) === sIdx)
        .map(([, ns]) => ns).sort((p, q) => p[0].t - q[0].t);
      const pitchedTimes = times.filter((ns) => ns.some((n) => !n.rest));
      const start = cols.length ? cols[0].x : sl.x0 + pad;
      const est = (t) => start + (t / len) * Math.max(0.01, sl.x1 - start - pad);
      if (cols.length === pitchedTimes.length) {
        pitchedTimes.forEach((ns, j) => xOf.set(ns, cols[j].x));
      } else {
        let last = -1, ci = 0;
        for (const ns of pitchedTimes) {
          const steps = ns.filter((n) => !n.rest).map((n) => n.oct * 7 + n.letter - BASE[clef]);
          const e = est(ns[0].t);
          let best = null, bd = Infinity;
          for (let j = ci; j < cols.length; j++) {
            const c = cols[j];
            if (c.x <= last + 0.002) continue;
            const miss = steps.some((st) => c.steps.some((r) => Math.abs(r - st) <= 1)) ? 0 : 0.02;
            const d = Math.abs(c.x - e) + miss;
            if (d < bd) { bd = d; best = j; }
          }
          if (best != null && bd < w * 0.35) { xOf.set(ns, cols[best].x); last = cols[best].x; ci = best + 1; }
          else { const x = Math.max(e, last + 0.01); xOf.set(ns, x); last = x; }
        }
      }
      for (const ns of times) if (!xOf.has(ns)) xOf.set(ns, est(ns[0].t));
    }
    for (const ns of groups.values()) {
      const k = Math.min(ns[0].staff, band.staves.length - 1);
      const st = band.staves[k];
      if (!st) continue;
      const clef = (mx.staves[ns[0].staff] || {}).clef || st.clef || 'treble';
      const x = xOf.get(ns);
      const pitched = ns.filter((n) => !n.rest).sort((a, b) => (b.oct * 7 + b.letter) - (a.oct * 7 + a.letter));
      for (const n of ns) {
        const o = { x, staff: k, t: t0 + n.t, dur: n.dur, base: n.base, dot: n.dot, band: sl.bi, mx: 1 };
        if (n.tri) o.tri = true;
        if (n.rest) {
          Object.assign(o, { rest: true, step: 4, y: yOfStep(st, 4) });
        } else {
          const step = n.oct * 7 + n.letter - BASE[clef];
          let voice = n.stem === 'up' ? 'up' : n.stem === 'down' ? 'down' : 'both';
          if (voice === 'both' && pitched.length > 1) voice = n === pitched[0] ? 'up' : n === pitched[pitched.length - 1] ? 'down' : 'both';
          Object.assign(o, { step, y: yOfStep(st, step), mAlter: n.alter, hollow: n.base >= 2, voice });
          if (n.acc) o.acc = n.acc;
          if (n.tie) o.tie = true;
        }
        out.push(o);
      }
    }
  }
  return { perBand, warn };
}
