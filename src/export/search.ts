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
  /** Below this quality, a smaller picture looks better than a worse one. */
  shrinkBelow?: number;
  /** For encoders whose files jump in size from one shape to the next, but grow steadily with quality: that is used to get closer to the limit. */
  jumpy?: boolean;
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
const SHRINK_BELOW = 0.45;
/** A smaller picture then can be this many times as good. */
const AFTER_SHRINK = 4 / 3;
const LOWEST_QUALITY = 0.04;
const MOST_TRIALS = 9;
/** Once only the quality is left to be found, the end is near. */
const LAST_TRIALS = 2;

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
export function choices({ fps, priority, minScale, shrinkBelow = SHRINK_BELOW, step = 0.004 }: Omit<SearchOptions, 'limit' | 'weigh'>): Trial[] {
  const found: Trial[] = [];
  const full = { scale: 1, fps };
  const smallest = reshape(full, 1e-9, priority, minScale);
  /** Steps of 1.5% are finer than any prediction. */
  const grain = Math.max(1, Math.round(0.01 / step));
  const worsen = (shape: Shape, from: number, to: number) => {
    for (let n = Math.round(from / step); n * step > to - step / 2; n -= grain) found.push({ ...shape, quality: n * step });
  };
  const end = Math.max(LOWEST_QUALITY, step);
  const alone = smallest.scale === 1 && smallest.fps === fps;
  worsen(full, 1, alone ? end : shrinkBelow);
  if (alone) return found;
  const quality = Math.round((shrinkBelow * AFTER_SHRINK) / step) * step;
  for (let factor = 0.985; ; factor *= 0.985) {
    const shape = reshape(full, factor, priority, minScale);
    if (shape.scale <= smallest.scale * 1.0001 && shape.fps <= smallest.fps * 1.0001) break;
    found.push({ ...shape, quality });
  }
  worsen(smallest, quality, end);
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

/** With jumpy encoders, the shape is settled once a file uses this much of the limit… */
const NEARLY = 0.8;
/** …or one that was only this much larger, as a logarithm, was too big. */
const CLOSE = 0.12;
/** How quickly their files grow with quality, unless that was seen: bytes ~ e^(growth·quality). */
const GROWTH = { least: 1, usual: 2, most: 8 };
/** More quality than this is not worth another file. */
const SLIGHT = 0.01;
/** A smaller or slower picture never has to be better than this. If there still is room, it had better be larger. */
const PLENTY = 0.85;
const NEARLY_PLENTY = 0.8;

const alike = (a: Shape, b: Shape) => a.scale === b.scale && a.fps === b.fps;

/**
 * The same shape with as much more quality as the rest of the limit allows, up to `most`. Null if there is nothing left
 * to try. `misses` is how many files in a row were too big.
 */
function refine(shape: Shape, lessons: readonly Lesson[], limit: number, step: number, most: number, misses: number): Trial | null {
  const tried = lessons.filter((l) => alike(l.trial, shape)).sort((a, b) => a.trial.quality - b.trial.quality);
  const { trial, bytes } = tried.findLast((l) => !l.forecast && l.bytes <= limit)!;
  const above = tried.find((l) => l.trial.quality > trial.quality + step / 2 && l.bytes > limit);
  const below = tried.findLast((l) => l.trial.quality < trial.quality - step / 2 && !l.forecast);
  const room = (above ? above.trial.quality - step : most) - trial.quality;
  const least = Math.max(step, SLIGHT);
  if (room < least - 1e-9) return null;
  // A forecast that is far off the limit is no measure.
  const other = above && above.bytes < limit * 1.3 ? above : below;
  const seen = other ? Math.log(other.bytes / bytes) / (other.trial.quality - trial.quality) : GROWTH.usual;
  const more = Math.log((limit * AIM) / bytes) / Math.min(GROWTH.most, Math.max(GROWTH.least, seen));
  // Sizes can also jump somewhere in between. Then only halving what is left leads there.
  const way = above ? (above.trial.quality - trial.quality) * (misses > 1 ? 0.5 : 0.75) : 1;
  const steps = Math.floor(Math.min(room, Math.max(least, Math.min(way, more))) / step + 0.25);
  return { ...trial, quality: trial.quality + steps * step };
}

const same = (a: Trial, b: Trial, step: number) =>
  Math.abs(a.quality - b.quality) < step * 0.9 && Math.abs(a.scale / b.scale - 1) < 0.004 && Math.abs(a.fps / b.fps - 1) < 0.01;

/** Resolves to null when not even the smallest file fits. */
export async function search<T>(options: SearchOptions<T>): Promise<SearchResult<T> | null> {
  const { limit, fps, firstScale = 1, step = 0.004, slope = QUALITY_SLOPE, jumpy = false, weigh } = options;
  const list = choices(options);
  const last = list[list.length - 1];
  /** The whole picture, just good enough. */
  const plain = list.findLast((c) => c.scale === 1 && c.fps === fps)!;
  let trial: Trial = { scale: firstScale, fps, quality: Math.round((options.firstQuality ?? FIRST_QUALITY) / step) * step };
  let best: (SearchResult<T> & { rank: number }) | null = null;
  const lessons: (Lesson & { again?(): number })[] = [];
  /** Files that were not made, but of which it is clear how large they would be. */
  const hints: Lesson[] = [];
  /** Files in a row that were too big. */
  let misses = 0;
  /** Set while the shape is settled, and only the quality is left to be found. */
  let refining = false;

  /** Where in the list settings belong: before everything that is worse in every way. */
  const rankOf = (trial: Trial) => {
    const at = list.findIndex((c) => c.scale <= trial.scale * 1.0001 && c.fps <= trial.fps * 1.0001 && c.quality <= trial.quality + 1e-9);
    return at < 0 ? list.length : at;
  };

  for (let number = 1; number <= MOST_TRIALS + (refining ? LAST_TRIALS : 0); number++) {
    const { bytes, complete, again, perfect, least, made } = await weigh(trial, number);
    // What was given up may look better by now.
    for (const lesson of lessons) if (lesson.again) lesson.bytes = lesson.again();
    // More quality would have given the same file.
    const seen = perfect ? { ...trial, quality: 1 } : trial;
    lessons.push({ trial: seen, bytes, forecast: !complete, again });
    if (least && trial.quality > last.quality + step) hints.push({ trial: { ...trial, quality: last.quality }, bytes, forecast: true });
    if (complete && bytes <= limit) {
      const rank = rankOf(seen);
      if (!best || rank < best.rank || (jumpy && rank === best.rank && trial.quality > best.trial.quality)) best = { trial, bytes, made, rank };
      misses = 0;
    } else misses++;
    if (best && best.bytes >= limit * enough(number)) break;

    const experience = new Experience(fps, slope, Math.log(limit), [...lessons, ...hints]);
    /** What was given up is left out where it now looks as if it might have fitted after all. */
    const settled = lessons.filter((l) => !l.forecast || l.bytes > limit * 1.02);
    const known = (candidate: Trial) => settled.some((l) => same(l.trial, candidate, step));
    const floor = best ? experience.usual(best.trial) : -Infinity;
    const ceiling = Math.min(Infinity, ...settled.filter((l) => l.bytes > limit).map((l) => experience.usual(l.trial)).filter((size) => size > floor));
    const leap = (steps: number[]) => steps[Math.min(misses + (jumpy ? 1 : 0), steps.length - 1)];
    const most = ceiling - (best ? leap(LEAP.between) * (ceiling - floor) : leap(LEAP.below));
    const fits = (candidate: Trial) => {
      if (experience.usual(candidate) > most) return false;
      const { bytes, doubt } = experience.predict(candidate);
      return bytes * Math.exp(CAUTION * doubt) <= limit * AIM;
    };
    const whole = best !== null && alike(best.trial, plain);
    if (jumpy && best && !perfect && (best.bytes > limit * NEARLY || ceiling - floor < CLOSE)) refining = true;
    if (best && !whole && best.trial.quality > NEARLY_PLENTY) refining = false;
    let next = refining && best ? refine(best.trial, lessons, limit, step, whole ? 1 : PLENTY, misses) : list.slice(0, best?.rank).find((candidate) => fits(candidate) && !known(candidate));
    // Smaller or fewer pictures of what only moves about can even take more, so this has to be ruled out first.
    if (jumpy && next && !alike(next, plain) && !lessons.some((l) => alike(l.trial, plain) && l.trial.quality < plain.quality + step)) {
      const { bytes, doubt } = experience.predict(plain);
      if (bytes * Math.exp(-doubt) < limit) next = plain;
    }
    // When nothing seems to fit, the very least is worth a try.
    if (!next && (best || known(last) || same(trial, last, step))) break;
    trial = next ?? last;
  }
  return best && { trial: best.trial, bytes: best.bytes, made: best.made };
}
