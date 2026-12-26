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

  it('does not mistake other text for the one it lost', () => {
    const tracker = new Tracker(engine, view(whole, 300), { x: 14, y: 60, width: 160, height: 26 });
    for (let scroll = 600; scroll < 1400; scroll += 37) expect(tracker.next(view(whole, scroll)).seen).toBe(false);
  });
});
