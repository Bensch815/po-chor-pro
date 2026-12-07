// Stelle vorspielen: erkannte Noten (omr.js) mit einem einfachen Blechbläser-Klang abspielen.
// Bedienfeld oben: ▶/⏸, Schleife, Tempo, Stimmen (alle / nur oben / nur unten), Korrigieren, ✕.
// Die erkannten Noten liegen grün über den gedruckten – so fallen Fehler sofort auf.
// Im Korrigier-Modus: Note ziehen = Tonhöhe ändern, leere Stelle im System antippen = Note einfügen,
// Note antippen = Werkzeuge (♯ ♭ ♮, Notenwert, Punkt, Triole, löschen). Korrekturen werden gespeichert.
import { parseMusicXML, placeMusicXML } from './musicxml.js';
import { el, toast } from './ui.js';
import { recognizePage, schedule, fixOf, applyPitch, stepAtY, yOfStep } from './omr.js';
import { getBands } from './lines.js';
import { posCmp } from './stream.js';

let actx = null;
const audio = () => (actx = actx || new (window.AudioContext || window.webkitAudioContext)());
const GREEN = 'rgba(0,160,60,0.8)';
const ACC = { sharp: '♯', flat: '♭', natural: '♮' };
const ALTER = { sharp: 1, flat: -1, natural: 0 };
const VOICES = [['all', 'Gesamt'], ['top', 'oberes System'], ['bottom', 'unteres System'],
  ['S', 'oben ↑ (Sopran)'], ['A', 'oben ↓ (Alt)'], ['T', 'unten ↑ (Tenor)'], ['B', 'unten ↓ (Bass)']];
// passt eine Note zur gewählten Stimme? Noten ohne Halsangabe gehören zu beiden Stimmen
function inVoice(sel, n) {
  if (sel === 'all') return true;
  const top = n.staff === 0, bottom = n.staff === n.nStaves - 1;
  if (sel === 'top') return n.nStaves < 2 || top;
  if (sel === 'bottom') return n.nStaves < 2 || bottom;
  const v = n.voice || 'both';
  const sys = sel === 'S' || sel === 'A' ? top : bottom;
  const dir = sel === 'S' || sel === 'T' ? 'up' : 'down';
  return sys && (v === 'both' || v === dir);
}

export class Player {
  constructor(viewer) {
    this.v = viewer;
    this.lists = [];
    this.pages = new Map();       // Seite → Erkennung (mit Korrekturen)
    this.bpm = 80; this.loop = true; this.voices = 'all';
    this.nodes = []; this.playing = false;
    this.editing = false; this.sel = null;
    this.build();
  }

