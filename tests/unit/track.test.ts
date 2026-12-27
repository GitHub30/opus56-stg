import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { Grey } from '~/engine/types.ts';
import { crop, Tracker } from '~/media/track.ts';
import { engines, randomizer } from './helpers.ts';

const WIDTH = 320;
/** A tall page of text-like lines, all of the same height but with different words. */
function page(height: number, seed = 5): Grey {
  const random = randomizer(seed);
  const data = new Uint8Array(WIDTH * height).fill(250);
  for (let line = 0; line * 12 + 9 < height; line++)
    for (let x = 12; x < 60 + random() * 230;) {
      const word = 6 + Math.floor(random() * 26);
      for (let yy = 0; yy < 7; yy++)
        for (let xx = 0; xx < word; xx++) if ((xx * 5 + yy * 3 + line + word) % 4 < 2) data[(line * 12 + 2 + yy) * WIDTH + Math.min(WIDTH - 1, x + xx)] = 60;
      x += word + 5;
    }
  return { width: WIDTH, height, data };
}
const view = (whole: Grey, scroll: number, noise = 0): Grey => {
  const image = crop(whole, 0, scroll, WIDTH, 200);
  const random = randomizer(scroll + 1);
  if (noise) for (let i = 0; i < image.data.length; i++) image.data[i] = Math.max(0, Math.min(255, image.data[i] + (random() - 0.5) * noise));
  return image;
};

const { kernel, reference } = await engines();

describe.each([['kernel', kernel], ['reference', reference]])('following an area with the %s', (_, engine) => {
  const whole = page(1600);

  it('finds a patch anywhere, down to the pixel', () => {
    const image = view(whole, 100);
    for (const [x, y] of [[20, 26], [101, 77], [31, 150]]) {
      const match = engine.find(view(whole, 100, 20), crop(image, x, y, 80, 20), { x: 0, y: 0 });
      expect([match.x, match.y]).toEqual([x, y]);
    }
  });

  it('follows a line of text while the page scrolls in uneven jumps', () => {
    const box = { x: 14, y: 120, width: 120, height: 14 };
    const tracker = new Tracker(engine, view(whole, 300), box);
    let scroll = 300;
    for (const jump of [0, 3, 17, 31, 40, -12, -55, 8, 0]) {
      scroll += jump;
      const at = tracker.next(view(whole, scroll, 16));
      expect(at.seen).toBe(true);
      expect(Math.abs(at.y - (120 + 300 - scroll))).toBeLessThanOrEqual(1);
      expect(Math.abs(at.x - 14)).toBeLessThanOrEqual(1);
    }
  });

  it('waits at the edge once the area has scrolled away, and picks it up when it returns', () => {
    const tracker = new Tracker(engine, view(whole, 300), { x: 14, y: 60, width: 160, height: 26 });
    for (const scroll of [320, 340]) expect(tracker.next(view(whole, scroll)).seen).toBe(true);
    // Only a sliver is left at the top. It still has to be covered.
    expect(tracker.next(view(whole, 382))).toMatchObject({ seen: false, y: 0 });
    for (const scroll of [440, 700, 1000]) expect(tracker.next(view(whole, scroll))).toMatchObject({ seen: false, y: 0 });
    const back = tracker.next(view(whole, 250));
    expect(back.seen).toBe(true);
    expect(Math.abs(back.y - 110)).toBeLessThanOrEqual(1);
  });

  it('does not take the blank edge of the picture for a line of small print', () => {
    // How a large screen looks once it is scaled down for the search: thin lines with much white around them. Pushed out
    // over the lower edge until only its upper margin is left, such a line fits anywhere along that edge.
    const random = randomizer(3);
    const [rows, scale] = [600, 8];
    const fine = new Uint8Array(WIDTH * rows * scale).fill(255);
    for (let line = 0; line < 20; line++)
      for (let x = 10; x < 110 + random() * 60; x++) {
        const [top, bottom] = [Math.floor(random() * 2.5), 3 + Math.floor(random() * 3)];
        if (random() < 0.4) for (let y = top * scale; y < bottom * scale; y++) fine[((line * 24 + 10) * scale + y) * WIDTH + x] = 40;
      }
    const at = (scroll: number): Grey => {
      const data = new Uint8Array(WIDTH * 200);
      for (let y = 0; y < 200; y++)
        for (let x = 0; x < WIDTH; x++) {
          let sum = 0;
          for (let i = 0; i < scale; i++) sum += fine[(Math.round(scroll * scale) + y * scale + i) * WIDTH + x];
          data[y * WIDTH + x] = Math.round(sum / scale);
        }
      return { width: WIDTH, height: 200, data };
    };
    for (const line of [3, 5, 7]) {
      const box = { x: 4, y: line * 24 - 3, width: 118, height: 26 };
      const tracker = new Tracker(engine, at(0), box);
      for (let scroll = 0.5; scroll < 50; scroll += 2.5) {
        const now = tracker.next(at(scroll));
        expect(Math.abs(now.y - (box.y - scroll))).toBeLessThanOrEqual(1);
        expect(now.x).toBe(box.x);
      }
    }
  });

  it('stays on its row of a table whose rows look alike', () => {
    // 24 consecutive frames of a real recording (invented people), 320 × 246, of a list that scrolls up more and more.
    const film = new Uint8Array(gunzipSync(readFileSync(new URL('../media/table.gray.gz', import.meta.url))));
    const size = 320 * 246;
    const at = (i: number): Grey => ({ width: 320, height: 246, data: film.subarray(i * size, (i + 1) * size) });
    for (const row of [2, 3, 4, 5, 6]) {
      const box = { x: 152, y: 75 + Math.round(row * 23.2), width: 110, height: 23 };
      const tracker = new Tracker(engine, at(0), box);
      let last = box.y;
      for (let i = 1; i < film.length / size; i++) {
        const now = tracker.next(at(i));
        expect(now.seen).toBe(true);
        // Never back, and never a whole row at once.
        expect(now.y - last).toBeLessThanOrEqual(1);
        expect(last - now.y).toBeLessThan(12);
        expect(now.x).toBe(box.x);
        last = now.y;
      }
      expect(box.y - last).toBeGreaterThan(23);
    }
  });

  it('does not mistake other text for the one it lost', () => {
    const tracker = new Tracker(engine, view(whole, 300), { x: 14, y: 60, width: 160, height: 26 });
    for (let scroll = 600; scroll < 1400; scroll += 37) expect(tracker.next(view(whole, scroll)).seen).toBe(false);
  });
});
