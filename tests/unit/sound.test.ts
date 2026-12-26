import { describe, expect, it } from 'vitest';
import { toStereo } from '~/media/sound.ts';

/** One sample per channel: front left, front right, centre, bass, and pairs at the sides and behind. */
const mix = (...channels: number[]) => toStereo(channels.map((value) => new Float32Array([value]))).map(([value]) => value);
const half = Math.SQRT1_2;

describe('surround sound on two speakers', () => {
  it('puts everything where it belongs, as loud as browsers do', () => {
    const near = (left: number, right: number) => [expect.closeTo(left, 5), expect.closeTo(right, 5)];
    expect(mix(0.1, 0.2, 0.3)).toEqual(near(0.1 + 0.3 * half, 0.2 + 0.3 * half));
    expect(mix(0.1, 0.2, 0.3, 0.4)).toEqual(near(0.1 + 0.3 * half, 0.2 + 0.4 * half));
    expect(mix(0.1, 0.2, 0.3, 0.9, 0.1, 0.2)).toEqual(near(0.1 + 0.4 * half, 0.2 + 0.5 * half));
    expect(mix(0.1, 0.2, 0.3, 0.9, 0.1, 0.2, 0.05, 0.1)).toEqual(near(0.1 + 0.45 * half, 0.2 + 0.6 * half));
  });

  it('never gets louder than there is room for, and never loses its order', () => {
    const loud = Array.from({ length: 101 }, (_, i) => mix(...Array<number>(8).fill(i / 100))[0]);
    expect(Math.max(...loud)).toBeLessThanOrEqual(1);
    expect(loud.at(-1)).toBeGreaterThan(0.99);
    loud.forEach((value, i) => i && expect(value).toBeGreaterThanOrEqual(loud[i - 1]));
    expect(mix(-1, 1, 0, 0, -1, 1)).toEqual([expect.closeTo(-mix(1, 1, 0, 0, 1, 1)[0], 5), mix(1, 1, 0, 0, 1, 1)[1]]);
  });
});
