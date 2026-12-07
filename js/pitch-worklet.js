// AudioWorklet für den MP3-Spieler: Tonhöhe in Halbtönen verschieben (Tempo regelt das Audio-Element).
import { PitchShifter } from './pitchshift.js';

class PitchProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() { return [{ name: 'ratio', defaultValue: 1, minValue: 0.25, maxValue: 4, automationRate: 'k-rate' }]; }
  constructor() { super(); this.ps = new PitchShifter(sampleRate); }
  process(inputs, outputs, params) {
    const inp = inputs[0], out = outputs[0];
    if (!out || !out.length) return true;
    if (!inp || !inp.length) { for (const ch of out) ch.fill(0); return true; }
    this.ps.process(inp, out, params.ratio[0]);
    return true;
  }
}
registerProcessor('pitch-shift', PitchProcessor);
