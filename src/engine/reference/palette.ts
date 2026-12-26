/**
 * Colour reduction for one frame.
 *
 * Colours are pooled into 7-bit-per-channel bins that remember their mean and, by majority vote, their most common
 * exact colour. Bins are split by variance into a palette, refined with a few k-means passes, and entries that are
 * dominated by one exact colour snap to it, so a white page stays #ffffff and a brand colour stays that colour.
 *
 * This is the reference for kernel/src/palette.rs, which does the same with SIMD. Both have to give the same bytes, so
 * sums and distances are whole numbers, and the few fractions are rounded at the same points.
 */

const BINS = 1 << 21;
const binOf = (color: number) => ((color & 0xfe) << 13) | ((color >> 2) & 0x3f80) | (color >> 17);

/** Colours are counted in eighths of a level: fine enough for averages, and no sum below outgrows a double. */
const LEVEL = 8;
const WEIGHT_POWER = 0.65;
const PASSES = 5;

/** Weighted squared distance. A uniform difference of d scores 9d². */
const cost = (dr: number, dg: number, db: number) => 2 * dr * dr + 4 * dg * dg + 3 * db * db;

/** Nearer than this (2.5 levels), an entry is used as it is: mixing would only add grain to a flat area. */
const CLOSE = cost(2.5 * LEVEL, 2.5 * LEVEL, 2.5 * LEVEL);
/** How much worse a blend counts for every unit its two colours are apart. They show as a pattern, not as a colour. */
const PATTERN = Math.fround(0.12);
/** The least a blend can cost is √(distance to the first entry · distance between the two) times half of that. */
const PATTERN_FLOOR = 0.0035;

