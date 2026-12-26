import { colorCost } from './lzw.ts';

/**
 * Colour reduction for one frame.
 *
 * Colours are pooled into 7-bit-per-channel bins that remember their mean and, by majority vote, their most common
 * exact colour. Bins are split by variance into a palette, refined with a few k-means passes, and entries that are
 * dominated by one exact colour snap to it, so a white page stays #ffffff and a brand colour stays that colour.
 */

const BINS = 1 << 21;
const binOf = (color: number) => ((color & 0xfe) << 13) | ((color >> 2) & 0x3f80) | (color >> 17);

/** 8×8 Bayer matrix, 0..63. Fixed to the screen, so still areas stay still from frame to frame. */
export const BAYER = (() => {
  const m = new Uint8Array(64);
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 8; x++) {
      let value = 0;
      for (let bit = 0; bit < 3; bit++) {
        const xb = (x >> bit) & 1;
        const yb = (y >> bit) & 1;
        value |= ((xb ^ yb) << (2 * (2 - bit) + 1)) | (yb << (2 * (2 - bit)));
      }
      m[y * 8 + x] = value;
    }
  return m;
})();

/**
 * Remembers the answer for every colour bin: entry (8 bits), partner to mix in (8), share of the partner in 64ths (6),
 * and the palette it was worked out for (10). The last part makes starting over free. The table is eight megabytes, so
 * frames that need a palette of their own all share one.
 */
class Answers {
  readonly table = new Uint32Array(BINS);
  owner = 0;

  claim(): number {
    if (++this.owner === 1024) {
      this.table.fill(0);
      this.owner = 1;
    }
    return this.owner;
  }
}
let shared: Answers | null = null;

/** A palette, with a lazily filled table from colours to entries. */
export class Palette {
  /** RGB triplets. */
  readonly rgb: Uint8Array;
  readonly size: number;
  /** True when every colour that was offered has its own entry. */
  readonly exact: boolean;

  private readonly answers: Uint32Array;
  private readonly owner: number;
  private readonly exactIndex: Map<number, number> | null;

  /** A palette that is not `lasting` may only be used until the next one is made. */
  constructor(rgb: Uint8Array, exact: boolean, lasting: boolean) {
    this.rgb = rgb;
    this.size = rgb.length / 3;
    this.exact = exact;
    const answers = lasting ? new Answers() : (shared ??= new Answers());
    this.answers = answers.table;
    this.owner = answers.claim();
    this.exactIndex = exact ? new Map() : null;
    for (let i = 0; exact && i < this.size; i++)
      this.exactIndex!.set(rgb[i * 3] | (rgb[i * 3 + 1] << 8) | (rgb[i * 3 + 2] << 16), i);
  }

  private answer(color: number): number {
    const bin = binOf(color);
    const known = this.answers[bin];
    if (known >>> 22 === this.owner) return known;
    const solved = this.solve(color & 255, (color >> 8) & 255, color >> 16);
    this.answers[bin] = solved;
    return solved;
  }

  private solve(r: number, g: number, b: number): number {
    const { rgb, size } = this;
    const stamp = this.owner << 22;
    let best = Infinity;
    let index = 0;
    for (let i = 0, p = 0; i < size; i++, p += 3) {
      const dr = r - rgb[p];
      const dg = g - rgb[p + 1];
      const db = b - rgb[p + 2];
      const cost = 2 * dr * dr + 4 * dg * dg + 3 * db * db;
      if (cost < best) {
        best = cost;
        index = i;
        if (cost === 0) break;
      }
    }
    // Close enough on its own: mixing would only add grain to a flat area.
    if (best <= 9 * 2.5 * 2.5) return stamp | index;

    // Find the partner whose blend with the first entry lands nearest. Distant pairs are penalised: they are visible
    // as a pattern rather than as a colour.
    const p0 = index * 3;
    const r0 = rgb[p0];
    const g0 = rgb[p0 + 1];
    const b0 = rgb[p0 + 2];
    let bestMix = best;
    let partner = 0;
    let share = 0;
    for (let i = 0, p = 0; i < size; i++, p += 3) {
      if (i === index) continue;
      const dr = rgb[p] - r0;
      const dg = rgb[p + 1] - g0;
      const db = rgb[p + 2] - b0;
      const span = 2 * dr * dr + 4 * dg * dg + 3 * db * db;
      if (span === 0) continue;
      let t = (2 * dr * (r - r0) + 4 * dg * (g - g0) + 3 * db * (b - b0)) / span;
      if (t <= 0) continue;
      if (t > 0.5) t = 0.5;
      const cost = colorCost(r0 + dr * t - r, g0 + dg * t - g, b0 + db * t - b) + span * t * (1 - t) * 0.12;
      if (cost < bestMix) {
        bestMix = cost;
        partner = i;
        share = Math.round(t * 64);
      }
    }
    return stamp | (share << 16) | (partner << 8) | index;
  }

