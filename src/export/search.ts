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

/** Aim a little below the limit: sizes are never predicted exactly. */
const AIM = 0.982;
/** And by this share of the doubt about the prediction, because a file that fits teaches more than one that is given up. */
const CAUTION = 0.5;
/** A file that uses this much of the limit is good enough. The more trials it took, the less is worth another one. */
const ENOUGH = [0.955, 0.955, 0.945, 0.935, 0.92, 0.9];
const enough = (trials: number) => ENOUGH[Math.min(trials, ENOUGH.length) - 1];
const FIRST_QUALITY = 0.8;
/** Below this, a smaller picture looks better than a worse one… */
const SHRINK_BELOW = 0.45;
/** …which then can be this good. */
const AFTER_SHRINK = 0.6;
const LOWEST_QUALITY = 0.04;
const MOST_TRIALS = 9;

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

/** Everything worth trying, the best first: as good as it gets, then less good, then smaller and slower, then all of it. */
export function choices({ fps, priority, minScale, firstScale = 1, whole = false, step = 0.004 }: Omit<SearchOptions, 'limit' | 'weigh'>): Trial[] {
  const found: Trial[] = [];
  const full = { scale: 1, fps };
  const smallest = whole ? { scale: firstScale, fps } : reshape(full, 1e-9, priority, minScale);
  /** Steps of 1.5% are finer than any prediction. */
  const grain = Math.max(1, Math.round(0.01 / step));
  const worsen = (shape: Shape, from: number, to: number) => {
    for (let n = Math.round(from / step); n * step > to - step / 2; n -= grain) found.push({ ...shape, quality: n * step });
  };
  const end = Math.max(LOWEST_QUALITY, step);
  const alone = smallest.scale === 1 && smallest.fps === fps;
  worsen(full, 1, alone ? end : SHRINK_BELOW);
  if (alone) return found;
  const quality = Math.round(AFTER_SHRINK / step) * step;
  for (let factor = 0.985; ; factor *= 0.985) {
    const shape = whole ? { scale: Math.max(firstScale, factor ** (1 / SCALE_POWER)), fps } : reshape(full, factor, priority, minScale);
    if (shape.scale <= smallest.scale * 1.0001 && shape.fps <= smallest.fps * 1.0001) break;
    found.push({ ...shape, quality });
  }
  worsen(smallest, AFTER_SHRINK, end);
  return found;
}

interface Lesson {
  trial: Trial;
  bytes: number;
  /** A forecast can be far off, but then others for the same clip are too. */
  forecast: boolean;
}

/** How far a clip may depart from the assumed reaction to scale, frame rate and quality. */
const DOUBTS = [0.3, 0.4, 0.5] as const;
/** By how much sizes stray from any such rule, and over which distance: both as logarithms of a size. */
const STRAY = 0.2;
const REACH = 0.5;
const ERROR = 0.01;
const FORECAST_ERROR = 0.15;
const FORECAST_BIAS = 0.25;

/**
 * Learns from the files made so far how the size depends on the settings, and predicts it for others.
 * This is a Gaussian process on the logarithm of the size: near files that were made it goes by those, far away by the usual rules.
 */
export class Experience {
  private readonly lessons: { place: number[]; forecast: boolean }[] = [];
  private lower: number[][] = [];
  private weights: number[] = [];

  constructor(private readonly fps: number, private readonly slope: number, private readonly centre: number, lessons: readonly Lesson[]) {
    this.lessons = lessons.map(({ trial, forecast }) => ({ place: this.place(trial), forecast }));
    const matrix = this.lessons.map((a, i) => this.lessons.map((b, j) => {
      const shared = a.forecast && b.forecast ? FORECAST_BIAS ** 2 : 0;
      return this.akin(a.place, b.place) + shared + (i === j ? (a.forecast ? FORECAST_ERROR : ERROR) ** 2 : 0);
    }));
    // Cholesky decomposition: matrix = lower · lowerᵀ
    for (let i = 0; i < matrix.length; i++) {
      this.lower.push([]);
      for (let j = 0; j <= i; j++) {
        let sum = matrix[i][j];
        for (let k = 0; k < j; k++) sum -= this.lower[i][k] * this.lower[j][k];
        this.lower[i].push(i === j ? Math.sqrt(Math.max(sum, 1e-9)) : sum / this.lower[j][j]);
      }
    }
    const rest = lessons.map(({ bytes, trial }) => Math.log(bytes) - this.centre - this.usual(trial));
    const half = this.solve(rest);
    this.weights = Array.from({ length: half.length }, () => 0);
    for (let i = half.length - 1; i >= 0; i--) {
      let sum = half[i];
      for (let k = i + 1; k < half.length; k++) sum -= this.lower[k][i] * this.weights[k];
      this.weights[i] = sum / this.lower[i][i];
    }
  }

  /** Settings as the logarithms by which they usually change the size. */
  private place({ scale, fps, quality }: Trial): number[] {
    return [SCALE_POWER * Math.log(scale), FPS_POWER * Math.log(fps / this.fps), this.slope * (quality - 1)];
  }

  /** The logarithm of the size a file would have if the clip kept to the rules. */
  usual(trial: Trial): number {
    const [scale, fps, quality] = this.place(trial);
    return scale + fps + quality;
  }

