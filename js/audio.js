// MP3-Spieler zum Mitspielen (wie bei forScore): Aufnahme mit einem Stück verknüpfen,
// Tempo und Tonhöhe getrennt einstellbar, Abschnitt A–B in Schleife.
//
// Speicherung: Audiodatei als Blob im Store „files“ (Schlüssel „audio:<id>“),
// Liste der Aufnahmen in „settings“ unter „audios“: [{id, name, bookId, from, num, label, tempo, pitch, a, b}].
import { db } from './db.js';
import { el, toast, dialog, ask } from './ui.js';
import { PitchShifter } from './pitchshift.js';

const fileOf = (a) => a.file || a.id;
const newId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
export const listAudios = async () => (await db.get('settings', 'audios')) || [];
const saveAudios = (list) => db.put('settings', 'audios', list);

// Aufnahmen eines Buches entfernen (beim Löschen des Buches)
export async function forgetAudios(bookId) {
  const list = await listAudios();
  const keep = list.filter((a) => a.bookId !== bookId);
  for (const a of list) if (a.bookId === bookId && !keep.some((k) => fileOf(k) === fileOf(a))) await db.del('files', 'audio:' + fileOf(a));
  if (keep.length !== list.length) await saveAudios(keep);
}

const samePiece = (a, r) => r && a.bookId === r.bookId &&
  (a.num && r.num ? String(a.num) === String(r.num) : a.from && r.from && a.from.page === r.from.page && Math.abs((a.from.y || 0) - (r.from.y || 0)) < 0.05);

const fmt = (t) => { if (!isFinite(t)) return '–:––'; t = Math.max(0, t); const m = Math.floor(t / 60), s = Math.floor(t % 60); return `${m}:${String(s).padStart(2, '0')}`; };

// Aufnahme ohne Stück speichern (z. B. an die App geteilt); wird später unter „Aufnahmen …“ verknüpft
export async function addRecording(blob, name) {
  const rec = { id: newId(), name: name.replace(/\.[^.]+$/, ''), bookId: null, from: null, num: null, label: '', tempo: 100, pitch: 0 };
  await db.put('files', 'audio:' + rec.id, blob);
  const l = await listAudios(); l.push(rec); await saveAudios(l);
  return rec;
}

export class AudioPlayer {
  constructor(host) {
    this.host = host;
    this.rec = null;            // aktuelle Aufnahme (Metadaten)
    this.url = null;
    this.ctx = null; this.node = null;
    this.audio = new Audio();
    this.audio.preload = 'auto';
    this.audio.preservesPitch = true; this.audio.mozPreservesPitch = true; this.audio.webkitPreservesPitch = true;
    this.audio.addEventListener('ended', () => this.sync());
    this.audio.addEventListener('loadedmetadata', () => this.sync());
    this.raf = 0;
    this.build();
  }