  private costOf(color: number, index: number): number {
    const p = index * 3;
    return colorCost((color & 255) - this.rgb[p], ((color >> 8) & 255) - this.rgb[p + 1], (color >> 16) - this.rgb[p + 2]);
  }

  /**
   * Maps colours to entries. `x0`/`y0` place the rectangle on the screen so the dither pattern lines up between
   * frames. Pixels whose `mask` is 0 become `transparent`.
   */
  map(
    colors: Uint32Array, width: number, x0: number, y0: number, dither: number,
    mask: Uint8Array | null, transparent: number, out: Uint8Array,
  ): void {
    // Neighbouring pixels are usually equal on a screen, so the last answer is kept.
    let lastColor = -1;
    let lastIndex = 0;
    let lastPartner = 0;
    let lastShare = 0;
    for (let i = 0, x = 0, y = 0; i < colors.length; i++) {
      if (mask !== null && mask[i] === 0) out[i] = transparent;
      else {
        const color = colors[i] & 0xffffff;
        if (color !== lastColor) {
          lastColor = color;
          const known = this.exactIndex === null ? undefined : this.exactIndex.get(color);
          if (known !== undefined) {
            lastIndex = known;
            lastShare = 0;
          } else {
            const answer = this.answer(color);
            lastIndex = answer & 255;
            lastPartner = (answer >> 8) & 255;
            lastShare = ((answer >> 16) & 63) * dither;
          }
        }
        out[i] = lastShare > 0 && BAYER[(((y + y0) & 7) << 3) | ((x + x0) & 7)] < lastShare ? lastPartner : lastIndex;
      }
      if (++x === width) {
        x = 0;
        y++;
      }
    }
  }

  /** Largest and mean error (in uniform RGB units) this palette would make on a sample of the visible pixels. */
  fit(colors: Uint32Array, mask: Uint8Array | null, step: number): { mean: number; worst: number } {
    let sum = 0;
    let worst = 0;
    let n = 0;
    for (let i = 0; i < colors.length; i += step) {
      if (mask !== null && mask[i] === 0) continue;
      const color = colors[i] & 0xffffff;
      const cost = this.costOf(color, this.answer(color) & 255);
      sum += cost;
      if (cost > worst) worst = cost;
      n++;
    }
    return { mean: n ? Math.sqrt(sum / n / 9) : 0, worst: Math.sqrt(worst / 9) };
  }
}

/** Up to `max` distinct colours, or null when there are more. */
function distinct(colors: Uint32Array, mask: Uint8Array | null, max: number): Uint8Array | null {
  const seen = new Set<number>();
  let last = -1;
  for (let i = 0; i < colors.length; i++) {
    if (mask !== null && mask[i] === 0) continue;
    const color = colors[i] & 0xffffff;
    if (color === last) continue;
    last = color;
    seen.add(color);
    if (seen.size > max) return null;
  }
  const rgb = new Uint8Array(Math.max(1, seen.size) * 3);
  let p = 0;
  for (const color of seen) {
    rgb[p++] = color & 255;
    rgb[p++] = (color >> 8) & 255;
    rgb[p++] = color >> 16;
  }
  return rgb;
}

