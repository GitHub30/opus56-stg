import type { Box } from './curtain.ts';

export interface Interval {
  start: number;
  end: number;
}

/** One look at a recorded frame: was the curtain in it, and where? */
export interface Sighting {
  t: number;
  box: Box | null;
}

export type AutoCutPlan =
  | { mode: 'none' }
  /** Remove these stretches of time. `wait` when the app was not in view, but the person was on the way back to it. */
  | { mode: 'cut'; ranges: Interval[]; why?: 'wait' }
  /** The app was in the picture almost throughout, so cutting would leave nothing: cover it instead. */
  | { mode: 'mask'; ranges: Interval[]; box: Box };

/** Two sightings closer than this belong together: the app was only briefly missed (a repaint, a dragged window). */
const JOIN_GAP = 0.6;
/** Window managers fade and slide; keep that motion out of the result too. */
const PAD_BEFORE = 0.12;
const PAD_AFTER = 0.3;
/** The very first frames can predate the curtain being painted, and the last ones can outlive it. */
const EDGE_SNAP = 1;
/** Shorter remains than this are not a recording. */
const MIN_REMAINING = 0.7;
const MASK_ABOVE = 0.85;

export function intervalsFrom(sightings: readonly Sighting[], duration: number): Interval[] {
  const raw: Interval[] = [];
  for (let i = 0; i < sightings.length; i++) {
    const { t, box } = sightings[i];
    if (!box) continue;
    // A sighting holds until the next look, so a frame that stayed on screen is covered to its end.
    const until = i + 1 < sightings.length ? sightings[i + 1].t : duration;
    const last = raw[raw.length - 1];
    if (last && t - last.end <= JOIN_GAP) last.end = Math.max(last.end, until);
    else raw.push({ start: t, end: until });
  }

  const padded: Interval[] = [];
  for (const { start, end } of raw) {
    const from = start <= EDGE_SNAP ? 0 : start - PAD_BEFORE;
    const to = end >= duration - EDGE_SNAP ? duration : end + PAD_AFTER;
    const last = padded[padded.length - 1];
    if (last && from <= last.end) last.end = Math.max(last.end, to);
    else padded.push({ start: Math.max(0, from), end: Math.min(duration, to) });
  }
  return padded.filter((range) => range.end > range.start);
}

function union(boxes: Box[]): Box {
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  const right = Math.max(...boxes.map((b) => b.x + b.w));
  const bottom = Math.max(...boxes.map((b) => b.y + b.h));
  return { x, y, w: right - x, h: bottom - y };
}

export function planAutoCut(sightings: readonly Sighting[], duration: number): AutoCutPlan {
  if (!(duration > 0)) return { mode: 'none' };
  const ranges = intervalsFrom(sightings, duration);
  if (ranges.length === 0) return { mode: 'none' };
  const covered = ranges.reduce((sum, range) => sum + range.end - range.start, 0);
  if (duration - covered >= MIN_REMAINING && covered <= duration * MASK_ABOVE) return { mode: 'cut', ranges };

  // A recording that is only the app (stopped without ever leaving it) also ends up here. Covering it is still the
  // honest answer: nothing is deleted, and the person sees why.
  const boxes = sightings.flatMap((s) => (s.box ? [s.box] : []));
  return { mode: 'mask', ranges, box: union(boxes) };
}
