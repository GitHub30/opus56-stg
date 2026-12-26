import { describe, expect, it } from 'vitest';
import {
  changeRange, cutRanges, edges, idleRanges, kept, moveEdge, nextKept, outputDuration, outputFrames, restoreRange, restoreReason,
  segmentAt, setSpeed, sourceDuration, splitAt, toOutput, toSource, trimTo, wholeSource, type Segments,
} from '~/editor/timeline.ts';

const valid = (segments: Segments, duration: number) => {
  expect(segments[0].start).toBe(0);
  expect(segments[segments.length - 1].end).toBe(duration);
  for (let i = 1; i < segments.length; i++) expect(segments[i].start).toBe(segments[i - 1].end);
  for (const s of segments) expect(s.end).toBeGreaterThan(s.start);
};

describe('timeline', () => {
  const ten = wholeSource(10);

  it('cuts, restores and stays a partition', () => {
    const cut = cutRanges(ten, [{ start: 2, end: 4 }, { start: 8, end: 10 }], 'manual');
    valid(cut, 10);
    expect(outputDuration(cut)).toBeCloseTo(6);
    expect(kept(cut).map((s) => [s.start, s.end])).toEqual([[0, 2], [4, 8]]);
    expect(restoreRange(cut, { start: 0, end: 10 })).toEqual(ten);
  });

  it('restores one reason without touching the others', () => {
    const cut = cutRanges(cutRanges(ten, [{ start: 0, end: 1 }], 'app'), [{ start: 5, end: 6 }], 'manual');
    expect(outputDuration(restoreReason(cut, 'app'))).toBeCloseTo(9);
    expect(outputDuration(restoreReason(cut, 'manual'))).toBeCloseTo(9);
  });

  it('does not relabel a stretch that is already cut', () => {
    const cut = cutRanges(cutRanges(ten, [{ start: 0, end: 3 }], 'app'), [{ start: 2, end: 5 }], 'manual');
    expect(cut.map((s) => [s.start, s.end, s.cut, s.why])).toEqual([
      [0, 3, true, 'app'], [3, 5, true, 'manual'], [5, 10, false, undefined],
    ]);
  });

  it('trims inside earlier cuts', () => {
    const trimmed = trimTo(cutRanges(ten, [{ start: 4, end: 5 }], 'manual'), { start: 3, end: 7 });
    expect(kept(trimmed).map((s) => [s.start, s.end])).toEqual([[3, 4], [5, 7]]);
    valid(trimmed, 10);
  });

  it('clamps ranges and ignores empty ones', () => {
    expect(cutRanges(ten, [{ start: 5, end: 5 }], 'manual')).toEqual(ten);
    expect(cutRanges(ten, [{ start: -5, end: -1 }], 'manual')).toEqual(ten);
    expect(outputDuration(cutRanges(ten, [{ start: 8, end: 99 }], 'manual'))).toBeCloseTo(8);
    expect(changeRange(ten, { start: 7, end: 3 }, (s) => s)).toEqual(ten);
  });

  it('keeps a split until something changes', () => {
    const split = splitAt(ten, 4);
    expect(split).toHaveLength(2);
    expect(splitAt(split, 4)).toEqual(split);
    expect(splitAt(ten, 0)).toEqual(ten);
    expect(segmentAt(split, 4)).toBe(1);
    expect(segmentAt(split, 10)).toBe(1);
  });

  it('keeps splits made by hand through later edits elsewhere', () => {
    let all = [3, 5, 8].reduce((segments, t) => splitAt(segments, t, true), ten);
    all = cutRanges(all, [all[1]], 'manual');
    expect(all.map((s) => [s.start, s.cut])).toEqual([[0, false], [3, true], [5, false], [8, false]]);
    all = restoreRange(all, all[1]);
    expect(all.map((s) => s.start)).toEqual([0, 3, 5, 8]);
    // A cut that only starts at a split does not turn its other edge into one.
    all = restoreRange(cutRanges(all, [{ start: 8, end: 9 }], 'manual'), { start: 0, end: 10 });
    expect(all.map((s) => s.start)).toEqual([0, 3, 5, 8]);
  });

  it('maps between source and output time across cuts and speeds', () => {
    let s = cutRanges(ten, [{ start: 2, end: 4 }], 'manual');
    s = setSpeed(s, { start: 4, end: 8 }, 2);
    valid(s, 10);
    expect(outputDuration(s)).toBeCloseTo(2 + 2 + 2);
    expect(toOutput(s, 3)).toBeCloseTo(2);
    expect(toOutput(s, 6)).toBeCloseTo(3);
    expect(toSource(s, 3)).toBeCloseTo(6);
    for (let t = 0; t < outputDuration(s); t += 0.137) expect(toOutput(s, toSource(s, t))).toBeCloseTo(t, 6);
    expect(nextKept(s, 2.5)).toBeCloseTo(4);
    expect(nextKept(cutRanges(ten, [{ start: 9, end: 10 }], 'manual'), 9.5)).toBeNull();
  });

  it('clamps speed and leaves cut parts alone', () => {
    const s = setSpeed(cutRanges(ten, [{ start: 0, end: 5 }], 'manual'), { start: 0, end: 10 }, 500);
    expect(s.map((x) => x.speed)).toEqual([1, 16]);
  });

  it('lists output frames that add up to the edited duration', () => {
    const s = cutRanges(ten, [{ start: 3, end: 7 }], 'manual');
    const frames = outputFrames(s, 15);
    expect(frames).toHaveLength(90);
    expect(frames.reduce((sum, f) => sum + f.duration, 0)).toBeCloseTo(6, 6);
    expect(frames.every((f) => f.source < 3 || f.source >= 7)).toBe(true);
    expect(outputFrames(wholeSource(0.01), 10)).toHaveLength(1);
    expect(outputFrames(cutRanges(ten, [{ start: 0, end: 10 }], 'manual'), 10)).toHaveLength(0);
  });

  it('finds still stretches and leaves a beat', () => {
    const activity = [...Array(20).fill(5), ...Array(40).fill(0), ...Array(10).fill(5), ...Array(8).fill(0)];
    expect(idleRanges(activity, 10, 1, 1.5, 0.5)).toEqual([{ start: 2.5, end: 6 }]);
    expect(idleRanges([], 10, 1, 1, 0)).toEqual([]);
  });

  it('survives a long random editing session', () => {
    let seed = 42;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    let s: Segments = wholeSource(60);
    for (let i = 0; i < 3000; i++) {
      const a = random() * 62 - 1;
      const range = { start: a, end: a + random() * 9 };
      const op = Math.floor(random() * 5);
      if (op === 0) s = cutRanges(s, [range], 'manual');
      else if (op === 1) s = restoreRange(s, range);
      else if (op === 2) s = setSpeed(s, range, 0.1 + random() * 20);
      else if (op === 3) s = splitAt(s, a);
      else if (random() < 0.05) s = trimTo(s, { start: a, end: a + 30 });
      valid(s, 60);
      expect(sourceDuration(s)).toBe(60);
    }
  });
});