  build() {
    const b = (label, fn, title) => el('button', { class: 'btn', title: title || '', onclick: fn }, label);
    this.playBtn = b('▶', () => (this.playing ? this.stop() : this.play()), 'Abspielen / Anhalten');
    this.loopBtn = b('⟲ Schleife', () => { this.loop = !this.loop; this.sync(); });
    this.bpmEl = el('span', { class: 'pl-bpm' });
    this.voiceSel = el('select', { class: 'pl-voices', title: 'Welche Stimmen vorspielen',
      onchange: () => { this.voices = this.voiceSel.value; this.sync(); this.drawMarks(); if (this.playing) { this.stop(); this.play(); } } },
      ...VOICES.map(([k, label]) => el('option', { value: k }, label)));
    this.voiceBtn = this.voiceSel;
    this.editBtn = b('✎ Korrigieren', () => this.setEditing(!this.editing), 'Erkannte Noten verschieben, ergänzen, löschen');
    this.info = el('div', { class: 'pl-info' });
    // Werkzeuge für die gewählte Note
    const t = (label, fn, title) => el('button', { class: 'btn pl-tool', title: title || '', onclick: fn }, label);
    this.tools = el('div', { class: 'pl-row pl-tools', hidden: true },
      t('♯', () => this.setAcc('sharp'), 'Kreuz'), t('♭', () => this.setAcc('flat'), 'b'), t('♮', () => this.setAcc('natural'), 'Auflösungszeichen'),
      t('–', () => this.setAcc(null), 'kein Versetzungszeichen (Tonart gilt)'),
      el('span', { class: 'pl-sep' }),
      t('𝅝', () => this.setBase(4), 'Ganze'), t('𝅗𝅥', () => this.setBase(2), 'Halbe'), t('♩', () => this.setBase(1), 'Viertel'),
      t('♪', () => this.setBase(0.5), 'Achtel'), t('𝅘𝅥𝅯', () => this.setBase(0.25), 'Sechzehntel'),
      t('•', () => this.toggle('dot'), 'Punktiert'), t('3', () => this.toggle('tri'), 'Triole'),
      t('𝄽', () => this.toggleRest(), 'Pause statt Note (gleicher Wert)'),
      this.stemBtn = t('Hals ↑', () => this.cycleStem(), 'Halsrichtung: ↑ obere Stimme (Sopran/Tenor), ↓ untere Stimme (Alt/Bass), ↕ beide'),
      el('span', { class: 'pl-sep' }),
      t('🗑', () => this.remove(), 'Note löschen'));
    this.resetBtn = el('button', { class: 'btn pl-reset', hidden: true, onclick: () => this.resetFixes() }, 'Korrekturen verwerfen');
    this.mxBtn = el('button', { class: 'btn pl-reset', onclick: () => this.importMusicXML(),
      title: 'Noten aus einer Notenscanner-App (MusicXML-Datei) übernehmen' }, 'MusicXML übernehmen …');
    this.panel = el('div', { class: 'player', hidden: true },
      el('div', { class: 'pl-row' },
        this.playBtn, this.loopBtn,
        b('−', () => this.setBpm(this.bpm - 5)), this.bpmEl, b('+', () => this.setBpm(this.bpm + 5)),
        this.voiceBtn, this.editBtn,
        b('Ganzes Stück', () => { this.stop(); this.v.playPiece(); }, 'Das ganze Stück vorspielen'),
        b('⇅', () => this.panel.classList.toggle('bottom'), 'Bedienfeld oben/unten'),
        b('✕', () => this.close(), 'Schließen')),
      this.tools, this.info, el('div', { class: 'pl-row' }, this.mxBtn, this.resetBtn));
    this.overlay = el('canvas', { class: 'pl-overlay' });
    this.v.root.append(this.overlay, this.panel);
    this.bindEdit();
    this.sync();
  }

  sync() {
    this.playBtn.textContent = this.playing ? '⏸' : '▶';
    this.loopBtn.classList.toggle('on', this.loop);
    this.editBtn.classList.toggle('on', this.editing);
    this.bpmEl.textContent = `♩ = ${this.bpm}`;
    this.voiceSel.value = this.voices;
    if (this.sel) this.stemBtn.textContent = 'Hals ' + ({ up: '↑', down: '↓' }[this.sel.voice] || '↕');
    this.tools.hidden = !(this.editing && this.sel);
    this.overlay.classList.toggle('editing', this.editing && !this.panel.hidden);
    this.resetBtn.hidden = ![...this.pages.values()].some((r) => r.edited);
    this.info.textContent = this.editing
      ? 'Note ziehen = Tonhöhe · Note antippen = Werkzeuge · leere Stelle im System = neue Note · zwei Finger = verschieben · rot = Takt geht nicht auf'
      : this.infoText || '';
  }

  setBpm(v) {
    this.bpm = Math.max(30, Math.min(200, v));
    this.sync();
    if (this.playing) { this.stop(); this.play(); }
  }

  // Bereich auf einer Seite (Kästchen) erkennen
  async openRegion(bx) {
    const x0 = Math.min(bx.x0, bx.x1), x1 = Math.max(bx.x0, bx.x1), y0 = Math.min(bx.y0, bx.y1), y1 = Math.max(bx.y0, bx.y1);
    this.spec = {
      bookId: bx.bookId, pages: [bx.page], label: `S. ${bx.page}`,
      // Zeile gehört dazu, wenn das Kästchen sie berührt; Noten nach Lage
      keep: (page, i, band, n) => {
        if (n.added) return true;
        const tol = (band.sPage || 0.01) * 0.6;
        return n.x >= x0 && n.x <= x1 && n.y >= y0 - tol && n.y <= y1 + tol;
      },
      area: (page, x, y) => x >= x0 - 0.02 && x <= x1 + 0.02 && y >= y0 - 0.03 && y <= y1 + 0.03,
    };
    await this.load(true);
  }

