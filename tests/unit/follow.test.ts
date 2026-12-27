import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { Area, Grey, Spot } from '~/engine/types.ts';
import { Tracker } from '~/media/track.ts';
import { engines } from './helpers.ts';

const { kernel } = await engines();

/**
 * A list of orders (invented people) as it was recorded, at three times the size of the pictures that are searched. The
 * browser's own bars come first, then the page. Its rows are 23.2 pixels apart in those pictures, so none looks exactly
 * like itself once it has moved, and all badges and buttons look alike.
 */
const SCALE = 3;
const [WIDTH, HEIGHT] = [480 * SCALE, 270 * SCALE];
const BARS = 99;
const tall = new Uint8Array(gunzipSync(readFileSync(new URL('../media/page.gray.gz', import.meta.url))));

/** All of these count in pixels of the large picture. */
class Scene {
  private readonly data = new Uint8Array(WIDTH * HEIGHT).fill(250);

  /** Copies a part of the recording to (x, y). */
  paint({ x: left, y: top, width, height }: Area, x: number, y: number): this {
    for (let row = Math.max(0, -y); row < Math.min(height, HEIGHT - y); row++) this.data.set(tall.subarray((top + row) * WIDTH + left, (top + row) * WIDTH + left + width), (y + row) * WIDTH + x);
    return this;
  }
  fill({ x, y, width, height }: Area, value: number): this {
    for (let row = Math.max(0, y); row < Math.min(HEIGHT, y + height); row++) this.data.fill(value, row * WIDTH + x, row * WIDTH + x + width);
    return this;
  }
  page(scroll: number, left = 0): this {
    return this.paint({ x: 0, y: 0, width: WIDTH, height: BARS }, 0, 0).paint({ x: left, y: BARS + scroll, width: WIDTH - left, height: HEIGHT - BARS }, left, BARS);
  }
  shrink(): Grey {
    const [width, height] = [WIDTH / SCALE, HEIGHT / SCALE];
    const data = new Uint8Array(width * height);
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        let sum = 0;
        for (let row = 0; row < SCALE; row++) for (let i = 0; i < SCALE; i++) sum += this.data[(y * SCALE + row) * WIDTH + x * SCALE + i];
        data[y * width + x] = Math.round(sum / SCALE ** 2);
      }
    return { width, height, data };
  }
}

/** Follows each area through all pictures, and gives back every one that was ever off by more than two pixels while it could be seen. */
function astray(frames: readonly Grey[], areas: readonly Area[], moves: readonly (Spot | null)[]): string[] {
  return areas.flatMap((area) => {
    const tracker = new Tracker(kernel, frames[0], area);
    const wrong = frames.flatMap((frame, i) => {
      const at = tracker.next(frame);
      const move = moves[i];
      if (!move) return [];
      const [x, y] = [area.x + move.x / SCALE, area.y + move.y / SCALE];
      if (y < BARS / SCALE || y + area.height > frame.height) return [];
      return Math.max(Math.abs(at.x - x), Math.abs(at.y - y)) > 2 ? [`picture ${i}: ${at.x},${at.y} and not ${x.toFixed(1)},${y.toFixed(1)}`] : [];
    });
    return wrong.length ? [`${area.x},${area.y} ${area.width}×${area.height}, ${wrong.length} times, first in ${wrong[0]}`] : [];
  });
}

const areas = (columns: readonly number[], rows: readonly number[], sizes: readonly (readonly [number, number])[]): Area[] =>
  columns.flatMap((x) => rows.flatMap((y) => sizes.map(([width, height]) => ({ x, y, width, height }))));
/** The end of the page, in pixels of the large picture. */
const END = tall.length / WIDTH - HEIGHT;
/** Starts slowly, gets faster and slows down again, like someone's finger on a wheel. */
const SCROLL = [0, 2, 7, 16, 29, 45, 64, 84, 104, 124, 145, 165, 184, 201, 216, 229, 240, 249, 256, 261, 265, END, END];

