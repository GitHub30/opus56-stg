/** Finds the best-looking file that still fits a size limit, by making real files and weighing them. */

export type Priority = 'sharp' | 'balanced' | 'smooth';

/** How large and how smooth. `scale` is relative to the largest size the result may have. */
export interface Shape {
  scale: number;
  fps: number;
}

export interface Trial extends Shape {
  /** 0..1. What it means is up to the format. */
  quality: number;
}

export interface Weighed<T = unknown> {
  bytes: number;
  /** False when the trial was given up early because it was going to be too big. `bytes` is then a forecast. */
  complete: boolean;
  /** A better forecast, now that more is known about the clip. */
  again?(): number;
  /** True when a higher quality would not change the picture any more. */
  perfect?: boolean;
  /** True when a lower quality would not make the file any smaller. */
  least?: boolean;
  /** Handed back with the result. Only the best is kept, because a single file can fill half the memory. */
  made?: T;
}

export interface SearchOptions<T = unknown> {
  limit: number;
  /** Largest shape allowed. */
  fps: number;
  priority: Priority;
  /** Smallest scale that still makes sense. */
  minScale: number;
  /** Where to begin. Large pictures take long to make, so they are only tried once it turns out that there is room. */
  firstScale?: number;
  firstQuality?: number;
  /** Smallest difference in quality that makes any. */
  step?: number;
  /** How much more a file weighs for more quality, before anything is known: bytes ~ e^(slope·quality). */
  slope?: number;
  /** Rather gives up than make the picture smaller or slower than at the start. */
  whole?: boolean;
  weigh(trial: Trial, number: number): Promise<Weighed<T>>;
}

export interface SearchResult<T = unknown> {
  trial: Trial;
  bytes: number;
  made?: T;
}

/** A file is only given up if it would be too big even with a rest that is this quiet, compared with the part before. */
const QUIETER = 0.15;
/** Aim a little below the limit: sizes are never predicted exactly. */
const AIM = 0.982;
/** A file that uses this much of the limit is good enough. After a few trials, a little less is. */
const enough = (trials: number) => (trials < 5 ? 0.955 : trials < 7 ? 0.93 : 0.9);
const FIRST_QUALITY = 0.8;
/** Below this, a smaller picture looks better than a worse one. */
const SHRINK_BELOW = 0.42;
/** Quality to expect after changing the shape. */
const AFTER_SHRINK = 0.62;
const LOWEST_QUALITY = 0.04;
const MOST_TRIALS = 9;
/** Share of the limit to aim for when the picture is enlarged. A miss is made up for with a little less quality. */
const GROW_AIM = 0.93;

// How file size reacts, before anything is known about the clip: bytes ~ scale^1.7 · fps^0.75 · e^(1.7·quality).
const SCALE_POWER = 1.7;
const FPS_POWER = 0.75;
const QUALITY_SLOPE = 1.7;

const MIN_FPS = 5;
/** Movement still reads as movement down to about here. */
const EASY_FPS = 10;

/** A shape whose files are about `factor` times as big. */
export function reshape(shape: Shape, factor: number, priority: Priority, minScale: number): Shape {
  let left = Math.log(Math.min(1, factor));
  let { scale, fps } = shape;
  const slower = (share: number, floor: number) => {
    const next = Math.min(fps, Math.max(floor, fps * Math.exp((left * share) / FPS_POWER)));
    left -= Math.log(next / fps) * FPS_POWER;
    fps = next;
  };
  const smaller = (share: number, floor: number) => {
    const next = Math.min(scale, Math.max(minScale, floor, scale * Math.exp((left * share) / SCALE_POWER)));
    left -= Math.log(next / scale) * SCALE_POWER;
    scale = next;
  };
  if (priority === 'sharp') {
    slower(1, 8);
    smaller(1, 0);
  } else if (priority === 'smooth') {
    smaller(1, 0.4);
    slower(1, 12);
    smaller(1, 0);
  } else {
    slower(0.4, EASY_FPS);
    smaller(1, 0.45);
    slower(1, EASY_FPS);
    smaller(1, 0);
  }
  slower(1, MIN_FPS);
  return { scale, fps };
}

