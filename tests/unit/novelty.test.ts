import { describe, expect, it } from 'vitest';
import { idleRanges } from '../../src/editor/timeline.ts';
import { createReference } from '../../src/engine/reference/index.ts';
import type { Grey } from '../../src/engine/types.ts';
import { Novelty } from '../../src/media/novelty.ts';

const RATE = 10;
const [WIDTH, HEIGHT] = [160, 90];
const engine = createReference();

/** A film as the survey sees it: 160 pixels wide, ten looks a second. `draw` paints one look onto a white page. */
function watch(seconds: number, draw: (time: number, put: (x: number, y: number, w: number, h: number, dark: number) => void) => void): number[] {
  const novelty = new Novelty((a, b) => engine.change(a, b), RATE);
  return Array.from({ length: Math.round(seconds * RATE) }, (_, i) => {
    const pixels = new Uint8ClampedArray(WIDTH * HEIGHT * 4).fill(255);
    draw(i / RATE, (x, y, w, h, dark) => {
      for (let row = y; row < y + h; row++) for (let c = x; c < x + w; c++) pixels.fill(255 - dark, (row * WIDTH + c) * 4, (row * WIDTH + c) * 4 + 3);
    });
    const grey: Grey = engine.grey(pixels, WIDTH, HEIGHT);
    return novelty.next(grey);
  });
}
const idle = (values: number[]) => idleRanges(values, RATE, 0.7, 1.35, 0.35).map((r) => [r.start, r.end].map((v) => Math.round(v * 10) / 10));
const blinks = (time: number) => Math.floor(time / 0.53) % 2 === 0;

describe('how much happens', () => {
  it('sees nothing in a picture that stands still', () => {
    expect(watch(3, (_, put) => put(20, 20, 30, 30, 200))).toEqual(Array(30).fill(0));
  });
  it('reports another page once, and at once', () => {
    const values = watch(4, (time, put) => put(20, 20, 60, 40, time < 2 ? 0 : 200));
    expect(values.findIndex((v) => v > 0)).toBe(20);
    expect(values.filter((v) => v > 0)).toHaveLength(1);
    expect(idle(values)).toEqual([[0.4, 1.9], [2.5, 4]]);
  });
  it.each([['a thin caret', 1, 60], ['the block of a terminal', 2, 230]])('is not misled by %s that blinks', (_, width, dark) => {
    const values = watch(10, (time, put) => blinks(time) && put(40, 40, width, 2, dark));
    expect(Math.max(...values.slice(12))).toBeLessThan(0.2);
    expect(idle(values).at(-1)![1]).toBe(10);
    expect(idle(values).at(-1)![0]).toBeLessThan(1.6);
  });
  it('sees typing, even though a letter changes no more than the caret', () => {
    // Five faint letters a second from second three to eight, each about as strong as the caret that blinks behind them.
    const letters = (time: number) => Math.max(0, Math.min(25, Math.floor((time - 3) * 5)));
    const values = watch(12, (time, put) => {
      for (let i = 0; i < letters(time); i++) put(20 + i, 40, 1, 1, 60);
      if (blinks(time)) put(20 + letters(time), 40, 1, 1, 60);
    });
    const typing = values.slice(32, 80);
    expect(typing.filter((v) => v > 0.7).length).toBeGreaterThan(20);
    // What is skipped is the waiting before and after, with a moment to breathe.
    const [before, after] = idle(values);
    expect(idle(values)).toHaveLength(2);
    expect(before[1]).toBeGreaterThan(2.9);
    expect(before[1]).toBeLessThan(3.6);
    expect(after[0]).toBeGreaterThan(8);
    expect(after[0]).toBeLessThan(9.2);
  });
  it('does not confuse the page before with the page after', () => {
    // A caret starts to blink on a new page. Compared with the old page, that would look like a lot.
    const values = watch(5, (time, put) => {
      if (time >= 2) put(10, 10, 120, 60, 150);
      if (time >= 2.3 && blinks(time)) put(40, 80, 1, 2, 60);
    });
    expect(values[20]).toBeGreaterThan(50);
    expect(Math.max(...values.slice(21))).toBeLessThan(5);
  });
  it('works when a long recording is only looked at twice a second', () => {
    const novelty = new Novelty((a, b) => engine.change(a, b), 2);
    const page = (dark: number) => engine.grey(new Uint8ClampedArray(WIDTH * HEIGHT * 4).fill(255 - dark), WIDTH, HEIGHT);
    expect([0, 0, 90, 90, 0].map((dark) => novelty.next(page(dark)))).toEqual([0, 0, 90, 0, 90]);
  });
});
