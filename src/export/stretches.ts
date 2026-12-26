/** Frames of the result, from the first up to but not including the last. */
export interface Stretch {
  from: number;
  to: number;
}

/** Fewer frames than this are not worth the start of a decoder. */
const SHORTEST = 24;
/** More pieces than workers, so that the ones needed first are ready first, and little is wasted when an attempt is given up. */
const PIECES_PER_WORKER = 6;

/**
 * Cuts the result into stretches that can be drawn side by side. They start where the footage can be entered without
 * decoding what comes before, if there are enough such places.
 *
 * @param times where in the source each frame comes from, ascending
 * @param entries moments in the source from which decoding can start, ascending
 */
export function stretches(times: readonly number[], entries: readonly number[], workers: number): Stretch[] {
  const count = times.length;
  if (workers < 2 || count < SHORTEST * 2) return [{ from: 0, to: count }];
  const least = Math.max(SHORTEST, Math.ceil(count / (workers * PIECES_PER_WORKER)));
  const most = Math.max(least, Math.ceil(count / workers));
  const starts = [0];
  let entry = 0;
  for (let i = 1; i <= count - SHORTEST; i++) {
    const before = entry;
    while (entry < entries.length && entries[entry] <= times[i] + 1e-4) entry++;
    // The first look also passes the entries that lie before the first frame.
    const enters = i > 1 && entry > before;
    const length = i - starts[starts.length - 1];
    if (length >= least && (enters || length >= most)) starts.push(i);
  }
  return starts.map((from, i) => ({ from, to: starts[i + 1] ?? count }));
}
