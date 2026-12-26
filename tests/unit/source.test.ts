import { describe, expect, it } from 'vitest';
import { liveliest } from '~/media/source.ts';

/** When each frame begins, for frames that last so many seconds each. */
const starts = (...lengths: number[]) => lengths.reduce((all, length) => [...all, all.at(-1)! + length], [0]);
const times = (count: number, length: number) => Array<number>(count).fill(length);

describe('frames per second where something moves', () => {
  it('is the rate of a steady clip, however its times are rounded', () => {
    for (const rate of [12, 15, 24, 25, 30, 50, 60]) {
      expect(liveliest(starts(...times(200, 1 / rate)))).toBeCloseTo(rate, 6);
      const rounded = starts(...times(200, 1 / rate)).map((t) => Math.round(t * 1000) / 1000);
      expect(Math.round(liveliest(rounded)), `${rate} fps`).toBe(rate);
    }
  });

  it('does not count the time in which nothing happens', () => {
    // Two seconds of movement and eighteen of stillness, the way a GIF stores them.
    expect(liveliest(starts(...times(40, 0.05), 18, 0.05))).toBeCloseTo(20, 6);
    // A phone that records sixty frames per second, but only when something changes.
    expect(liveliest(starts(...times(30, 0.8), ...times(20, 1 / 60), ...times(30, 0.25), ...times(20, 1 / 60)))).toBeCloseTo(60, 6);
  });

  it('is not fooled by a few frames that follow each other by accident', () => {
    expect(liveliest(starts(...times(100, 0.1), 0.004, ...times(100, 0.1), 0.003, 0.0001))).toBeCloseTo(10, 6);
  });

  it('is never so low that a cut would be off by much', () => {
    expect(liveliest([0])).toBe(10);
    expect(liveliest([0, 1, 2])).toBe(10);
  });
});