  /** How much two places have to do with each other. */
  private akin(a: number[], b: number[]): number {
    // Nothing is known about the size as such, so that comes from the files alone.
    let sum = 9;
    let far = 0;
    for (let k = 0; k < 3; k++) {
      sum += DOUBTS[k] ** 2 * a[k] * b[k];
      far += (a[k] - b[k]) ** 2;
    }
    return sum + STRAY ** 2 * Math.exp(-far / (2 * REACH ** 2));
  }

  private solve(right: number[]): number[] {
    const found: number[] = [];
    for (let i = 0; i < right.length; i++) {
      let sum = right[i];
      for (let k = 0; k < i; k++) sum -= this.lower[i][k] * found[k];
      found.push(sum / this.lower[i][i]);
    }
    return found;
  }

  /** Expected bytes, and the doubt about them as the logarithm of a factor. */
  predict(trial: Trial): { bytes: number; doubt: number } {
    const place = this.place(trial);
    const ties = this.lessons.map((lesson) => this.akin(place, lesson.place));
    const known = this.solve(ties).reduce((sum, v) => sum + v * v, 0);
    const mean = ties.reduce((sum, tie, i) => sum + tie * this.weights[i], this.centre + this.usual(trial));
    return { bytes: Math.exp(mean), doubt: Math.sqrt(Math.max(0, this.akin(place, place) - known)) };
  }
}

/**
 * How far below the smallest file that was too big the next one has to be, after so many of them in a row. Without this,
 * wrong forecasts would lead to one that is just as much too big, over and over. With a file that fits, this is a share of
 * the way to that one, otherwise a logarithm.
 */
const LEAP = { between: [0.04, 0.1, 0.3, 0.5], below: [0, 0, 0.12, 0.25, 0.5, 1, 1.5, 2] };

const same = (a: Trial, b: Trial, step: number) =>
  Math.abs(a.quality - b.quality) < step * 0.9 && Math.abs(a.scale / b.scale - 1) < 0.004 && Math.abs(a.fps / b.fps - 1) < 0.01;

/** Resolves to null when not even the smallest file fits. */
export async function search<T>(options: SearchOptions<T>): Promise<SearchResult<T> | null> {
  const { limit, fps, firstScale = 1, step = 0.004, whole = false, slope = QUALITY_SLOPE, weigh } = options;
  const list = choices(options);
  const last = list[list.length - 1];
  let trial: Trial = { scale: firstScale, fps, quality: Math.round((options.firstQuality ?? FIRST_QUALITY) / step) * step };
  let best: (SearchResult<T> & { rank: number }) | null = null;
  const lessons: (Lesson & { again?(): number })[] = [];
  /** Files that were not made, but of which it is clear how large they would be. */
  const hints: Lesson[] = [];
  /** Files in a row that were too big. */
  let misses = 0;

  /** Where in the list settings belong: before everything that is worse in every way. */
  const rankOf = (trial: Trial) => {
    const at = list.findIndex((c) => c.scale <= trial.scale * 1.0001 && c.fps <= trial.fps * 1.0001 && c.quality <= trial.quality + 1e-9);
    return at < 0 ? list.length : at;
  };

  for (let number = 1; number <= MOST_TRIALS; number++) {
    const { bytes, complete, again, perfect, least, made } = await weigh(trial, number);
    // What was given up may look better by now.
    for (const lesson of lessons) if (lesson.again) lesson.bytes = lesson.again();
    // More quality would have given the same file.
    const seen = perfect ? { ...trial, quality: 1 } : trial;
    lessons.push({ trial: seen, bytes, forecast: !complete, again });
    if (least && trial.quality > last.quality + step) hints.push({ trial: { ...trial, quality: last.quality }, bytes, forecast: true });
    if (complete && bytes <= limit) {
      const rank = rankOf(seen);
      if (!best || rank < best.rank) best = { trial, bytes, made, rank };
      if (bytes >= limit * enough(number)) break;
      misses = 0;
    } else misses++;

    const experience = new Experience(fps, slope, Math.log(limit), [...lessons, ...hints]);
    /** What was given up is left out where it now looks as if it might have fitted after all. */
    const settled = lessons.filter((l) => !l.forecast || l.bytes > limit * 1.02);
    const known = (candidate: Trial) => settled.some((l) => same(l.trial, candidate, step));
    const floor = best ? experience.usual(best.trial) : -Infinity;
    const ceiling = Math.min(Infinity, ...settled.filter((l) => l.bytes > limit).map((l) => experience.usual(l.trial)).filter((size) => size > floor));
    const leap = (steps: number[]) => steps[Math.min(misses, steps.length - 1)];
    const most = ceiling - (best ? leap(LEAP.between) * (ceiling - floor) : leap(LEAP.below));
    const fits = (candidate: Trial) => {
      if (experience.usual(candidate) > most) return false;
      const { bytes, doubt } = experience.predict(candidate);
      return bytes * Math.exp(CAUTION * doubt) <= limit * AIM;
    };
    const next = list.slice(0, best?.rank).find((candidate) => fits(candidate) && !known(candidate));
    if (!next) {
      if (best || known(last) || same(trial, last, step)) break;
      // Nothing seems to fit. The very least is worth a try, unless it is far from fitting or there is another way.
      if (whole && experience.predict(last).bytes > limit * 1.25) break;
    }
    trial = next ?? last;
  }
  return best && { trial: best.trial, bytes: best.bytes, made: best.made };
}