/** The way back: a shape whose files are about `factor` times as big, but no larger than the whole picture at `fps`. */
export function enlarge(shape: Shape, factor: number, priority: Priority, fps: number): Shape {
  let left = Math.log(Math.max(1, factor));
  const next = { ...shape };
  const faster = (share: number) => {
    const to = Math.min(fps, next.fps * Math.exp((left * share) / FPS_POWER));
    left = Math.max(0, left - Math.log(to / next.fps) * FPS_POWER);
    next.fps = to;
  };
  const larger = (share: number) => {
    const to = Math.min(1, next.scale * Math.exp((left * share) / SCALE_POWER));
    left = Math.max(0, left - Math.log(to / next.scale) * SCALE_POWER);
    next.scale = to;
  };
  if (priority === 'smooth') faster(1);
  larger(priority === 'balanced' ? 0.6 : 1);
  faster(1);
  larger(1);
  return next;
}

/** Share of a clip's bytes, without its first frame, that has been written once a share of its length is done. */
export type Rhythm = (done: number) => number;

/** Watches a file grow, to tell early on what it is going to weigh. No time should be lost on one that is too big. */
export class Outlook {
  /** True once there is no point in going on. */
  lost = false;
  /** Bytes of the first frame. That one is a whole picture, so it says nothing about the others. */
  private first = 0;
  private bytes = 0;
  private done = 0;
  private over = 0;
  private readonly course: { done: number; bytes: number }[] = [];

  /** Recordings have busy and quiet parts. Where those are is known once one file of the clip has been finished. */
  constructor(private readonly limit: number, private readonly rhythm: Rhythm | null) {}

  /** To be told after each frame how large the file is and which share of the clip is in it. */
  add(bytes: number, done: number): void {
    this.first ||= bytes;
    this.bytes = bytes;
    this.done = done;
    this.course.push({ done, bytes });
    if (bytes > this.limit) this.lost = true;
    else if (this.rhythm) {
      this.over = done > 0.1 && this.total(this.rhythm) > this.limit * 1.05 ? this.over + 1 : 0;
      if (this.over > 6) this.lost = true;
    } else if (done > 0.05 && this.first + (bytes - this.first) * (1 + (QUIETER * (1 - done)) / done) > this.limit) this.lost = true;
  }

  /** What the whole file is going to weigh, judged by the part that is done. */
  total(rhythm: Rhythm | null = this.rhythm): number {
    const start = this.course[0]?.done ?? 0;
    const share = rhythm ? Math.max(rhythm(this.done), 0.02) : (this.done - start) / (1 - start);
    return share > 0 ? this.first + (this.bytes - this.first) / share : this.bytes;
  }

  /** Only makes sense for a finished file. */
  learn(): Rhythm {
    const { course, first, bytes } = this;
    const rest = bytes - first;
    return (done) => {
      if (rest <= 0 || done >= 1) return 1;
      let [low, high] = [0, course.length - 1];
      while (low < high) {
        const middle = (low + high) >> 1;
        if (course[middle].done < done) low = middle + 1;
        else high = middle;
      }
      const after = course[low];
      const before = course[low - 1] ?? { done: 0, bytes: first };
      const between = after.done > before.done ? (done - before.done) / (after.done - before.done) : 1;
      return (before.bytes + (after.bytes - before.bytes) * Math.min(1, between) - first) / rest;
    };
  }
}