/** One entry per bin in use. Kept between calls, because most frames need about as many as the last one. */
class Points {
  capacity = 0;
  length = 0;
  bin!: Uint32Array;
  count!: Uint32Array;
  /** Channel sums while pooling, means afterwards. */
  r!: Float64Array;
  g!: Float64Array;
  b!: Float64Array;
  vote!: Uint32Array;
  votes!: Int32Array;
  weight!: Float64Array;
  /** Position of each bin's point, plus one. */
  readonly slot = new Uint32Array(BINS);

  constructor() {
    this.grow(1 << 14);
  }

  private grow(capacity: number) {
    const wider = <T extends Uint32Array | Int32Array | Float64Array>(next: T, old: T | undefined): T => {
      if (old) next.set(old as never);
      return next;
    };
    this.bin = wider(new Uint32Array(capacity), this.bin);
    this.count = wider(new Uint32Array(capacity), this.count);
    this.r = wider(new Float64Array(capacity), this.r);
    this.g = wider(new Float64Array(capacity), this.g);
    this.b = wider(new Float64Array(capacity), this.b);
    this.vote = wider(new Uint32Array(capacity), this.vote);
    this.votes = wider(new Int32Array(capacity), this.votes);
    this.weight = new Float64Array(capacity);
    this.capacity = capacity;
  }

  pool(colors: Uint32Array, mask: Uint8Array | null) {
    const { slot } = this;
    this.length = 0;
    for (let i = 0; i < colors.length; i++) {
      if (mask !== null && mask[i] === 0) continue;
      const color = colors[i] & 0xffffff;
      const bin = binOf(color);
      let p = slot[bin] - 1;
      if (p < 0) {
        if (this.length === this.capacity) this.grow(this.capacity * 2);
        p = this.length++;
        slot[bin] = p + 1;
        this.bin[p] = bin;
        this.count[p] = this.r[p] = this.g[p] = this.b[p] = this.votes[p] = 0;
      }
      this.count[p]++;
      this.r[p] += color & 255;
      this.g[p] += (color >> 8) & 255;
      this.b[p] += color >> 16;
      if (this.votes[p] === 0) {
        this.vote[p] = color;
        this.votes[p] = 1;
      } else if (this.vote[p] === color) this.votes[p]++;
      else this.votes[p]--;
    }
    for (let p = 0; p < this.length; p++) {
      const n = this.count[p];
      this.r[p] /= n;
      this.g[p] /= n;
      this.b[p] /= n;
      // Grows slower than area, so small coloured details still earn entries of their own.
      this.weight[p] = n ** WEIGHT_POWER;
      slot[this.bin[p]] = 0;
    }
  }
}
const WEIGHT_POWER = 0.65;
let points: Points | null = null;

interface Cluster {
  from: number;
  to: number;
  weight: number;
  score: number;
  axis: number;
  pivot: number;
}