  // Ganzes Stück (von–bis) erkennen
  async openRange(bookId, from, to, label) {
    const pages = [];
    for (let p = from.page; p <= Math.min(to.page, from.page + 12); p++) pages.push(p);
    const bandsOf = new Map();
    for (const p of pages) bandsOf.set(p, await getBands(bookId, p));
    const inRange = (p, i) => {
      const b = bandsOf.get(p)[i];
      return b && posCmp({ page: p, y: b.staffBottom }, from) >= 0 && posCmp({ page: p, y: b.staffTop }, to) < 0;
    };
    this.spec = {
      bookId, pages, label,
      keep: (p, i) => inRange(p, i),
      inBand: (p, i) => inRange(p, i),
      area: (p, x, y) => bandsOf.has(p) && bandsOf.get(p).some((b, i) => inRange(p, i) && y >= b.y0 && y <= b.y1),
    };
    await this.load(true);
  }

  book() { return this.v.books.get(this.spec.bookId); }

  async load(autoplay) {
    const book = this.book();
    this.pages = new Map();
    for (const p of this.spec.pages) {
      if (this.spec.pages.length > 1) toast(`Noten werden erkannt … Seite ${p}`, 1500);
      else toast('Noten werden erkannt …', 1500);
      this.pages.set(p, await recognizePage(this.spec.bookId, p, book && book.omrFix ? book.omrFix[p] : null));
    }
    this.rebuild();
    const all = this.lists.flat();
    if (!all.length && !this.editing) { toast('Hier wurden keine Noten erkannt.', 3000); }
    const res = this.pages.get(this.spec.pages[0]) || [];
    const st = (res.find((b) => b.staves && b.staves.length) || { staves: [] }).staves;
    const keys = st.map((s) => (s.clef === 'treble' ? '𝄞' : '𝄢') + (s.key ? ' ' + s.key : '')).join(' · ');
    const pc = all.some((n) => n.mx) ? ', aus MusicXML' : '';
    this.infoText = `${this.spec.label}: ${all.length} Noten erkannt${keys ? ' (' + keys + ')' : ''}${pc} – grün = erkannt. Stimmt etwas nicht: ✎ Korrigieren.`;
    this.bpm = (this.v.metro && this.v.metro.bpm) || this.bpm;
    this.panel.hidden = false;
    this.sync();
    this.drawMarks();
    if (autoplay && all.length) this.play();
  }

  // Notenlisten (je Zeile) aus den erkannten Seiten neu zusammenstellen
  rebuild() {
    this.lists = [];
    for (const [p, res] of this.pages) {
      res.forEach((band, i) => {
        const ns = band.notes.filter((n) => this.spec.keep(p, i, band, n));
        for (const n of band.notes) { n.page = p; n.bookId = this.spec.bookId; n.nStaves = band.staves.length; n.bi = i; }
        if (ns.length) { ns.sPage = band.sPage; this.lists.push(ns); }
      });
    }
  }

  filtered() {
    return this.lists.map((l) => l.filter((n) => inVoice(this.voices, n))).filter((l) => l.length);
  }

