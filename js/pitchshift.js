// Tonhöhe verschieben, ohne das Tempo zu ändern (Echtzeit, je Kanal).
// Verfahren: zwei Lese-Köpfe gleiten durch eine Verzögerungsleitung (Delay-Line-Pitch-Shifter);
// sie sind um eine halbe Fensterlänge versetzt und werden mit sin²/cos² übergeblendet, so dass
// der Sprung eines Kopfes nie hörbar ist. ratio = 2^(Halbtöne/12); bei ratio = 1 wird nur kopiert.
export class PitchShifter {
  constructor(sampleRate, windowSec = 0.07) {
    this.L = Math.round(sampleRate * windowSec);
    this.size = 1;
    while (this.size < this.L * 2 + 8) this.size <<= 1;
    this.mask = this.size - 1;
    this.bufs = [];
    this.w = 0;
    this.phase = 0;
  }

  // inputs/outputs: Arrays von Float32Array (Kanäle), gleiche Länge
  process(inputs, outputs, ratio) {
    const nCh = outputs.length, n = outputs[0].length;
    while (this.bufs.length < nCh) this.bufs.push(new Float32Array(this.size));
    const L = this.L, mask = this.mask, step = (1 - ratio) / L;
    let w = this.w, ph = this.phase;
    if (Math.abs(ratio - 1) < 1e-4) {
      // unverändert: durchreichen, Puffer trotzdem füllen (damit ein späteres Umschalten weich ist)
      for (let c = 0; c < nCh; c++) {
        const inp = inputs[c] || inputs[0], out = outputs[c], buf = this.bufs[c];
        if (!inp) { out.fill(0); continue; }
        for (let i = 0; i < n; i++) { buf[(w + i) & mask] = inp[i]; out[i] = inp[i]; }
      }
      this.w = (w + n) & mask;
      return;
    }
    for (let i = 0; i < n; i++) {
      const p1 = ph, p2 = ph + 0.5 >= 1 ? ph - 0.5 : ph + 0.5;
      const d1 = p1 * L + 2, d2 = p2 * L + 2;
      const s = Math.sin(Math.PI * p1), g1 = s * s, g2 = 1 - g1;
      for (let c = 0; c < nCh; c++) {
        const inp = inputs[c] || inputs[0], buf = this.bufs[c];
        buf[w] = inp ? inp[i] : 0;
        const r1 = w - d1, r2 = w - d2;
        const i1 = Math.floor(r1), f1 = r1 - i1, i2 = Math.floor(r2), f2 = r2 - i2;
        const a1 = buf[i1 & mask], b1 = buf[(i1 + 1) & mask];
        const a2 = buf[i2 & mask], b2 = buf[(i2 + 1) & mask];
        outputs[c][i] = g1 * (a1 + (b1 - a1) * f1) + g2 * (a2 + (b2 - a2) * f2);
      }
      w = (w + 1) & mask;
      ph += step;
      if (ph >= 1) ph -= 1; else if (ph < 0) ph += 1;
    }
    this.w = w; this.phase = ph;
  }
}
