import type { Interval } from '../recorder/autocut.ts';

/**
 * The timeline is a partition of the source: consecutive segments without gaps, each either kept or cut.
 * Nothing is ever deleted, so every cut can be restored, and everything on the timeline (playhead, overlays,
 * thumbnails) lives in source time. Only export and playback translate to output time.
 */

/** Why a stretch is cut. Shown on the timeline, and used to undo a whole kind of cut at once. */
export type CutReason = 'manual' | 'app' | 'idle' | 'ai';

export interface Segment {
  readonly start: number;
  readonly end: number;
  readonly cut: boolean;
  readonly why?: CutReason;
  readonly speed: number;
  /** The person split here, so this segment is not joined with the one before it, however alike they are. */
  readonly split?: true;
}

export type Segments = readonly Segment[];

export const MIN_SPEED = 0.25;
export const MAX_SPEED = 16;
/** Boundaries closer than this are the same boundary. Well below one frame at 60 fps. */
const EPSILON = 0.002;

export const wholeSource = (duration: number): Segments => [{ start: 0, end: duration, cut: false, speed: 1 }];

export const sourceDuration = (segments: Segments) => segments[segments.length - 1]?.end ?? 0;

const same = (a: Segment, b: Segment) => a.cut === b.cut && a.speed === b.speed && a.why === b.why;

/** Splits the segment that contains `t`. A split made `byHand` stays, other boundaries go once both sides are alike. */
export function splitAt(segments: Segments, t: number, byHand = false): Segments {
  const index = segments.findIndex((s) => t > s.start + EPSILON && t < s.end - EPSILON);
  if (index < 0) return segments;
  const segment = segments[index];
  const { split: _, ...rest } = segment;
  return [
    ...segments.slice(0, index),
    { ...segment, end: t },
    { ...rest, start: t, ...(byHand && { split: true }) },
    ...segments.slice(index + 1),
  ];
}

/** Applies a change to exactly [start, end), splitting at its edges where needed. */
export function changeRange(
  segments: Segments,
  { start, end }: Interval,
  change: (segment: Segment) => Segment,
): Segments {
  const total = sourceDuration(segments);
  const from = Math.max(0, Math.min(start, total));
  const to = Math.max(0, Math.min(end, total));
  if (to - from <= EPSILON) return segments;
  const split = splitAt(splitAt(segments, from), to);
  return split.map((s) => (s.start >= from - EPSILON && s.end <= to + EPSILON ? change(s) : s));
}

/** Joins neighbours that no longer differ. */
export function merge(segments: Segments): Segments {
  const out: Segment[] = [];
  for (const segment of segments) {
    const last = out[out.length - 1];
    if (last && !segment.split && same(last, segment)) out[out.length - 1] = { ...last, end: segment.end };
    else out.push(segment);
  }
  return out;
}

const cutSegment = (why: CutReason) => (s: Segment) => (s.cut ? s : { ...s, cut: true, why });
const keepSegment = ({ why: _, ...s }: Segment): Segment => ({ ...s, cut: false });

export function cutRanges(segments: Segments, ranges: readonly Interval[], why: CutReason): Segments {
  return merge(ranges.reduce((all, range) => changeRange(all, range, cutSegment(why)), segments));
}

export const restoreRange = (segments: Segments, range: Interval): Segments =>
  merge(changeRange(segments, range, keepSegment));

export const restoreReason = (segments: Segments, why: CutReason): Segments =>
  merge(segments.map((s) => (s.cut && s.why === why ? keepSegment(s) : s)));

/** Keeps only `range` out of what is currently kept. */
export function trimTo(segments: Segments, range: Interval, why: CutReason = 'manual'): Segments {
  const total = sourceDuration(segments);
  return cutRanges(segments, [{ start: 0, end: range.start }, { start: range.end, end: total }], why);
}

export function setSpeed(segments: Segments, range: Interval, speed: number): Segments {
  const value = Math.min(MAX_SPEED, Math.max(MIN_SPEED, speed));
  return merge(changeRange(segments, range, (s) => (s.cut ? s : { ...s, speed: value })));
}

export const kept = (segments: Segments): Segment[] => segments.filter((s) => !s.cut);

export const segmentAt = (segments: Segments, t: number): number => {
  const index = segments.findIndex((s) => t >= s.start && t < s.end);
  return index >= 0 ? index : segments.length - 1;
};

export const outputDuration = (segments: Segments): number =>
  segments.reduce((sum, s) => sum + (s.cut ? 0 : (s.end - s.start) / s.speed), 0);

/** The piece at `t`. Where something is cut, that is the piece after it, or the last one there is. */
export const keptAt = (segments: Segments, t: number): Segment => segments.find((s) => !s.cut && s.end > t) ?? kept(segments).at(-1)!;