  play() {
    const ctx = audio();
    if (ctx.state === 'suspended') ctx.resume();
    const { events, length } = schedule(this.filtered());
    if (!events.length) return;
    const spb = 60 / this.bpm, t0 = ctx.currentTime + 0.12;
    const master = ctx.createGain();
    master.gain.value = 0.5;
    master.connect(ctx.destination);
    this.master = master;
    for (const e of events) if (!e.note.rest) this.voice(ctx, master, this.freq(e.midi), t0 + e.t * spb, Math.max(0.12, e.dur * spb * 0.95));
    this.playing = true;
    this.sync();
    this.cursor = { t0, spb, events, length };
    const tick = () => {
      if (!this.playing) return;
      const t = (audio().currentTime - t0) / spb;
      if (t >= length) {
        this.cleanup();
        if (this.loop) { this.play(); return; }
        this.playing = false; this.sync(); this.drawMarks(); return;
      }
      this.drawMarks(t);
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  freq(midi) { return ((this.v.metro && this.v.metro.a4) || 443) * 2 ** ((midi - 69) / 12); }

  // einzelnen Ton kurz anspielen (beim Korrigieren)
  preview(notes) {
    const ctx = audio();
    if (ctx.state === 'suspended') ctx.resume();
    const g = ctx.createGain(); g.gain.value = 0.5; g.connect(ctx.destination);
    for (const n of notes) if (n.midi && !n.rest) this.voice(ctx, g, this.freq(n.midi), ctx.currentTime + 0.02, 0.5);
  }

  // Blechbläser-ähnlich: zwei leicht verstimmte Sägezähne, Filter öffnet beim Anblasen
  voice(ctx, out, f, t, d) {
    const g = ctx.createGain(), flt = ctx.createBiquadFilter();
    flt.type = 'lowpass'; flt.Q.value = 2;
    const o1 = ctx.createOscillator(), o2 = ctx.createOscillator();
    o1.type = 'sawtooth'; o2.type = 'sawtooth';
    o1.frequency.value = f; o2.frequency.value = f * 1.004;
    const vib = ctx.createOscillator(), vg = ctx.createGain();
    vib.frequency.value = 5; vg.gain.value = f * 0.003;
    vib.connect(vg); vg.connect(o1.frequency); vg.connect(o2.frequency);
    o1.connect(flt); o2.connect(flt); flt.connect(g); g.connect(out);
    const peak = 0.11;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(peak, t + 0.04);
    g.gain.setValueAtTime(peak * 0.85, t + Math.max(0.05, d - 0.06));
    g.gain.linearRampToValueAtTime(0, t + d);
    flt.frequency.setValueAtTime(f * 1.5, t);
    flt.frequency.linearRampToValueAtTime(f * 6, t + 0.06);
    flt.frequency.linearRampToValueAtTime(f * 3.5, t + 0.25);
    for (const o of [o1, o2, vib]) { o.start(t); o.stop(t + d + 0.05); }
    this.nodes.push(o1, o2, vib);
  }

  cleanup() {
    cancelAnimationFrame(this.raf);
    for (const n of this.nodes) { try { n.stop(); } catch (_) {} }
    this.nodes = [];
    if (this.master) { try { this.master.disconnect(); } catch (_) {} this.master = null; }
  }

  stop() {
    this.playing = false;
    this.cleanup();
    this.sync();
    this.drawMarks();
  }

  close() {
    this.stop();
    this.setEditing(false);
    this.panel.hidden = true;
    this.lists = [];
    this.pages = new Map();
    this.sync();
    this.drawMarks();
  }

  // ---------- Korrigieren ----------
  setEditing(on) {
    this.editing = on;
    if (!on) this.sel = null;
    if (on && this.playing) this.stop();
    this.sync();
    this.drawMarks();
  }

  // Noten im selben Akkord (gleiche Zeile, gleiches System, fast gleiche x-Lage)
  chordOf(n) {
    const band = this.pages.get(n.page)[n.bi];
    const tol = (band.sPage || 0.01) * 0.6;
    return band.notes.filter((m) => m.staff === n.staff && Math.abs(m.x - n.x) < tol);
  }

  setAcc(kind) {
    const n = this.sel;
    if (!n) return;
    const band = this.pages.get(n.page)[n.bi];
    const v = kind == null ? null : ALTER[kind];
    n.acc = kind || undefined;
    n.mAlter = v;
    // gilt bis zum nächsten Taktstrich für dieselbe Tonstufe
    const nextBar = (band.bars || []).filter((x) => x > n.x + 0.002).sort((a, b) => a - b)[0] ?? 2;
    for (const m of band.notes) {
      if (m !== n && m.staff === n.staff && m.step === n.step && m.x > n.x && m.x < nextBar && !m.acc) m.mAlter = v;
    }
    this.changed(n.page, [n]);
  }

  baseOf(n) {
    if (n.base) return n.base;
    let d = n.dur;
    if (n.tri) d = d * 1.5;
    const plain = [0.25, 0.5, 1, 2, 4].find((b) => Math.abs(b - d) < 0.01);
    if (plain) return plain;
    n.dot = true;
    return d / 1.5;
  }
  setDur(n) { n.dur = n.base * (n.dot ? 1.5 : 1) * (n.tri ? 2 / 3 : 1); n.hollow = n.base >= 2; }

  setBase(b) {
    if (!this.sel) return;
    for (const n of this.chordOf(this.sel)) { this.baseOf(n); n.base = b; this.setDur(n); }
    this.changed(this.sel.page, []);
  }

  toggle(flag) {
    if (!this.sel) return;
    const on = !this.sel[flag];
    for (const n of this.chordOf(this.sel)) { n.base = this.baseOf(n); n[flag] = on; if (flag === 'tri') delete n.triAt; this.setDur(n); }
    this.changed(this.sel.page, []);
  }

  // Halsrichtung = Stimme: ↑ Sopran/Tenor, ↓ Alt/Bass, ↕ beide
  cycleStem() {
    const n = this.sel;
    if (!n) return;
    n.voice = { up: 'down', down: 'both' }[n.voice] || 'up';
    this.changed(n.page, []);
  }

  toggleRest() {
    const n = this.sel;
    if (!n) return;
    n.base = this.baseOf(n);
    n.rest = !n.rest;
    // Pause in die Mitte des Systems setzen
    if (n.rest) { const st = this.pages.get(n.page)[n.bi].staves[n.staff]; n.step = 4; n.y = yOfStep(st, 4); n.mAlter = null; n.acc = undefined; }
    this.changed(n.page, n.rest ? [] : [n]);
  }

  remove() {
    const n = this.sel;
    if (!n) return;
    const band = this.pages.get(n.page)[n.bi];
    band.notes = band.notes.filter((m) => m !== n);
    this.sel = null;
    this.changed(n.page, []);
  }

  // MusicXML (z. B. aus „Sheet Music Scanner“) einlesen und auf die Zeilen dieses Stücks legen
  async importMusicXML() {
    if (!this.spec || !this.spec.inBand) { toast('Bitte zuerst „Ganzes Stück“ vorspielen, dann die Datei übernehmen.', 3500); return; }
    const file = await new Promise((resolve) => {
      const input = el('input', { type: 'file', accept: '.musicxml,.xml,application/vnd.recordare.musicxml+xml,text/xml', hidden: true });
      input.onchange = () => resolve(input.files[0] || null);
      document.body.append(input); input.click();
      setTimeout(() => input.remove(), 60000);
    });
    if (!file) return;
    if (/\.mxl$/i.test(file.name)) { toast('Bitte als unkomprimierte MusicXML (.musicxml) exportieren.', 4000); return; }
    let mx;
    try { mx = parseMusicXML(await file.text()); } catch (e) { toast(e.message, 4000); return; }
    const bands = [];
    // an der reinen Erkennung ausrichten (nicht an früheren Korrekturen)
    for (const p of this.spec.pages) (await recognizePage(this.spec.bookId, p, null)).forEach((band, bi) => { if (this.spec.inBand(p, bi) && band.staves.length) bands.push({ page: p, bi, band }); });
    const { perBand, warn } = placeMusicXML(mx, bands);
    if (!perBand.size) { toast('Die Datei ließ sich keiner Notenzeile zuordnen.', 4000); return; }
    const book = this.book();
    book.omrFix = book.omrFix || {};
    for (const p of this.spec.pages) {
      const res = this.pages.get(p);
      if (!res) continue;
      const fix = book.omrFix[p] ? [...book.omrFix[p]] : [];   // andere Zeilen bleiben, wie sie sind
      let any = false;
      res.forEach((_, bi) => { const ns = perBand.get(p + '|' + bi); if (ns) { fix[bi] = ns; any = true; } });
      if (any) book.omrFix[p] = fix;
    }
    await this.v.save(book);
    this.sel = null;
    await this.load(false);
    toast(warn ? warn + ' Bitte prüfen.' : `MusicXML übernommen: ${mx.measures.length} Takte`, warn ? 6000 : 3000);
  }

  async resetFixes() {
    const book = this.book();
    if (!book || !book.omrFix) return;
    for (const p of this.spec.pages) delete book.omrFix[p];
    await this.v.save(book);
    this.sel = null;
    await this.load(false);
    toast('Korrekturen verworfen – wieder die ursprüngliche Erkennung');
  }

  // nach jeder Änderung: Tonhöhen neu, speichern, neu zeichnen, Ton anspielen
  changed(page, previewNotes) {
    const res = this.pages.get(page);
    for (const band of res) applyPitch(band);
    res.edited = true;
    for (const b of res) b.edited = true;
    this.rebuild();
    this.sync();
    this.drawMarks();
    if (previewNotes.length) this.preview(previewNotes);
    clearTimeout(this._saveT);
    this._saveT = setTimeout(async () => {
      const book = this.book();
      if (!book) return;
      book.omrFix = book.omrFix || {};
      for (const [p, r] of this.pages) if (r.edited) book.omrFix[p] = fixOf(r);
      await this.v.save(book);
    }, 500);
  }

  // Bildschirm → Seite; gibt Seite, Lage und die Zeile mit Liniensystemen
  hit(cx, cy) {
    const pos = this.v.screenToPage(cx, cy);
    if (!pos || pos.bookId !== this.spec.bookId || !this.pages.has(pos.page)) return null;
    return pos;
  }

  noteAt(cx, cy) {
    let best = null, bd = Infinity;
    for (const n of this.filtered().flat()) {
      const p = this.v.pageToScreen(n.bookId, n.page, n.x, n.y);
      if (!p) continue;
      const d = Math.hypot(p.x - cx, p.y - cy);
      const lim = Math.max(14, this.spaceOnScreen(n) * 1.1);
      if (d < lim && d < bd) { bd = d; best = n; }
    }
    return best;
  }

  spaceOnScreen(n) {
    const band = this.pages.get(n.page)[n.bi];
    const st = band.staves[n.staff];
    const a = this.v.pageToScreen(n.bookId, n.page, n.x, st.top), b = this.v.pageToScreen(n.bookId, n.page, n.x, st.bottom);
    return a && b ? (b.y - a.y) / 4 : 10;
  }

  bindEdit() {
    const cv = this.overlay;
    const ptrs = new Map();
    let drag = null, pan = null;
    const local = (e) => { const r = this.v.root.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    // Ereignisse nicht an die Ansicht weitergeben (dort würde ein Tipp blättern)
    for (const t of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'click', 'wheel']) {
      cv.addEventListener(t, (e) => { if (this.editing) e.stopPropagation(); });
    }
    cv.addEventListener('pointerdown', (e) => {
      if (!this.editing) return;
      e.preventDefault();
      try { cv.setPointerCapture(e.pointerId); } catch (_) {}
      ptrs.set(e.pointerId, local(e));
      if (ptrs.size === 2) {           // zwei Finger: Noten zeilenweise verschieben
        drag = null;
        pan = { y: [...ptrs.values()].reduce((a, p) => a + p.y, 0) / 2, acc: 0 };
        return;
      }
      const p = local(e);
      const n = this.noteAt(p.x, p.y);
      drag = { start: p, note: n, moved: false, step0: n ? n.step : 0, x0: n ? n.x : 0, cx: e.clientX, cy: e.clientY };
    });
    cv.addEventListener('pointermove', (e) => {
      if (!ptrs.has(e.pointerId)) return;
      ptrs.set(e.pointerId, local(e));
      if (pan && ptrs.size >= 2) {
        const y = [...ptrs.values()].slice(0, 2).reduce((a, p) => a + p.y, 0) / 2;
        pan.acc += y - pan.y; pan.y = y;
        if (Math.abs(pan.acc) > 60) { this.v.lineStep(pan.acc < 0 ? 1 : -1); pan.acc = 0; }
        return;
      }
      if (!drag || !drag.note) return;
      const p = local(e), n = drag.note;
      const sp = this.spaceOnScreen(n);
      const dy = p.y - drag.start.y, dx = p.x - drag.start.x;
      if (!drag.moved && Math.hypot(dx, dy) < sp * 0.4) return;
      drag.moved = true;
      const band = this.pages.get(n.page)[n.bi], st = band.staves[n.staff];
      const step = drag.step0 - Math.round(dy / (sp / 2));
      const a = this.v.pageToScreen(n.bookId, n.page, 0, n.y), b = this.v.pageToScreen(n.bookId, n.page, 1, n.y);
      const nx = Math.abs(dx) > sp && a && b ? drag.x0 + dx / (b.x - a.x) : drag.x0;
      if (step !== n.step || nx !== n.x) {
        const stepChanged = step !== n.step;
        n.step = step; n.y = yOfStep(st, step); n.x = nx;
        if (!n.acc) n.mAlter = null;
        applyPitch(band);
        if (stepChanged) this.preview([n]);
        this.drawMarks();
      }
    });
    const up = (e) => {
      if (!ptrs.has(e.pointerId)) return;
      ptrs.delete(e.pointerId);
      if (pan) { if (!ptrs.size) pan = null; return; }
      if (!drag) return;
      const d = drag; drag = null;
      if (d.note && d.moved) { this.sel = d.note; this.changed(d.note.page, []); return; }
      if (d.note) {                    // antippen: auswählen (und anspielen)
        this.sel = this.sel === d.note ? null : d.note;
        if (this.sel) this.preview(this.chordOf(this.sel));
        this.sync(); this.drawMarks();
        return;
      }
      // leere Stelle: im System eine Viertelnote einfügen
      const pos = this.hit(d.cx, d.cy);
      if (!pos || !this.spec.area(pos.page, pos.x, pos.y)) { this.sel = null; this.sync(); this.drawMarks(); return; }
      const res = this.pages.get(pos.page);
      let target = null;
      res.forEach((band, bi) => band.staves.forEach((st, k) => {
        const sp = (st.bottom - st.top) / 4;
        const dist = pos.y < st.top ? st.top - pos.y : pos.y > st.bottom ? pos.y - st.bottom : 0;
        if (dist < 2.5 * sp && (!target || dist < target.dist)) target = { band, bi, st, k, dist };
      }));
      if (!target) { this.sel = null; this.sync(); this.drawMarks(); return; }
      const step = stepAtY(target.st, pos.y);
      const n = { x: pos.x, y: yOfStep(target.st, step), staff: target.k, step, mAlter: null, dur: 1, base: 1, hollow: false, band: target.bi, added: true };
      target.band.notes.push(n);
      this.sel = n;
      this.changed(pos.page, [n]);
    };
    cv.addEventListener('pointerup', up);
    cv.addEventListener('pointercancel', up);
  }

  // Taktprüfung wie in capella-scan: Takte, deren Notenwerte nicht zur häufigsten Taktlänge passen
  measureCheck() {
    const segs = [];
    for (const [p, res] of this.pages) {
      res.forEach((band, i) => {
        const kept = band.notes.filter((n) => this.spec.keep(p, i, band, n));
        if (!kept.length) return;
        const bars = [...(band.bars || [])].sort((a, b) => a - b).filter((x, j, arr) => !j || x - arr[j - 1] > 0.01);
        const edges = [0, ...bars, 1];
        band.staves.forEach((st, k) => {
          const own = band.notes.filter((n) => n.staff === k);
          const mine = [];
          for (let j = 0; j + 1 < edges.length; j++) {
            const ns = own.filter((n) => n.x > edges[j] && n.x < edges[j + 1]);
            if (!ns.length) continue;
            ns.sPage = band.sPage;
            mine.push({ page: p, bi: i, st, x0: edges[j], x1: edges[j + 1], len: schedule([ns]).length });
          }
          if (mine.length) { mine[0].first = true; mine[mine.length - 1].last = true; }
          segs.push(...mine);
        });
      });
    }
    const count = new Map();
    for (const g of segs) { const k = Math.round(g.len * 100) / 100; count.set(k, (count.get(k) || 0) + 1); }
    const mode = [...count.entries()].sort((a, b) => b[1] - a[1])[0];
    if (!mode || mode[1] < 3) return [];
    // Auftakt am Zeilenanfang bzw. Schlusstakt nicht anmahnen, wenn sie kürzer sind
    return segs.filter((g) => Math.abs(g.len - mode[0]) > 0.02 && !((g.first || g.last) && g.len < mode[0]));
  }

  // Erkannte Noten grün über die gedruckten zeichnen; t = aktuelle Zeit (Viertel) → klingende Noten orange
  drawMarks(t = null) {
    const cv = this.overlay, v = this.v;
    const dpr = window.devicePixelRatio || 1;
    const cw = v.root.clientWidth, ch = v.root.clientHeight;
    if (cv.width !== Math.round(cw * dpr) || cv.height !== Math.round(ch * dpr)) {
      cv.width = Math.round(cw * dpr); cv.height = Math.round(ch * dpr);
      cv.style.width = cw + 'px'; cv.style.height = ch + 'px';
    }
    const ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, cv.width, cv.height);
    if (!this.lists || this.panel.hidden) return;
    ctx.save();
    ctx.scale(dpr, dpr);
    const active = new Set();
    if (t != null && this.cursor) for (const e of this.cursor.events) if (t >= e.t && t < e.t + e.dur) { active.add(e.note); if (e.tied) for (const m of e.tied) active.add(m); }
    const triDone = new Set();
    if (this.editing) {
      ctx.fillStyle = 'rgba(220,0,0,0.13)';
      const bid = this.spec.bookId;
      for (const g of this.measureCheck()) {
        const sp = (g.st.bottom - g.st.top) / 4;
        const a = v.pageToScreen(bid, g.page, g.x0, g.st.top - sp), b = v.pageToScreen(bid, g.page, g.x1, g.st.bottom + sp);
        if (a && b) ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y);
      }
    }
    // im Korrigier-Modus auch die Noten außerhalb des Kästchens? Nein – nur die gewählten.
    for (const n of this.filtered().flat()) {
      const p = v.pageToScreen(n.bookId, n.page, n.x, n.y);
      if (!p) continue;
      const sp = this.spaceOnScreen(n);
      const on = active.has(n), sel = n === this.sel;
      const col = on ? 'rgba(255,115,0,0.95)' : sel ? 'rgba(0,90,220,0.9)' : GREEN;
      ctx.fillStyle = col; ctx.strokeStyle = col;
      if (n.rest) {
        // Pausenzeichen selbst zeichnen (Notenschrift-Zeichen fehlen in vielen Schriften)
        const base = n.base || 1;
        ctx.lineWidth = Math.max(2, sp * 0.28); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
        const P2 = (pts) => { ctx.beginPath(); pts.forEach(([x, y], i) => (i ? ctx.lineTo(p.x + x * sp, p.y + y * sp) : ctx.moveTo(p.x + x * sp, p.y + y * sp))); ctx.stroke(); };
        if (base >= 4) ctx.fillRect(p.x - 0.6 * sp, p.y - sp, 1.2 * sp, 0.5 * sp);
        else if (base >= 2) ctx.fillRect(p.x - 0.6 * sp, p.y - 0.5 * sp, 1.2 * sp, 0.5 * sp);
        else if (base >= 1) P2([[-0.3, -1.5], [0.3, -0.8], [-0.2, -0.2], [0.3, 0.5], [-0.2, 0.4], [0.1, 1.2]]);
        else {
          P2([[0.4, -1], [-0.1, 1.2]]);
          const dots = base <= 0.25 ? [[-0.3, -0.8], [-0.45, 0]] : [[-0.3, -0.8]];
          for (const [x, y] of dots) { ctx.beginPath(); ctx.arc(p.x + x * sp, p.y + y * sp, sp * 0.3, 0, Math.PI * 2); ctx.fill(); }
        }
        if (n.dot) { ctx.beginPath(); ctx.arc(p.x + sp * 1.1, p.y - sp * 0.4, sp * 0.18, 0, Math.PI * 2); ctx.fill(); }
        continue;
      }
      // Kopf
      ctx.save();
      ctx.translate(p.x, p.y); ctx.rotate(-0.35);
      ctx.beginPath(); ctx.ellipse(0, 0, sp * 0.62, sp * 0.44, 0, 0, Math.PI * 2);
      if (n.hollow) { ctx.lineWidth = Math.max(1.5, sp * 0.18); ctx.stroke(); } else ctx.fill();
      ctx.restore();
      // Hals mit Fähnchen (zeigt den erkannten Notenwert)
      const c = { ...n };
      const base = n.base || this.baseOf(c);
      const dotted = n.base ? n.dot : c.dot;
      if (base < 4) {
        ctx.lineWidth = Math.max(1.2, sp * 0.12);
        const flags = base <= 0.25 ? 2 : base <= 0.5 ? 1 : 0;
        const dirs = n.voice === 'down' ? [1] : n.voice === 'both' ? [-1, 1] : [-1];
        for (const d of dirs) {            // d = -1 Hals nach oben (rechts), +1 nach unten (links)
          const sx = p.x - d * sp * 0.55, sy = p.y + d * sp * 3.2;
          ctx.beginPath(); ctx.moveTo(sx, p.y + d * sp * 0.1); ctx.lineTo(sx, sy); ctx.stroke();
          for (let f = 0; f < flags; f++) {
            const fy = sy - d * f * sp * 0.8;
            ctx.beginPath(); ctx.moveTo(sx, fy); ctx.quadraticCurveTo(sx + sp * 1.1, fy - d * sp * 0.9, sx + sp * 0.7, fy - d * sp * 1.8); ctx.stroke();
          }
        }
      }
      if (dotted) {
        ctx.beginPath(); ctx.arc(p.x + sp * 1.2, p.y - (n.step % 2 === 0 ? sp * 0.4 : 0), sp * 0.18, 0, Math.PI * 2); ctx.fill();
      }
      // Versetzungszeichen
      if (n.acc && ACC[n.acc]) {
        ctx.font = `bold ${Math.round(sp * 2.2)}px serif`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(ACC[n.acc], p.x - sp * 1.6, p.y);
      }
      // Triole
      if (n.tri) {
        const key = n.triAt ? n.triAt.join(',') : n.page + ':' + n.x.toFixed(3);
        if (!triDone.has(key)) {
          triDone.add(key);
          const q = n.triAt ? v.pageToScreen(n.bookId, n.page, n.triAt[0], n.triAt[1]) : { x: p.x, y: p.y - sp * 4 };
          if (q) {
            ctx.font = `bold ${Math.round(sp * 1.6)}px sans-serif`;
            ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
            ctx.fillStyle = GREEN;
            ctx.beginPath(); ctx.arc(q.x, q.y, sp * 1.1, 0, Math.PI * 2); ctx.strokeStyle = GREEN; ctx.lineWidth = 2; ctx.stroke();
            ctx.fillText('3', q.x, q.y);
          }
        }
      }
    }
    ctx.restore();
  }
}