/** Resolves to null when not even the smallest file fits. */
export async function search<T>(options: SearchOptions<T>): Promise<SearchResult<T> | null> {
  const { limit, fps, priority, minScale, firstScale = 1, firstQuality = FIRST_QUALITY, step = 0.004, whole = false, weigh } = options;
  const snap = (quality: number) => Math.round(quality / step) * step;
  let shape: Shape = { scale: firstScale, fps };
  let quality = snap(firstQuality);
  const assumed = options.slope ?? QUALITY_SLOPE;
  let slope = assumed;
  let best: SearchResult<T> | null = null;
  /** Results for the current shape. */
  let known: { quality: number; bytes: number; again?(): number }[] = [];
  /** How much the size reacts to the shape, compared with what `reshape` assumes. Some clips hardly do. */
  let response = 1;
  /** What a new shape was chosen for: the size a file would have had in the old one, and by how much it should shrink. */
  let hope: { before: number; factor: number } | null = null;

  for (let number = 1; number <= MOST_TRIALS; number++) {
    const trial = { ...shape, quality };
    const { bytes, complete, again, perfect, least = false, made } = await weigh(trial, number);
    // What was given up may look better by now. If it might even have fitted, it is better forgotten.
    known = known.map((k) => (k.again ? { ...k, bytes: k.again() } : k)).filter((k) => !k.again || k.bytes > limit * 1.02);
    known.push({ quality, bytes, again });
    if (hope) {
      response = Math.min(1.2, Math.max(0.25, Math.log(bytes / hope.before) / Math.log(hope.factor)));
      hope = null;
    }
    known.sort((a, b) => a.quality - b.quality);
    const below = known.filter((k) => k.bytes <= limit).at(-1);
    const above = known.find((k) => k.bytes > limit);
    if (complete && bytes <= limit) {
      // Shapes are only changed for the better, or because nothing fitted. Within one, more quality is better, even if
      // the file happens to be smaller: some encoders waste bits when they are told to save them.
      if (!best || quality > best.trial.quality || shape.scale !== best.trial.scale || shape.fps !== best.trial.fps) best = { trial, bytes, made };
      if (bytes >= limit * enough(number)) return best;
      if (quality >= 1 || (perfect && !above)) {
        const larger = enlarge(shape, (limit * GROW_AIM) / bytes, priority, fps);
        if (larger.scale < shape.scale * 1.05 && larger.fps < shape.fps * 1.05) return best;
        shape = larger;
        known = [];
        continue;
      }
    }

    let flat = false;
    if (known.length > 1) {
      // Measured beats assumed, and what counts is how the size changes near the limit.
      const [a, b] = below && above ? [below, above] : above ? known : known.slice(-2);
      if (b.quality - a.quality > 0.005) slope = Math.min(8, Math.log(b.bytes / a.bytes) / (b.quality - a.quality));
      // No difference: both are more than the clip needs, or less than it can do with. That will change further on.
      flat = !(slope > 0.25);
      if (flat) slope = assumed;
    }
    const from = above && below ? (limit / below.bytes < above.bytes / limit ? below : above) : (above ?? below)!;
    let next = from.quality + Math.log((limit * AIM) / from.bytes) / slope;
    if (flat && !below) next = Math.min(next, from.quality - 0.15);
    if (flat && !above) next = Math.max(next, from.quality + 0.2);

    if (!below && whole) {
      if (least || quality <= LOWEST_QUALITY || next < -0.15) return null;
    } else if (!below && (least || next < (known.length > 2 ? LOWEST_QUALITY : SHRINK_BELOW))) {
      const smallest = shape.scale <= minScale * 1.001 && shape.fps <= MIN_FPS * 1.001;
      if (!smallest) {
        const before = from.bytes * Math.exp(slope * (AFTER_SHRINK - from.quality));
        const factor = Math.max(0.02, Math.min(0.97, (limit * AIM) / before) ** (1 / response));
        shape = reshape(shape, factor, priority, minScale);
        hope = { before, factor };
        quality = snap(AFTER_SHRINK);
        known = [];
        continue;
      }
      if (quality <= LOWEST_QUALITY) return best;
    }
    next = Math.min(1, Math.max(LOWEST_QUALITY, next));
    if (below && above) {
      const gap = above.quality - below.quality;
      if (gap < step * 1.5 || gap < 0.012) return best;
      // Stay inside the bracket, and off its ends: otherwise a bad slope can make it creep.
      const margin = Math.max(step, gap * 0.08);
      next = Math.min(above.quality - margin, Math.max(below.quality + margin, next));
    }
    next = snap(next);
    if (known.some((k) => Math.abs(k.quality - next) < step * 0.9)) return best;
    quality = next;
  }
  return best;
}
