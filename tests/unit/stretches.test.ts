import { describe, expect, it } from 'vitest';
import { stretches } from '~/export/stretches.ts';

const steady = (count: number, fps: number) => Array.from({ length: count }, (_, i) => i / fps);

describe('stretches', () => {
  it('covers every frame exactly once, whatever the footage looks like', () => {
    for (const count of [1, 2, 47, 48, 49, 100, 420, 1801, 6000])
      for (const workers of [1, 2, 3, 4, 8])
        for (const entries of [[], [0], [0, 1, 2, 3, 4, 5, 6], [0, 100], [3], steady(count, 30), steady(50, 0.5)]) {
          const plan = stretches(steady(count, 30), entries, workers);
          expect(plan[0].from).toBe(0);
          expect(plan.at(-1)!.to).toBe(count);
          plan.forEach((s, i) => {
            expect(s.to).toBeGreaterThan(s.from);
            if (i > 0) expect(s.from).toBe(plan[i - 1].to);
          });
          if (plan.length > 1) for (const s of plan) expect(s.to - s.from).toBeGreaterThanOrEqual(24);
        }
  });

  it('starts where decoding can start', () => {
    const times = steady(420, 30);
    // A key frame about every second, slightly off the grid, as recorders write them.
    const entries = Array.from({ length: 14 }, (_, i) => i * 1.003);
    const plan = stretches(times, entries, 3);
    expect(plan.length).toBeGreaterThan(6);
    for (const { from } of plan) {
      const entry = entries.filter((e) => e <= times[from] + 1e-4).at(-1)!;
      // The frame before does not yet reach the entry, so nothing is decoded for nothing.
      if (from > 0) expect(times[from - 1]).toBeLessThan(entry);
    }
  });

  it('shares out footage that can only be entered at the start', () => {
    const plan = stretches(steady(900, 30), [0], 4);
    expect(plan.map((s) => s.to - s.from)).toEqual([225, 225, 225, 225]);
  });

  it('does not bother for a short clip', () => {
    expect(stretches(steady(40, 30), [0, 0.5, 1], 4)).toEqual([{ from: 0, to: 40 }]);
  });
});
