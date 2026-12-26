import { describe, expect, it } from 'vitest';
import { intervalsFrom, planAutoCut, type Sighting } from '~/recorder/autocut.ts';

const box = { x: 0, y: 0.1, w: 1, h: 0.8 };
/** 20 looks per second; `seen` says when the curtain is in the picture. */
const looks = (duration: number, seen: (t: number) => boolean): Sighting[] =>
  Array.from({ length: Math.round(duration * 20) }, (_, i) => ({ t: i / 20, box: seen(i / 20) ? box : null }));

describe('auto-cut', () => {
  it('trims the walk away from the app and the walk back to it', () => {
    const plan = planAutoCut(looks(12, (t) => t < 2 || t >= 10.5), 12);
    expect(plan.mode).toBe('cut');
    if (plan.mode !== 'cut') return;
    expect(plan.ranges).toHaveLength(2);
    expect(plan.ranges[0].start).toBe(0);
    expect(plan.ranges[0].end).toBeCloseTo(2.3, 1);
    expect(plan.ranges[1].start).toBeCloseTo(10.38, 1);
    expect(plan.ranges[1].end).toBe(12);
  });

  it('cuts a visit in the middle and keeps both sides', () => {
    const plan = planAutoCut(looks(20, (t) => t >= 8 && t < 9), 20);
    expect(plan.mode === 'cut' && plan.ranges).toEqual([
      { start: expect.closeTo(7.88, 1), end: expect.closeTo(9.3, 1) },
    ]);
  });

  it('covers frames recorded before the curtain was painted', () => {
    const plan = planAutoCut(looks(8, (t) => t >= 0.4 && t < 1.5), 8);
    expect(plan.mode === 'cut' && plan.ranges[0].start).toBe(0);
  });

  it('bridges a short miss but not a real gap', () => {
    expect(intervalsFrom(looks(10, (t) => (t >= 3 && t < 4) || (t >= 4.4 && t < 5)), 10)).toHaveLength(1);
    expect(intervalsFrom(looks(10, (t) => (t >= 3 && t < 4) || (t >= 6 && t < 7)), 10)).toHaveLength(2);
  });

  it('does nothing when the app was never in the picture', () => {
    expect(planAutoCut(looks(10, () => false), 10)).toEqual({ mode: 'none' });
    expect(planAutoCut([], 10)).toEqual({ mode: 'none' });
    expect(planAutoCut([], 0)).toEqual({ mode: 'none' });
  });

  it('covers the app instead of deleting everything when it was always in the picture', () => {
    const plan = planAutoCut(looks(10, () => true), 10);
    expect(plan.mode).toBe('mask');
    expect(plan.mode === 'mask' && plan.box).toEqual({ x: 0, y: 0.1, w: 1, h: expect.closeTo(0.8, 5) });
  });

  it('counts a sighting until the next look, so throttled sampling cannot leave a hole', () => {
    const sparse: Sighting[] = [
      { t: 0, box },
      { t: 1, box },
      { t: 2, box: null },
      { t: 9, box: null },
    ];
    const plan = planAutoCut(sparse, 10);
    expect(plan.mode === 'cut' && plan.ranges).toEqual([{ start: 0, end: expect.closeTo(2.3, 5) }]);
  });
});