describe('dragging borders', () => {
  const base = cutRanges(wholeSource(10), [{ start: 4, end: 6 }], 'manual');
  const cuts = (segments: ReturnType<typeof wholeSource>) => segments.filter((s) => s.cut).map((s) => [s.start, s.end]);

  it('lists the outer ends and every change between kept and cut', () => {
    expect(edges(base)).toEqual([
      { at: 0, cutSide: 'before' }, { at: 4, cutSide: 'after' }, { at: 6, cutSide: 'before' }, { at: 10, cutSide: 'after' },
    ]);
    const trimmed = cutRanges(wholeSource(10), [{ start: 0, end: 2 }], 'app');
    expect(edges(trimmed)).toEqual([{ at: 2, cutSide: 'before' }, { at: 10, cutSide: 'after' }]);
  });

  it('trims from either end, and gives the footage back when dragged outwards again', () => {
    const start = edges(base)[0];
    expect(cuts(moveEdge(base, start, 1.5))).toEqual([[0, 1.5], [4, 6]]);
    expect(cuts(moveEdge(base, start, 5))).toEqual([[0, 6]]);
    const trimmed = moveEdge(base, start, 3);
    expect(cuts(moveEdge(trimmed, edges(trimmed)[0], 1))).toEqual([[0, 1], [4, 6]]);
  });

  it('grows and shrinks a cut in the middle without touching what lies behind it', () => {
    const [, left, right] = edges(base);
    expect(cuts(moveEdge(base, left, 3))).toEqual([[3, 6]]);
    expect(cuts(moveEdge(base, left, 5))).toEqual([[5, 6]]);
    expect(cuts(moveEdge(base, left, 9))).toEqual([]);
    expect(cuts(moveEdge(base, right, 8))).toEqual([[4, 8]]);
    expect(cuts(moveEdge(base, right, 1))).toEqual([]);
  });
});