export function buildPalette(colors: Uint32Array, mask: Uint8Array | null, max: number, lasting = false): Palette {
  const few = distinct(colors, mask, max);
  if (few) return new Palette(few, true, lasting);

  points ??= new Points();
  points.pool(colors, mask);
  const { length: bins, r, g, b, weight: w, vote, votes, count } = points;

  const order = new Uint32Array(bins);
  for (let i = 0; i < bins; i++) order[i] = i;
  const channels = [r, g, b];
  const channelWeight = [2, 4, 3];

  const measure = (from: number, to: number): Cluster => {
    let weight = 0;
    const mean = [0, 0, 0];
    const square = [0, 0, 0];
    for (let c = 0; c < 3; c++) {
      const values = channels[c];
      let sum = 0;
      let squares = 0;
      weight = 0;
      for (let i = from; i < to; i++) {
        const k = order[i];
        const value = values[k];
        sum += value * w[k];
        squares += value * value * w[k];
        weight += w[k];
      }
      mean[c] = sum;
      square[c] = squares;
    }
    let axis = 0;
    let widest = -1;
    let total = 0;
    for (let c = 0; c < 3; c++) {
      mean[c] /= weight;
      const variance = Math.max(0, square[c] / weight - mean[c] * mean[c]) * channelWeight[c];
      total += variance;
      if (variance > widest) {
        widest = variance;
        axis = c;
      }
    }
    return { from, to, weight, score: to - from > 1 ? total * weight : 0, axis, pivot: mean[axis] };
  };

  const clusters: Cluster[] = [measure(0, bins)];
  while (clusters.length < max) {
    let pick = 0;
    for (let i = 1; i < clusters.length; i++) if (clusters[i].score > clusters[pick].score) pick = i;
    const { from, to, axis, pivot, score } = clusters[pick];
    if (score <= 0) break;
    const values = channels[axis];
    let lo = from;
    let hi = to - 1;
    while (lo <= hi) {
      if (values[order[lo]] <= pivot) lo++;
      else {
        const swap = order[lo];
        order[lo] = order[hi];
        order[hi--] = swap;
      }
    }
    if (lo === from || lo === to) {
      // All points sit on the mean of this axis (rounding). Nothing left to separate here.
      clusters[pick] = { ...clusters[pick], score: 0 };
      continue;
    }
    clusters[pick] = measure(from, lo);
    clusters.push(measure(lo, to));
  }

  const k = clusters.length;
  const centers = new Float64Array(k * 3);
  clusters.forEach(({ from, to, weight }, c) => {
    for (let i = from; i < to; i++) {
      const point = order[i];
      centers[c * 3] += (r[point] * w[point]) / weight;
      centers[c * 3 + 1] += (g[point] * w[point]) / weight;
      centers[c * 3 + 2] += (b[point] * w[point]) / weight;
    }
  });

  const owner = new Uint16Array(bins);
  const passes = Math.max(1, Math.min(4, Math.floor(6_000_000 / (bins * k))));
  const total = new Float64Array(k * 4);
  for (let pass = 0; pass <= passes; pass++) {
    total.fill(0);
    for (let i = 0; i < bins; i++) {
      let best = Infinity;
      let c = 0;
      const ri = r[i];
      const gi = g[i];
      const bi = b[i];
      for (let j = 0, p = 0; j < k; j++, p += 3) {
        const dr = ri - centers[p];
        const dg = gi - centers[p + 1];
        const db = bi - centers[p + 2];
        const cost = 2 * dr * dr + 4 * dg * dg + 3 * db * db;
        if (cost < best) {
          best = cost;
          c = j;
        }
      }
      owner[i] = c;
      total[c * 4] += ri * w[i];
      total[c * 4 + 1] += gi * w[i];
      total[c * 4 + 2] += bi * w[i];
      total[c * 4 + 3] += w[i];
    }
    if (pass === passes) break;
    for (let c = 0; c < k; c++) {
      const weight = total[c * 4 + 3];
      if (weight === 0) continue;
      centers[c * 3] = total[c * 4] / weight;
      centers[c * 3 + 1] = total[c * 4 + 1] / weight;
      centers[c * 3 + 2] = total[c * 4 + 2] / weight;
    }
  }

  const heaviest = new Int32Array(k).fill(-1);
  for (let i = 0; i < bins; i++) {
    const c = owner[i];
    if (votes[i] > count[i] * 0.3 && (heaviest[c] < 0 || w[i] > w[heaviest[c]])) heaviest[c] = i;
  }
  const rgb = new Uint8Array(k * 3);
  for (let c = 0; c < k; c++) {
    const top = heaviest[c];
    if (top >= 0 && w[top] > total[c * 4 + 3] * 0.35) {
      const color = vote[top];
      rgb[c * 3] = color & 255;
      rgb[c * 3 + 1] = (color >> 8) & 255;
      rgb[c * 3 + 2] = color >> 16;
    } else {
      rgb[c * 3] = Math.round(centers[c * 3]);
      rgb[c * 3 + 1] = Math.round(centers[c * 3 + 1]);
      rgb[c * 3 + 2] = Math.round(centers[c * 3 + 2]);
    }
  }
  return new Palette(rgb, false, lasting);
}