describe('following something on a page', () => {
  // Numbers, names, addresses, blank ground, badges, and buttons with blank ground around them.
  const columns = [16, 184, 290, 356, 396];
  const sizes = [[40, 13], [60, 28]] as const;

  it.each([['down', SCROLL], ['up', SCROLL.toReversed()]])('stays with it and does not jump to the next row while the page scrolls %s', (direction, scroll) => {
    const frames = scroll.map((s) => new Scene().page(s).shrink());
    const rows = direction === 'down' ? [128, 151, 180, 205, 236] : [40, 58, 81, 104, 129];
    expect(astray(frames, areas(columns, rows, sizes), scroll.map((s) => ({ x: 0, y: scroll[0] - s })))).toEqual([]);
  });

  it('is on the same row again after the page jumped away and back', () => {
    const scroll = [0, 0, END, END, 0, 0, 130, 130, END, 60, 60, 0];
    const frames = scroll.map((s) => new Scene().page(s).shrink());
    expect(astray(frames, areas(columns, [40, 81, 128, 180, 205], sizes), scroll.map((s) => ({ x: 0, y: -s })))).toEqual([]);
  });

  it('stays in a menu beside a page that scrolls', () => {
    const menu = { x: 130, y: BARS + 180, width: 400, height: HEIGHT - BARS };
    const frames = SCROLL.map((s) => new Scene().page(s).paint(menu, 0, BARS).fill({ x: 400, y: BARS, width: 3, height: HEIGHT }, 200).shrink());
    expect(astray(frames, areas([4, 40], [44, 78, 112, 160, 204, 230], sizes), SCROLL.map(() => ({ x: 0, y: 0 })))).toEqual([]);
    expect(astray(frames, areas([184, 356, 396], [128, 180, 236], sizes), SCROLL.map((s) => ({ x: 0, y: -s })))).toEqual([]);
  });

  it('stays with a message in front of the page, and passes below it', () => {
    const message = { x: 560, y: 380, width: 300, height: 90 };
    const button = { x: 1206, y: 316, width: 160, height: 38 };
    const frames = SCROLL.map((s) => new Scene().page(s).fill(message, 83).paint(button, 630, 406).shrink());
    expect(astray(frames, areas([190, 210, 230], [130, 136], [[40, 13], [60, 20]]), SCROLL.map(() => ({ x: 0, y: 0 })))).toEqual([]);
    // Addresses that go behind it and come out again.
    expect(astray(frames, areas([184], [159, 182, 205], [[50, 13]]), SCROLL.map((s) => ({ x: 0, y: -s })))).toEqual([]);
  });

  it('goes with a window that is dragged, and stays on the page behind it', () => {
    const drag = SCROLL.map((s, i) => ({ x: s + i * 5, y: Math.round(s / 3) }));
    const content = { x: 140, y: 440, width: 560, height: 380 };
    const frames = drag.map(({ x, y }) => new Scene().page(0).fill({ x: 296 + x, y: 296 + y, width: 568, height: 420 }, 70).paint(content, 300 + x, 332 + y).shrink());
    expect(astray(frames, areas([104, 150, 236], [124, 146, 170, 196], sizes), drag)).toEqual([]);
    expect(astray(frames, areas([16, 36], [128, 180, 236], sizes), drag.map(() => ({ x: 0, y: 0 })))).toEqual([]);
  });

  it('knows it again after another page', () => {
    const other = new Scene().paint({ x: 0, y: 0, width: WIDTH, height: BARS }, 0, 0).paint({ x: 40, y: 120, width: 700, height: 170 }, 500, 300).shrink();
    const scroll = [0, 0, null, null, null, 0, 0, 40, 90, 140, null, null, 60, 60];
    const frames = scroll.map((s) => (s === null ? other : new Scene().page(s).shrink()));
    expect(astray(frames, areas([48, 184, 396], [128, 151, 180, 205], [[60, 28], [60, 14]]), scroll.map((s) => (s === null ? null : { x: 0, y: -s })))).toEqual([]);
  });
});
