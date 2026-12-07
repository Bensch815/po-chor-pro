// Metronom und Stimmton als kleines schwebendes Feld über den Noten.
// Klick per WebAudio mit Vorausplanung (läuft taktgenau, auch wenn die Seite gerade rechnet).
import { getSettings, saveSettings } from './store.js';
import { el } from './ui.js';

let ctx = null;
const audio = () => (ctx ||= new (window.AudioContext || window.webkitAudioContext)());

export class Metronome {
  constructor(host) {
    this.host = host;
    this.bpm = 96; this.beats = 4; this.a4 = 443;
    this.running = false; this.timer = null; this.beat = 0; this.nextT = 0;
    this.taps = [];
    this.tone = null;
    this.build();
  }

  async load() {
    const s = (await getSettings()).metro || {};
    this.bpm = s.bpm || 96; this.beats = s.beats ?? 4; this.a4 = s.a4 || 443;
    this.sync();
  }

  save() { saveSettings({ metro: { bpm: this.bpm, beats: this.beats, a4: this.a4 } }); }

  build() {
    const b = (label, fn, cls = 'btn small') => el('button', { class: cls, onclick: fn }, label);
    this.bpmEl = el('span', { class: 'mt-bpm' });
    this.dot = el('span', { class: 'mt-dot' });
    this.playBtn = b('▶', () => this.toggle(), 'btn small primary');
    this.beatsBtn = b('', () => { const opts = [0, 2, 3, 4, 6]; this.beats = opts[(opts.indexOf(this.beats) + 1) % opts.length]; this.sync(); this.save(); });
    this.toneBtn = b('Stimmton B', () => this.toggleTone());
    this.box = el('div', { class: 'metro', hidden: true },
      el('div', { class: 'mt-row' },
        this.dot,
        b('−5', () => this.setBpm(this.bpm - 5)), b('−', () => this.setBpm(this.bpm - 1)),
        this.bpmEl,
        b('+', () => this.setBpm(this.bpm + 1)), b('+5', () => this.setBpm(this.bpm + 5)),
        b('✕', () => this.hide())),
      el('div', { class: 'mt-row' },
        this.playBtn, b('Tippen', () => this.tap()), this.beatsBtn, this.toneBtn));
    this.host.append(this.box);
  }

  sync() {
    this.bpmEl.textContent = `♩ = ${this.bpm}`;
    this.beatsBtn.textContent = this.beats ? `${this.beats}er-Takt` : 'ohne Betonung';
    this.playBtn.textContent = this.running ? '■' : '▶';
    this.toneBtn.classList.toggle('primary', !!this.tone);
  }

  show() { this.box.hidden = false; this.load(); }
  hide() { this.stop(); this.stopTone(); this.box.hidden = true; }
  toggleVisible() { if (this.box.hidden) this.show(); else this.hide(); }

  setBpm(v) { this.bpm = Math.max(30, Math.min(240, Math.round(v))); this.sync(); this.save(); }

  // Tempo eintippen: Mittel der letzten Abstände (nach 2 s Pause neu beginnen)
  tap() {
    const t = performance.now();
    if (this.taps.length && t - this.taps[this.taps.length - 1] > 2000) this.taps = [];
    this.taps.push(t);
    if (this.taps.length > 6) this.taps.shift();
    if (this.taps.length >= 2) {
      const d = (this.taps[this.taps.length - 1] - this.taps[0]) / (this.taps.length - 1);
      this.setBpm(60000 / d);
    }
  }

  toggle() { if (this.running) this.stop(); else this.start(); }

  start() {
    const a = audio();
    a.resume();
    this.running = true; this.beat = 0; this.nextT = a.currentTime + 0.08;
    this.timer = setInterval(() => this.schedule(), 25);
    this.schedule();
    this.sync();
  }

  stop() { this.running = false; clearInterval(this.timer); this.timer = null; this.sync(); }

  schedule() {
    const a = audio();
    while (this.nextT < a.currentTime + 0.12) {
      const accent = this.beats && this.beat % this.beats === 0;
      this.click(this.nextT, accent);
      const delay = Math.max(0, (this.nextT - a.currentTime) * 1000);
      setTimeout(() => this.flash(accent), delay);
      this.nextT += 60 / this.bpm;
      this.beat++;
    }
  }

  click(t, accent) {
    const a = audio();
    const o = a.createOscillator(), g = a.createGain();
    o.frequency.value = accent ? 1760 : 1175;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(accent ? 0.9 : 0.55, t + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
    o.connect(g).connect(a.destination);
    o.start(t); o.stop(t + 0.06);
  }

  flash(accent) {
    if (!this.running) return;
    this.dot.classList.toggle('accent', !!accent);
    this.dot.classList.add('on');
    setTimeout(() => this.dot.classList.remove('on'), 90);
  }

  // Stimmton: klingendes B (B♭4), aus dem Kammerton a' berechnet (Standard 443 Hz)
  toggleTone() { if (this.tone) this.stopTone(); else this.startTone(); }

  startTone() {
    const a = audio();
    a.resume();
    const f = this.a4 * Math.pow(2, 1 / 12);
    const g = a.createGain();
    g.gain.setValueAtTime(0.0001, a.currentTime);
    g.gain.exponentialRampToValueAtTime(0.25, a.currentTime + 0.05);
    const oscs = [1, 2, 3].map((h, i) => {
      const o = a.createOscillator();
      o.frequency.value = f * h;
      const og = a.createGain(); og.gain.value = [1, 0.35, 0.15][i];
      o.connect(og).connect(g);
      o.start();
      return o;
    });
    g.connect(a.destination);
    this.tone = { g, oscs };
    this.sync();
  }

  stopTone() {
    if (!this.tone) return;
    const a = audio();
    const { g, oscs } = this.tone;
    g.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + 0.05);
    for (const o of oscs) o.stop(a.currentTime + 0.06);
    this.tone = null;
    this.sync();
  }
}