  build() {
    // Knopf gibt den Fokus sofort ab: sonst würde ein Pedal, das Leertaste/Enter sendet, ihn erneut auslösen
    const b = (label, fn, cls = 'btn small', title = '') => el('button', { class: cls, title, onclick: (e) => { e.currentTarget.blur(); fn(); } }, label);
    this.nameEl = el('span', { class: 'ap-name' });
    this.playBtn = b('▶', () => this.toggle(), 'btn small primary ap-play');
    this.seek = el('input', { type: 'range', min: '0', max: '1000', value: '0', class: 'ap-seek' });
    this.seek.addEventListener('change', () => this.seek.blur());
    this.seek.addEventListener('input', () => { const d = this.audio.duration; if (isFinite(d)) this.audio.currentTime = d * this.seek.value / 1000; this.sync(); });
    this.timeEl = el('span', { class: 'ap-time' });
    this.tempoEl = el('span', { class: 'ap-val' });
    this.pitchEl = el('span', { class: 'ap-val' });
    this.aBtn = b('A', () => this.setMark('a'), 'btn small', 'Schleifenanfang hier');
    this.bBtn = b('B', () => this.setMark('b'), 'btn small', 'Schleifenende hier');
    this.loopBtn = b('⟲ aus', () => this.clearLoop(), 'btn small', 'Schleife löschen');
    // ⠿ = anfassen und verschieben, ⤢ = hochkant/quer, – = nur Abspielen und Schieber, ▢ = wieder groß; wird gemerkt
    this.ui = { mini: false, vert: false, pos: null };
    const layout = () => {
      this.box.classList.toggle('mini', !!this.ui.mini); this.box.classList.toggle('vert', !!this.ui.vert);
      requestAnimationFrame(() => this.place());
      db.put('settings', 'audioUi', this.ui);
    };
    this.layout = layout;
    const grip = () => el('span', { class: 'ap-grip', title: 'Anfassen und verschieben' }, '⠿');
    const turn = (cls = 'btn small') => b('⤢', () => { this.ui.vert = !this.ui.vert; layout(); }, cls, 'Hochkant / quer');
    this.box = el('div', { class: 'aplayer', hidden: true },
      el('div', { class: 'ap-row ap-r1' }, grip(), el('span', { class: 'ap-icon' }, '♫'), this.nameEl,
        b('Aufnahmen …', () => this.chooser(), 'btn small ap-recs'),
        turn(),
        b('–', () => { this.ui.mini = true; layout(); }, 'btn small', 'Spieler verkleinern'),
        b('✕', () => this.hide())),
      el('div', { class: 'ap-row ap-r2' },
        el('span', { class: 'ap-mini-only' }, grip()),
        b('⏮', () => { this.audio.currentTime = this.rec && this.rec.a != null ? this.rec.a : 0; this.sync(); }, 'btn small', 'An den Anfang (bzw. A)'),
        b('−5', () => this.skip(-5)), this.playBtn, b('+5', () => this.skip(5)),
        this.seek, this.timeEl,
        turn('btn small ap-mini-only'),
        b('▢', () => { this.ui.mini = false; layout(); }, 'btn small ap-mini-only', 'Spieler vergrößern'),
        b('✕', () => this.hide(), 'btn small ap-mini-only')),
      el('div', { class: 'ap-row ap-r3' },
        el('span', { class: 'ap-lbl' }, 'Tempo'), b('−', () => this.setTempo(-5)), this.tempoEl, b('+', () => this.setTempo(5)),
        el('span', { class: 'ap-lbl' }, 'Tonhöhe'), b('−', () => this.setPitch(-1)), this.pitchEl, b('+', () => this.setPitch(1)),
        this.aBtn, this.bBtn, this.loopBtn));
    // Verschieben am Griff
    for (const g of this.box.querySelectorAll('.ap-grip')) {
      g.addEventListener('pointerdown', (e) => {
        e.preventDefault(); e.stopPropagation();
        g.setPointerCapture(e.pointerId);
        const r = this.box.getBoundingClientRect();
        const d = { x: e.clientX - r.left, y: e.clientY - r.top };
        const move = (ev) => this.moveTo(ev.clientX - d.x, ev.clientY - d.y);
        const up = () => {
          g.removeEventListener('pointermove', move); g.removeEventListener('pointerup', up); g.removeEventListener('pointercancel', up);
          const rr = this.box.getBoundingClientRect();
          this.ui.pos = { x: rr.left / window.innerWidth, y: rr.top / window.innerHeight };
          db.put('settings', 'audioUi', this.ui);
        };
        g.addEventListener('pointermove', move); g.addEventListener('pointerup', up); g.addEventListener('pointercancel', up);
      });
    }
    window.addEventListener('resize', () => { if (this.isVisible()) this.place(); });
    db.get('settings', 'audioUi').then((u) => { if (u) { this.ui = { ...this.ui, ...u }; layout(); } }).catch(() => {});
    this.host.append(this.box);
  }

  isVisible() { return !this.box.hidden; }
  show() { this.box.hidden = false; requestAnimationFrame(() => this.place()); }

  // an eine Stelle setzen, immer ganz im Bild
  moveTo(x, y) {
    const r = this.box.getBoundingClientRect(), W = window.innerWidth, H = window.innerHeight;
    x = Math.max(4, Math.min(W - r.width - 4, x)); y = Math.max(4, Math.min(H - r.height - 4, y));
    Object.assign(this.box.style, { left: x + 'px', top: y + 'px', bottom: 'auto', right: 'auto' });
  }
  place() {
    if (this.box.hidden) return;
    if (!this.ui.pos) { Object.assign(this.box.style, { left: '', top: '', bottom: '', right: '' }); return; }
    this.moveTo(this.ui.pos.x * window.innerWidth, this.ui.pos.y * window.innerHeight);
  }
  hide() { this.audio.pause(); this.box.hidden = true; this.stopLoop(); }

  // Für das aktuelle Stück öffnen: verknüpfte Aufnahme laden oder Auswahl zeigen
  async openFor(range) {
    this.range = range;
    const list = await listAudios();
    const mine = list.filter((a) => samePiece(a, range));
    if (this.rec && mine.some((a) => a.id === this.rec.id)) { this.show(); this.sync(); return; }
    if (mine.length) { await this.load(mine[0]); this.show(); return; }
    await this.chooser();
  }