/** Output time at source time `t`. Inside a cut, that is the moment the cut is jumped over. */
export function toOutput(segments: Segments, t: number): number {
  let out = 0;
  for (const s of segments) {
    if (t <= s.start) break;
    if (!s.cut) out += (Math.min(t, s.end) - s.start) / s.speed;
  }
  return out;
}

/** Source time shown at output time `t`. */
export function toSource(segments: Segments, t: number): number {
  let left = Math.max(0, t);
  let last = 0;
  for (const s of segments) {
    if (s.cut) continue;
    const at = s.start + left * s.speed;
    // Sums of times are never exact. Whatever is as good as the end belongs to the next part already.
    if (at < s.end - EPSILON) return at;
    left = Math.max(0, left - (s.end - s.start) / s.speed);
    last = s.end;
  }
  return last;
}

/** The first kept moment at or after `t`, or null when only cuts follow. */
export function nextKept(segments: Segments, t: number): number | null {
  for (const s of segments) {
    if (s.cut || s.end <= t + EPSILON) continue;
    return Math.max(s.start, t);
  }
  return null;
}

export interface OutputFrame {
  /** The moment of the source that it shows, in seconds. */
  time: number;
  /** Where to look for its picture. Not quite the same, since sources do not keep time exactly. */
  source: number;
  /** When it appears and for how long, in output seconds. */
  at: number;
  duration: number;
}

/**
 * The frames an export at `fps` shows, out of a source with `rate` frames per second. The last one is shortened so the
 * total is exactly the edited duration.
 */
export function outputFrames(segments: Segments, fps: number, rate: number): OutputFrame[] {
  const total = outputDuration(segments);
  const count = Math.max(total > 0 ? 1 : 0, Math.round(total * fps));
  const parts = kept(segments);
  const frames: OutputFrame[] = [];
  let part = 0;
  let before = 0;
  for (let i = 0; i < count; i++) {
    const at = i / fps;
    const place = () => parts[part].start + Math.max(0, at - before) * parts[part].speed;
    while (part < parts.length - 1 && place() >= parts[part].end - EPSILON) {
      before += (parts[part].end - parts[part].start) / parts[part].speed;
      part++;
    }
    const { end, speed } = parts[part];
    const time = place();
    // Half a frame later, it is the nearest picture, and not always the one before. But never one that comes after the
    // end of a part: it may have been cut out for a reason.
    const source = Math.min(time + Math.min(1 / rate, speed / fps) / 2, end - EPSILON);
    frames.push({ time, source, at, duration: Math.max((i === count - 1 ? total : (i + 1) / fps) - at, 1 / 1000) });
  }
  return frames;
}

/**
 * Stretches where nothing moves, from an activity curve sampled at `rate` Hz: each value says how much is new since the
 * one before. `keep` seconds of stillness remain at the front of each stretch, so the result still breathes.
 */
export function idleRanges(activity: ArrayLike<number>, rate: number, threshold: number, minimum: number, keep: number): Interval[] {
  const ranges: Interval[] = [];
  let since = -1;
  for (let i = 0; i <= activity.length; i++) {
    const still = i < activity.length && activity[i] <= threshold;
    if (still && since < 0) since = i;
    if (!still && since >= 0) {
      const start = since / rate;
      // What is new now began some time after the last look, and has to stay.
      const end = (i < activity.length ? i - 1 : i) / rate;
      if (end - start >= minimum) ranges.push({ start: start + keep, end });
      since = -1;
    }
  }
  return ranges.filter((r) => r.end - r.start > EPSILON);
}

/** A border between a kept and a cut part, or an outer end that can be dragged inwards. */
export interface Edge {
  at: number;
  /** Which side of the border is cut, or will be once an outer end is dragged. */
  cutSide: 'before' | 'after';
}

export function edges(segments: Segments): Edge[] {
  const found: Edge[] = [];
  const total = sourceDuration(segments);
  if (segments[0] && !segments[0].cut) found.push({ at: 0, cutSide: 'before' });
  segments.forEach((s, i) => {
    const before = segments[i - 1];
    if (before && before.cut !== s.cut) found.push({ at: s.start, cutSide: before.cut ? 'before' : 'after' });
  });
  if (segments.at(-1) && !segments.at(-1)!.cut) found.push({ at: total, cutSide: 'after' });
  return found;
}

/** Moves a border. Growing a cut may swallow what follows, shrinking one stops where it ends. */
export function moveEdge(segments: Segments, { at, cutSide }: Edge, to: number): Segments {
  const growing = cutSide === 'before' ? to > at : to < at;
  const range = { start: Math.min(at, to), end: Math.max(at, to) };
  if (growing) return cutRanges(segments, [range], 'manual');
  const cut = segments.find((s) => s.cut && (cutSide === 'before' ? Math.abs(s.end - at) <= EPSILON : Math.abs(s.start - at) <= EPSILON));
  if (!cut) return segments;
  return restoreRange(segments, { start: Math.max(cut.start, range.start), end: Math.min(cut.end, range.end) });
}
