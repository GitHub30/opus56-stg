/**
 * Changes the speed of sound without changing its pitch (waveform-similarity overlap-add).
 *
 * The output is laid down in overlapping windows. Each window is taken from about where the faster or slower playhead
 * would be, then nudged by a few milliseconds to where the waveform best continues what is already there.
 */
export class Stretcher {
  private readonly hop: number;
  private readonly reach: number;
  private readonly fade: Float32Array;
  private input: Float32Array[];
  /** Absolute position of input[…][0]. */
  private dropped = 0;
  private read = 0;
  /** Where the previous window would have gone on, in absolute input samples. */
  private expected: number | null = null;
  private tail: Float32Array[];
  private written = 0;

  constructor(private readonly channels: number, sampleRate: number, private readonly speed: number) {
    this.hop = Math.round(sampleRate * 0.02);
    this.reach = Math.round(sampleRate * 0.008);
    this.fade = Float32Array.from({ length: this.hop }, (_, i) => 0.5 - 0.5 * Math.cos((Math.PI * (i + 0.5)) / this.hop));
    this.input = Array.from({ length: channels }, () => new Float32Array(0));
    this.tail = Array.from({ length: channels }, () => new Float32Array(this.hop));
  }

  push(chunk: readonly Float32Array[]): Float32Array[] {
    this.input = this.input.map((old, c) => {
      const joined = new Float32Array(old.length + chunk[c].length);
      joined.set(old);
      joined.set(chunk[c], old.length);
      return joined;
    });
    return this.process();
  }

  /** Everything that is left, padded to the exact length the input should have at this speed. */
  finish(): Float32Array[] {
    const received = this.dropped + this.input[0].length;
    const total = Math.round(received / this.speed);
    const silence = Array.from({ length: this.channels }, () => new Float32Array(this.hop * 3 + this.reach * 2));
    const more = this.push(silence);
    const missing = total - (this.written - more[0].length);
    return more.map((part) => {
      const out = new Float32Array(Math.max(0, missing));
      out.set(part.subarray(0, out.length));
      return out;
    });
  }

  private process(): Float32Array[] {
    const { hop, reach, fade } = this;
    const parts: Float32Array[][] = Array.from({ length: this.channels }, () => []);
    for (;;) {
      const ideal = Math.round(this.read * this.speed);
      // One window is two hops: the first fades in over the old tail, the second becomes the new tail.
      if (ideal + reach + hop * 2 > this.dropped + this.input[0].length) break;
      const at = this.expected === null ? ideal : this.best(ideal);
      const offset = at - this.dropped;
      this.input.forEach((samples, c) => {
        const out = new Float32Array(hop);
        const tail = this.tail[c];
        const first = this.expected === null;
        for (let i = 0; i < hop; i++) {
          const incoming = samples[offset + i];
          out[i] = first ? incoming : tail[i] * (1 - fade[i]) + incoming * fade[i];
        }
        tail.set(samples.subarray(offset + hop, offset + hop * 2));
        parts[c].push(out);
      });
      this.expected = at + hop;
      this.read += hop;
      this.written += hop;
      const keepFrom = Math.min(Math.round(this.read * this.speed) - reach, this.expected) - this.dropped;
      if (keepFrom > 1 << 16) {
        this.input = this.input.map((samples) => samples.slice(keepFrom));
        this.dropped += keepFrom;
      }
    }
    return parts.map((list) => {
      const out = new Float32Array(list.length * hop);
      list.forEach((part, i) => out.set(part, i * hop));
      return out;
    });
  }

  /** The start near `ideal` whose first samples look most like the natural continuation. */
  private best(ideal: number): number {
    const samples = this.input[0];
    const wanted = this.expected! - this.dropped;
    const low = Math.max(0, ideal - this.reach - this.dropped);
    const high = ideal + this.reach - this.dropped;
    let best = ideal - this.dropped;
    let bestScore = -Infinity;
    const scoreAt = (start: number, step: number) => {
      let product = 0;
      let energy = 1e-9;
      for (let i = 0; i < this.hop; i += step) {
        const value = samples[start + i];
        product += value * samples[wanted + i];
        energy += value * value;
      }
      return product / Math.sqrt(energy);
    };
    const consider = (start: number, step: number) => {
      const score = scoreAt(start, step);
      if (score > bestScore) {
        bestScore = score;
        best = start;
      }
    };
    for (let start = low; start <= high; start += 6) consider(start, 4);
    const rough = best;
    bestScore = -Infinity;
    for (let start = Math.max(low, rough - 5); start <= Math.min(high, rough + 5); start++) consider(start, 2);
    return best + this.dropped;
  }
}

/** Speeds at which speech is still worth hearing. Outside of these the sound is left out. */
export const hearable = (speed: number) => speed >= 0.5 && speed <= 2.5;
