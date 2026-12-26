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

export interface Weighed {
  bytes: number;
  /** False when the trial was given up early because it was going to be too big. `bytes` is then a forecast. */
  complete: boolean;
}

export interface SearchOptions {
  limit: number;
  /** Largest shape allowed. */
  fps: number;
  priority: Priority;
  /** Smallest scale that still makes sense. */
  minScale: number;
  /** Where to begin. Large pictures take long to make, so they are only tried once it turns out that there is room. */
  firstScale?: number;
  weigh(trial: Trial, number: number): Promise<Weighed>;
}

export interface SearchResult {
  trial: Trial;
  bytes: number;
}

/** Aim a little below the limit: sizes are never predicted exactly. */
const AIM = 0.982;
/** A file that uses this much of the limit is good enough. */
const ENOUGH = 0.955;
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

export interface Pass {
  bitrate: number;
  bytes: number;
}

/**
 * Bitrate for the next pass of a video, or null when another pass would not get any closer. Encoders treat a bitrate as
 * a suggestion, and how closely they follow it depends on the clip, so this goes by what the earlier passes gave.
 */
export function nextBitrate(passes: readonly Pass[], target: number, most: number): number | null {
  const last = passes[passes.length - 1];
  const sorted = [...passes].sort((a, b) => a.bitrate - b.bitrate);
  const below = sorted.filter((p) => p.bytes <= target).at(-1);
  const above = sorted.find((p) => p.bytes > target);
  let next: number;
  if (below && above) {
    const share = (target - below.bytes) / (above.bytes - below.bytes);
    next = below.bitrate + (above.bitrate - below.bitrate) * Math.min(0.95, Math.max(0.05, share));
  } else {
    const [a, b] = [sorted[0], sorted[sorted.length - 1]];
    let power = 1;
    if (b.bitrate > a.bitrate * 1.02) {
      power = Math.log(b.bytes / a.bytes) / Math.log(b.bitrate / a.bitrate);
      // More bits no longer change anything: the picture is as good as this encoder makes it.
      if (below && power < 0.12) return null;
      power = Math.min(2, Math.max(0.3, power));
    }
    const from = below ? b : a;
    next = from.bitrate * Math.min(3, Math.max(0.1, (target / from.bytes) ** (1 / power)));
  }
  next = Math.min(most, Math.max(6000, next));
  return Math.abs(next / last.bitrate - 1) < 0.004 ? null : next;
}

/** Resolves to null when not even the smallest file fits. */
export async function search({ limit, fps, priority, minScale, firstScale = 1, weigh }: SearchOptions): Promise<SearchResult | null> {
  let shape: Shape = { scale: firstScale, fps };
  let quality = FIRST_QUALITY;
  let slope = QUALITY_SLOPE;
  let best: SearchResult | null = null;
  /** Results for the current shape. */
  let known: { quality: number; bytes: number }[] = [];

  for (let number = 1; number <= MOST_TRIALS; number++) {
    const trial = { ...shape, quality };
    const { bytes, complete } = await weigh(trial, number);
    known.push({ quality, bytes });
    if (complete && bytes <= limit) {
      // Trials move towards the limit, so among those that fit, the biggest is the best.
      if (!best || bytes > best.bytes || shape.scale !== best.trial.scale || shape.fps !== best.trial.fps) best = { trial, bytes };
      if (bytes >= limit * ENOUGH) return best;
      if (quality >= 1) {
        const growth = Math.min(1 / shape.scale, ((limit * GROW_AIM) / bytes) ** (1 / SCALE_POWER));
        if (growth < 1.05) return best;
        shape = { ...shape, scale: Math.min(1, shape.scale * growth) };
        known = [];
        continue;
      }
    }

    known.sort((a, b) => a.quality - b.quality);
    const below = known.filter((k) => k.bytes <= limit).at(-1);
    const above = known.find((k) => k.bytes > limit);
    if (known.length > 1) {
      // Measured beats assumed.
      const [a, b] = below && above ? [below, above] : [known[0], known[known.length - 1]];
      if (b.quality - a.quality > 0.005) slope = Math.min(8, Math.max(0.25, Math.log(b.bytes / a.bytes) / (b.quality - a.quality)));
    }
    const from = above && below ? (limit / below.bytes < above.bytes / limit ? below : above) : (above ?? below)!;
    let next = from.quality + Math.log((limit * AIM) / from.bytes) / slope;

    if (!below && next < (known.length > 2 ? LOWEST_QUALITY : SHRINK_BELOW)) {
      const smallest = shape.scale <= minScale * 1.001 && shape.fps <= MIN_FPS * 1.001;
      if (!smallest) {
        // Forecasts of runs that were given up are rough, so do not shrink by more than a sixth of it at a time.
        const factor = Math.max(0.02, ((limit * AIM) / from.bytes) * Math.exp(slope * (from.quality - AFTER_SHRINK)));
        shape = reshape(shape, factor, priority, minScale);
        quality = AFTER_SHRINK;
        known = [];
        continue;
      }
      if (quality <= LOWEST_QUALITY) return best;
    }
    if (below && above) {
      const gap = above.quality - below.quality;
      if (gap < 0.012) return best;
      // Stay inside the bracket, and off its ends: otherwise a bad slope can make it creep.
      next = Math.min(above.quality - gap * 0.08, Math.max(below.quality + gap * 0.08, next));
    }
    next = Math.min(1, Math.max(LOWEST_QUALITY, next));
    if (known.some((k) => Math.abs(k.quality - next) < 0.004)) return best;
    quality = next;
  }
  return best;
}