/** 8×8 Bayer matrix, 0..63. Fixed to the screen, so still areas stay still from frame to frame. */
const BAYER = (() => {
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
 * Colours to choose from. Each knows the others from near to far, so a search that starts from a good guess can stop
 * after a few: whatever is more than twice as far from the guess as the wanted colour is cannot be nearer to it.
 */
class Choices {
  /** Set by `nearest`. */
  distance = 0;
  readonly count: number;
  private readonly lists: Uint32Array[] = [];

  /** `at` holds triplets, in eighths of a level. */
  constructor(readonly at: Int32Array) {
    this.count = at.length / 3;
  }

  /** The others from near to far: a quarter of the squared distance in the upper 24 bits, the number in the lower 8. */
  around(index: number): Uint32Array {
    const known = this.lists[index];
    if (known) return known;
    const { at, count } = this;
    const list = new Uint32Array(count);
    const p = index * 3;
    for (let i = 0, q = 0; i < count; i++, q += 3) list[i] = ((cost(at[q] - at[p], at[q + 1] - at[p + 1], at[q + 2] - at[p + 2]) >>> 2) << 8) | i;
    return (this.lists[index] = list.sort());
  }

  /** The first of the nearest entries. Any guess leads to the same answer, a good one just gets there sooner. */
  nearest(r: number, g: number, b: number, guess: number): number {
    const { at, count } = this;
    const from = cost(r - at[guess * 3], g - at[guess * 3 + 1], b - at[guess * 3 + 2]);
    let least = from;
    let index = guess;
    if (from > 0 || guess > 0) {
      const list = this.around(guess);
      for (let n = 0; n < count; n++) {
        const word = list[n];
        if ((word >>> 8) * 2 > from + least) break;
        const i = word & 255;
        const d = cost(r - at[i * 3], g - at[i * 3 + 1], b - at[i * 3 + 2]);
        if (d < least || (d === least && i < index)) {
          least = d;
          index = i;
        }
      }
    }
    this.distance = least;
    return index;
  }
}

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
  readonly rgb: Uint8Array<ArrayBuffer>;
  readonly size: number;
  /** True when every colour that was offered has its own entry. */
  readonly exact: boolean;

  private readonly answers: Uint32Array;
  private readonly owner: number;
  private readonly choices: Choices;
  private readonly exactIndex: Map<number, number> | null;
  private guess = 0;

  /** A palette that is not `lasting` may only be used until the next one is made. */
  constructor(rgb: Uint8Array<ArrayBuffer>, exact: boolean, lasting: boolean) {
    this.rgb = rgb;
    this.size = rgb.length / 3;
    this.exact = exact;
    const answers = lasting ? new Answers() : (shared ??= new Answers());
    this.answers = answers.table;
    this.owner = answers.claim();
    this.choices = new Choices(Int32Array.from(rgb, (v) => v * LEVEL));
    this.exactIndex = exact ? new Map() : null;
    for (let i = 0; exact && i < this.size; i++)
      this.exactIndex!.set(rgb[i * 3] | (rgb[i * 3 + 1] << 8) | (rgb[i * 3 + 2] << 16), i);
  }

  private answer(color: number): number {
    const bin = binOf(color);
    const known = this.answers[bin];
    if (known >>> 22 === this.owner) return known;
    const solved = this.solve(bin);
    this.answers[bin] = solved;
    return solved;
  }

  /** Works out how to show the colour in the middle of a bin. */
  private solve(bin: number): number {
    const { choices, owner } = this;
    const { at, count } = choices;
    const half = LEVEL / 2;
    const r = (bin >> 14) * 2 * LEVEL + half;
    const g = ((bin >> 7) & 127) * 2 * LEVEL + half;
    const b = (bin & 127) * 2 * LEVEL + half;
    const index = (this.guess = choices.nearest(r, g, b, this.guess));
    const { distance } = choices;
    const stamp = (owner << 22) | index;
    if (distance <= CLOSE) return stamp;

    // Find the partner whose blend with the first entry lands nearest.
    const { fround } = Math;
    const p = index * 3;
    const er = r - at[p];
    const eg = g - at[p + 1];
    const eb = b - at[p + 2];
    const list = choices.around(index);
    const whole = fround(distance);
    let least = whole;
    let partner = 0;
    let mix = 0;
    for (let n = 0; n < count; n++) {
      const word = list[n];
      // Only looked at every fourth time, because the SIMD version takes four at once.
      if ((n & 3) === 0 && (word >>> 8) * 4 * distance * PATTERN_FLOOR > least * least) break;
      const i = word & 255;
      const dr = at[i * 3] - at[p];
      const dg = at[i * 3 + 1] - at[p + 1];
      const db = at[i * 3 + 2] - at[p + 2];
      const dot = 2 * dr * er + 4 * dg * eg + 3 * db * eb;
      if (dot <= 0) continue;
      const span = fround(cost(dr, dg, db));
      const along = fround(dot);
      const t = Math.min(0.5, fround(along / span));
      const reach = fround(t * span);
      const gain = fround(t * fround(fround(along + along) - reach));
      const total = fround(fround(whole - gain) + fround(fround(reach * fround(1 - t)) * PATTERN));
      if (total < least || (total === least && mix > 0 && i < partner)) {
        least = total;
        partner = i;
        mix = t;
      }
    }
    return stamp | (Math.floor(fround(fround(mix * 64) + 0.5)) << 16) | (partner << 8);
  }

  private costOf(color: number, index: number): number {
    const p = index * 3;
    return cost((color & 255) - this.rgb[p], ((color >> 8) & 255) - this.rgb[p + 1], (color >> 16) - this.rgb[p + 2]);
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

  /** Whether this palette can show a sample of the visible pixels within a mean and a largest error, in levels. */
  fits(colors: Uint32Array, mask: Uint8Array | null, step: number, mean: number, worst: number): boolean {
    const most = 9 * worst * worst;
    let sum = 0;
    let n = 0;
    let lastColor = -1;
    let last = 0;
    for (let i = 0; i < colors.length; i += step) {
      if (mask !== null && mask[i] === 0) continue;
      const color = colors[i] & 0xffffff;
      if (color !== lastColor) {
        lastColor = color;
        last = this.costOf(color, this.answer(color) & 255);
        if (last > most) return false;
      }
      sum += last;
      n++;
    }
    return sum <= 9 * mean * mean * n;
  }
}

/** Up to `max` distinct colours, or null when there are more. */
function distinct(colors: Uint32Array, mask: Uint8Array | null, max: number): Uint8Array<ArrayBuffer> | null {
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

/** One entry per bin in use, in order of appearance. Kept between calls, because most frames need about as many. */
class Points {
  capacity = 0;
  length = 0;
  bin!: Uint32Array;
  count!: Uint32Array;
  /** Channel sums while pooling, means in eighths of a level afterwards. */
  r!: Float64Array;
  g!: Float64Array;
  b!: Float64Array;
  /** The most common exact colour, if there is one that common. */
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
      this.r[p] = Math.floor((2 * LEVEL * this.r[p] + n) / (2 * n));
      this.g[p] = Math.floor((2 * LEVEL * this.g[p] + n) / (2 * n));
      this.b[p] = Math.floor((2 * LEVEL * this.b[p] + n) / (2 * n));
      // Grows slower than area, so small coloured details still earn entries of their own.
      this.weight[p] = Math.round(16 * n ** WEIGHT_POWER);
      slot[this.bin[p]] = 0;
    }
  }
}
let points: Points | null = null;

interface Cluster {
  from: number;
  to: number;
  weight: number;
  score: number;
  axis: number;
  pivot: number;
  mean: number[];
}

/** A palette for these pixels alone. It may only be used until the next one is made. */
export function buildPalette(colors: Uint32Array, mask: Uint8Array | null, max: number): Palette {
  const few = distinct(colors, mask, max);
  if (few) return new Palette(few, true, false);

  points ??= new Points();
  points.pool(colors, mask);
  const { length: bins, r, g, b, weight: w, vote, votes, count } = points;

  const order = new Uint32Array(bins);
  for (let i = 0; i < bins; i++) order[i] = i;
  const channels = [r, g, b];
  const channelWeight = [2, 4, 3];

  const measure = (from: number, to: number): Cluster => {
    const mean = [0, 0, 0];
    let weight = 0;
    for (let i = from; i < to; i++) weight += w[order[i]];
    let axis = 0;
    let widest = -1;
    let total = 0;
    for (let c = 0; c < 3; c++) {
      const values = channels[c];
      let sum = 0;
      let squares = 0;
      for (let i = from; i < to; i++) {
        const k = order[i];
        const weighted = values[k] * w[k];
        sum += weighted;
        squares += values[k] * weighted;
      }
      mean[c] = sum / weight;
      const variance = Math.max(0, squares / weight - mean[c] * mean[c]) * channelWeight[c];
      total += variance;
      if (variance > widest) {
        widest = variance;
        axis = c;
      }
    }
    return { from, to, weight, score: to - from > 1 ? total * weight : 0, axis, pivot: mean[axis], mean };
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
      clusters[pick].score = 0;
      continue;
    }
    clusters[pick] = measure(from, lo);
    clusters.push(measure(lo, to));
  }

  const k = clusters.length;
  const owner = new Uint8Array(bins);
  let centers = new Int32Array(k * 3);
  clusters.forEach(({ from, to, mean }, c) => {
    for (let i = from; i < to; i++) owner[order[i]] = c;
    for (let j = 0; j < 3; j++) centers[c * 3 + j] = Math.floor(mean[j] + 0.5);
  });

  const total = new Float64Array(k * 4);
  for (let pass = 0; ; pass++) {
    const choices = new Choices(centers);
    let moved = false;
    total.fill(0);
    for (let i = 0; i < bins; i++) {
      const c = choices.nearest(r[i], g[i], b[i], owner[i]);
      if (c !== owner[i]) {
        owner[i] = c;
        moved = true;
      }
      total[c * 4] += r[i] * w[i];
      total[c * 4 + 1] += g[i] * w[i];
      total[c * 4 + 2] += b[i] * w[i];
      total[c * 4 + 3] += w[i];
    }
    if (pass === PASSES || (pass > 0 && !moved)) break;
    centers = centers.slice();
    for (let c = 0; c < k; c++) {
      const weight = total[c * 4 + 3];
      if (weight === 0) continue;
      for (let j = 0; j < 3; j++) centers[c * 3 + j] = Math.floor(total[c * 4 + j] / weight + 0.5);
    }
  }

  const heaviest = new Int32Array(k).fill(-1);
  for (let i = 0; i < bins; i++) {
    const c = owner[i];
    if (votes[i] * 10 > count[i] * 3 && (heaviest[c] < 0 || w[i] > w[heaviest[c]])) heaviest[c] = i;
  }
  const rgb = new Uint8Array(k * 3);
  for (let c = 0; c < k; c++) {
    const top = heaviest[c];
    if (top >= 0 && w[top] * 20 > total[c * 4 + 3] * 7) {
      const color = vote[top];
      rgb[c * 3] = color & 255;
      rgb[c * 3 + 1] = (color >> 8) & 255;
      rgb[c * 3 + 2] = color >> 16;
    } else for (let j = 0; j < 3; j++) rgb[c * 3 + j] = Math.min(255, (centers[c * 3 + j] + LEVEL / 2) >> 3);
  }
  return new Palette(rgb, false, false);
}