  async load(rec) {
    const blob = await db.get('files', 'audio:' + fileOf(rec));
    if (!blob) { toast('Die Audiodatei fehlt.'); return false; }
    this.audio.pause();
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = URL.createObjectURL(blob);
    this.rec = rec;
    this.audio.src = this.url;
    this.audio.playbackRate = (rec.tempo || 100) / 100;
    this.applyPitch();
    this.sync();
    return true;
  }

  async persist() {
    if (!this.rec) return;
    const list = await listAudios();
    const i = list.findIndex((a) => a.id === this.rec.id);
    if (i >= 0) { list[i] = this.rec; await saveAudios(list); }
  }

  // Audio-Weg: Element → Tonhöhe → Lautsprecher (erst beim ersten Abspielen, braucht eine Berührung)
  async ensureGraph() {
    if (this.ctx) { if (this.ctx.state === 'suspended') await this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    const src = this.ctx.createMediaElementSource(this.audio);
    try {
      await this.ctx.audioWorklet.addModule(new URL('./pitch-worklet.js', import.meta.url));
      this.node = new AudioWorkletNode(this.ctx, 'pitch-shift', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
      this.setRatio = (r) => this.node.parameters.get('ratio').setValueAtTime(r, this.ctx.currentTime);
    } catch (e) {
      // ältere Browser / unsichere Verbindung: ScriptProcessor mit demselben Verfahren
      const ps = new PitchShifter(this.ctx.sampleRate);
      let ratio = 1;
      this.node = this.ctx.createScriptProcessor(2048, 2, 2);
      this.node.onaudioprocess = (ev) => {
        const ib = ev.inputBuffer, ob = ev.outputBuffer;
        const ins = [], outs = [];
        for (let c = 0; c < ob.numberOfChannels; c++) { ins.push(ib.getChannelData(Math.min(c, ib.numberOfChannels - 1))); outs.push(ob.getChannelData(c)); }
        ps.process(ins, outs, ratio);
      };
      this.setRatio = (r) => { ratio = r; };
    }
    src.connect(this.node).connect(this.ctx.destination);
    this.applyPitch();
  }

  applyPitch() { if (this.setRatio) this.setRatio(Math.pow(2, ((this.rec && this.rec.pitch) || 0) / 12)); }

  async toggle() {
    if (!this.rec) return;
    if (this.audio.paused) {
      await this.ensureGraph();
      if (this.rec.a != null && this.rec.b != null && (this.audio.currentTime < this.rec.a || this.audio.currentTime >= this.rec.b)) this.audio.currentTime = this.rec.a;
      try { await this.audio.play(); } catch (e) { toast('Abspielen nicht möglich: ' + e.message, 3000); }
      this.startLoop();
    } else { this.audio.pause(); this.stopLoop(); }
    this.sync();
  }

  skip(s) { if (!this.rec) return; this.audio.currentTime = Math.max(0, Math.min(this.audio.duration || 0, this.audio.currentTime + s)); this.sync(); }

  setTempo(d) {
    if (!this.rec) return;
    this.rec.tempo = Math.max(50, Math.min(150, (this.rec.tempo || 100) + d));
    this.audio.playbackRate = this.rec.tempo / 100;
    this.persist(); this.sync();
  }

  setPitch(d) {
    if (!this.rec) return;
    this.rec.pitch = Math.max(-7, Math.min(7, (this.rec.pitch || 0) + d));
    this.applyPitch(); this.persist(); this.sync();
  }

  setMark(k) {
    if (!this.rec) return;
    this.rec[k] = Math.round(this.audio.currentTime * 10) / 10;
    if (this.rec.a != null && this.rec.b != null && this.rec.b <= this.rec.a) { if (k === 'a') delete this.rec.b; else delete this.rec.a; }
    this.persist(); this.sync();
  }

  clearLoop() { if (!this.rec) return; delete this.rec.a; delete this.rec.b; this.persist(); this.sync(); }

  startLoop() {
    cancelAnimationFrame(this.raf);
    const tick = () => {
      const r = this.rec;
      if (r && r.a != null && r.b != null && this.audio.currentTime >= r.b) this.audio.currentTime = r.a;
      this.syncTime();
      if (!this.audio.paused) this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }
  stopLoop() { cancelAnimationFrame(this.raf); }

  syncTime() {
    const d = this.audio.duration, t = this.audio.currentTime;
    if (document.activeElement !== this.seek && isFinite(d) && d > 0) this.seek.value = String(Math.round(t / d * 1000));
    this.timeEl.textContent = `${fmt(t)} / ${fmt(d)}`;
  }

  sync() {
    const r = this.rec || {};
    this.nameEl.textContent = this.rec ? r.name : 'keine Aufnahme';
    this.playBtn.textContent = this.audio.paused ? '▶' : '⏸';
    this.tempoEl.textContent = `${r.tempo || 100} %`;
    const p = r.pitch || 0;
    this.pitchEl.textContent = p ? `${p > 0 ? '+' : '−'}${Math.abs(p)} HT` : '±0';
    this.aBtn.textContent = r.a != null ? `A ${fmt(r.a)}` : 'A';
    this.bBtn.textContent = r.b != null ? `B ${fmt(r.b)}` : 'B';
    this.aBtn.classList.toggle('on', r.a != null);
    this.bBtn.classList.toggle('on', r.b != null);
    this.loopBtn.hidden = r.a == null && r.b == null;
    this.syncTime();
  }

  // Auswahl: Aufnahmen zu diesem Stück, alle anderen, neue MP3 laden
  async chooser() {
    const list = await listAudios();
    const range = this.range;
    const mine = list.filter((a) => samePiece(a, range));
    const others = list.filter((a) => !samePiece(a, range));
    let closeFn = null;
    const pickRec = async (a, link) => {
      closeFn && closeFn(null);
      if (link && range) {
        const copy = { ...a, id: newId(), file: fileOf(a), bookId: range.bookId, from: range.from, num: range.num || null, label: range.label };
        list.push(copy); await saveAudios(list); a = copy;
      }
      if (await this.load(a)) this.show();
    };
    const row = (a, link) => el('li', { class: 'ap-rec' },
      el('button', { class: 'search-hit', onclick: () => pickRec(a, link) },
        el('span', { class: 'search-title' }, a.name),
        el('span', { class: 'search-meta' }, [a.label, a.tempo && a.tempo !== 100 ? `${a.tempo} %` : '', a.pitch ? `${a.pitch > 0 ? '+' : ''}${a.pitch} HT` : ''].filter(Boolean).join(' · '))),
      el('button', { class: 'btn small danger', title: 'Aufnahme löschen', onclick: async () => {
        if (!(await ask('Aufnahme löschen?', `„${a.name}“ aus der App löschen?`, 'Löschen', true))) return;
        const rest = (await listAudios()).filter((x) => x.id !== a.id);
        if (!rest.some((x) => fileOf(x) === fileOf(a))) await db.del('files', 'audio:' + fileOf(a));
        await saveAudios(rest);
        if (this.rec && this.rec.id === a.id) { this.audio.pause(); this.rec = null; this.audio.removeAttribute('src'); this.sync(); }
        closeFn && closeFn(null); this.chooser();
      } }, '✕'));
    const file = el('input', { type: 'file', accept: 'audio/*,.mp3,.m4a,.wav,.ogg', hidden: true });
    file.addEventListener('change', async () => {
      const f = file.files && file.files[0];
      if (!f) return;
      closeFn && closeFn(null);
      const rec = { id: newId(), name: f.name.replace(/\.[^.]+$/, ''), bookId: range ? range.bookId : null,
        from: range ? range.from : null, num: range ? range.num || null : null, label: range ? range.label : '', tempo: 100, pitch: 0 };
      await db.put('files', 'audio:' + rec.id, f);
      const l = await listAudios(); l.push(rec); await saveAudios(l);
      if (await this.load(rec)) { this.show(); toast(`„${rec.name}“ mit ${rec.label || 'dem Stück'} verknüpft`, 3000); }
    });
    const body = el('div', {},
      range ? el('p', { class: 'meta' }, `Stück: ${range.label}`) : null,
      mine.length ? el('ul', { class: 'search-list' }, ...mine.map((a) => row(a, false))) : el('p', {}, 'Zu diesem Stück ist noch keine Aufnahme verknüpft.'),
      el('div', { class: 'row' }, el('button', { class: 'btn primary', onclick: () => file.click() }, 'MP3 vom Gerät laden …'), file),
      others.length ? el('details', { class: 'ap-others' }, el('summary', {}, `Andere Aufnahmen (${others.length}) – antippen verknüpft sie auch mit diesem Stück`),
        el('ul', { class: 'search-list' }, ...others.map((a) => row(a, true)))) : null,
      el('p', { class: 'meta' }, 'Tipp: Die Notenscanner-App kann ein Stück als MP3 ausgeben. Tempo und Tonhöhe sind getrennt einstellbar und werden je Aufnahme gemerkt.'));
    await dialog({ title: '♫ Aufnahmen', body, buttons: [{ label: 'Schließen', value: null }], onOpen: (box, close) => { closeFn = close; } });
  }
}
