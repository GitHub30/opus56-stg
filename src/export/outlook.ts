/** Tells early on what a file is going to weigh, so that no time is lost on one that will not fit. */

import { outputDuration, type Segments } from '../editor/timeline.ts';

/** Share of a clip's bytes, without its first frame, that has been written once a share of its length is done. */
export type Rhythm = (done: number) => number;

/** Exports react a little more to large changes than the recording did. */
const EMPHASIS = 1.25;
/** Fast-forwarded frames that are left out were partly about the same change. */
const MERGED = 0.5;
/** And every frame costs something, whatever happens in it. */
const EVEN_SHARE = 0.1;

/** The first index in ascending `values` that is not below `value`. */
function firstFrom(values: readonly number[], value: number): number {
  let [low, high] = [0, values.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (values[middle] < value) low = middle + 1;
    else high = middle;
  }
  return low;
}

/**
 * What can be said before any file has been made: where the recording itself needed many bytes, the next file will too.
 * `efforts` are the bytes it spent on each change of the picture, in the order of time.
 */
export function guessRhythm(efforts: readonly { time: number; bytes: number }[], segments: Segments): Rhythm | null {
  const length = outputDuration(segments);
  const ends: number[] = [];
  const sums: number[] = [];
  let sum = 0;
  let at = 0;
  let out = 0;
  for (const { cut, start, end, speed } of segments) {
    while (at < efforts.length && efforts[at].time < start) at++;
    if (cut) continue;
    for (; at < efforts.length && efforts[at].time < end; at++) {
      // The first picture is new as a whole, whatever changed in it.
      if (ends.length) sum += efforts[at].bytes ** EMPHASIS / speed ** MERGED;
      ends.push((out + (efforts[at].time - start) / speed) / length);
      sums.push(sum);
    }
    out += (end - start) / speed;
  }
  if (!(sum > 0)) return null;
  return (done) => {
    if (done >= 1) return 1;
    const next = firstFrom(ends, done);
    return EVEN_SHARE * done + (1 - EVEN_SHARE) * (next ? sums[next - 1] / sum : 0);
  };
}

/** A file is only given up if it would be too big even with a rest that is this quiet, compared with the part before. */
const QUIETER = 0.15;
/** How much larger the share that is done may be than a rhythm says, if that was measured or only guessed. */
const MEASURED_ERROR = 0.02;
const GUESSED_ERROR = 0.12;
/** One large change alone proves nothing. */
const PATIENCE = 5;
/** What a file is taken for at least that did not fit. */
export const SURPLUS = 1.03;

export interface OutlookOptions {
  /** Bytes the file may have. */
  limit: number;
  /** Recordings have busy and quiet parts. Where those are is known once one file of the clip has been finished… */
  rhythm?: Rhythm | null;
  /** …and can be guessed before. */
  guess?: Rhythm | null;
  /** Bytes that the whole clip can take up at most at a steady pace, for encoders that watch it. */
  pace?: number;
  /** How far beyond the limit a forecast has to be, as a share of it. Encoders that watch their pace are harder to predict. */
  leeway?: number;
}

export class Outlook {
  /** True once there is no point in going on. */
  lost = false;
  /** Bytes of the first frame. That one is a whole picture, so it says nothing about the others. */
  private first = 0;
  private bytes = 0;
  private done = 0;
  private over = 0;
  private readonly course: { done: number; bytes: number }[] = [];

  constructor(private readonly options: OutlookOptions) {}

  /** To be told after each frame how large the file is and which share of the clip is in it. */
  add(bytes: number, done: number): void {
    this.first ||= bytes;
    this.bytes = bytes;
    this.done = done;
    this.course.push({ done, bytes });
    const { limit, rhythm, guess, leeway = 0 } = this.options;
    const quiet = done / (done + QUIETER * (1 - done));
    const share = rhythm ? rhythm(done) + MEASURED_ERROR : guess ? guess(done) + GUESSED_ERROR : quiet;
    this.over = done > 0.05 && this.whole(share) > limit * (1 + leeway) ? this.over + 1 : 0;
    if (bytes > limit || this.over > PATIENCE) this.lost = true;
  }

  /** The size of the file if `share` of it has been written. */
  private whole(share: number): number {
    const steady = this.bytes + (this.options.pace ?? Infinity) * (1 - this.done);
    return Math.max(this.bytes, Math.min(steady, this.first + (this.bytes - this.first) / Math.min(1, Math.max(share, 0.02))));
  }

  /** What the whole file is going to weigh, judged by the part that is done. */
  total(rhythm: Rhythm | null = this.options.rhythm ?? this.options.guess ?? null): number {
    const start = this.course[0]?.done ?? 0;
    const total = this.whole(rhythm ? rhythm(this.done) : (this.done - start) / (1 - start));
    // Whatever is said about the rest, this much is sure.
    return this.bytes > this.options.limit ? Math.max(total, this.options.limit * SURPLUS) : total;
  }

  /** Only makes sense for a finished file. */
  learn(): Rhythm {
    const { course, first, bytes } = this;
    const rest = bytes - first;
    const ends = course.map((c) => c.done);
    return (done) => {
      if (rest <= 0 || done >= 1) return 1;
      const next = Math.min(firstFrom(ends, done), course.length - 1);
      const after = course[next];
      const before = course[next - 1] ?? { done: 0, bytes: first };
      const between = after.done > before.done ? (done - before.done) / (after.done - before.done) : 1;
      return (before.bytes + (after.bytes - before.bytes) * Math.min(1, between) - first) / rest;
    };
  }
}
