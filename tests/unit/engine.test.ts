import { describe, expect, it } from 'vitest';
import { type Delta, type Engine, type GifSettings, type Grey, type Screen, TILE, type Tiles } from '~/engine/types.ts';
import { engines, randomizer, rgb, screenFrame } from './helpers.ts';

/**
 * The kernel and its TypeScript twin have to give the same bytes, for whatever they are fed. These tests feed both a lot
 * of odd input: sizes around the 16 bytes that SIMD handles at once, noise, ties, empty masks, extreme settings.
 */
const { kernel, reference } = await engines();
const both = <T>(run: (engine: Engine) => T): T => {
  const expected = run(reference);
  expect(run(kernel)).toEqual(expected);
  return expected;
};

type Random = () => number;
const pick = <T>(random: Random, items: readonly T[]): T => items[Math.floor(random() * items.length)];
const whole = (random: Random, from: number, to: number) => from + Math.floor(random() * (to - from + 1));

/** Pictures of very different kinds, from a flat colour to pure noise. */
function picture(random: Random, count: number, width: number): Uint32Array<ArrayBuffer> {
  const any = () => rgb(random() * 256, random() * 256, random() * 256);
  const kinds: (() => (i: number) => number)[] = [
    () => { const c = any(); return () => c; },
    () => { const colors = Array.from({ length: pick(random, [2, 3, 17, 254, 255, 256, 257, 300]) }, any); return () => pick(random, colors); },
    () => { const colors = Array.from({ length: 40 }, any); let c = colors[0]; return () => (random() < 0.1 ? (c = pick(random, colors)) : c); },
    () => { const [a, b, c] = [random(), random(), random()]; return (i) => rgb(255 * a * ((i % width) / width), 255 * b, 255 * c * (i / count)); },
    () => () => any(),
    () => { const base = any(); return () => rgb((base & 255) + random() * 9, ((base >> 8) & 255) + random() * 9, ((base >> 16) & 255) + random() * 9); },
    // Greys only: every channel ties.
    () => () => { const v = random() * 256; return rgb(v, v, v); },
  ];
  const color = pick(random, kinds)();
  return Uint32Array.from({ length: count }, (_, i) => color(i));
}

const settings = (random: Random): GifSettings => ({
  colors: pick(random, [2, 3, 8, 48, 128, 200, 255, 256]),
  dither: pick(random, [0, 0.25, 0.4321, 0.8, 1]),
  lossy: pick(random, [0, 0, 0.5, 6, 14.5, 26, 48]),
});

function part(random: Random): Delta {
  const width = whole(random, 1, 70);
  const height = whole(random, 1, 40);
  const colors = picture(random, width * height, width);
  const density = pick(random, [0, 0.02, 0.5, 0.98]);
  let changed = 0;
  const mask = random() < 0.35 ? null : Uint8Array.from(colors, () => (random() < density ? 1 : 0));
  if (mask) changed = mask.reduce((sum, v) => sum + v, 0);
  return { x: whole(random, 0, 500), y: whole(random, 0, 500), width, height, colors, mask, changed: mask ? changed : colors.length };
}

describe('the kernel does exactly what its twin does', () => {
  it('finds, packs and repeats changes', () => {
    const random = randomizer(11);
    for (let round = 0; round < 40; round++) {
      const width = pick(random, [1, 3, 15, 16, 17, 31, 33, 64, 100]);
      const height = whole(random, 1, 30);
      const tolerance = pick(random, [0, 1, 1.5, 3, 7.3, 13]);
      const start = picture(random, width * height, width);
      const frames = [start];
      for (let i = 0; i < 6; i++) {
        const next = frames[i].slice();
        const touched = pick(random, [0, 1, 5, next.length]);
        for (let k = 0; k < touched; k++) {
          const at = whole(random, 0, next.length - 1);
          const nudge = pick(random, [1, 2, 5, 200]);
          next[at] = rgb(((next[at] & 255) + random() * nudge) & 255, ((next[at] >> 8) & 255), ((next[at] >> 16) & 255) ^ (random() < 0.3 ? 1 : 0));
        }
        frames.push(next);
      }
      both((engine) => {
        const screen = engine.screen(width, height, 1);
        const shown = engine.screen(width, height, tolerance);
        const repeat = engine.screen(width, height, 0);
        const results = frames.map((frame) => {
          const change = screen.draw(frame);
          if (change) repeat.apply(change);
          const delta = change && shown.follow(screen, change);
          return { change, delta, now: screen.pixels(), repeated: repeat.pixels(), shown: shown.pixels() };
        });
        for (const s of [screen, shown, repeat]) s.free();
        for (const r of results) expect(r.repeated).toEqual(r.now);
        return results;
      });
    }
  });

  it('gets to the same picture by way of tiles', () => {
    const random = randomizer(17);
    for (let round = 0; round < 60; round++) {
      const width = whole(random, 1, 70);
      const height = whole(random, 1, 50);
      const columns = Math.ceil(width / TILE);
      const count = columns * Math.ceil(height / TILE);
      const frames = [picture(random, width * height, width)];
      const tiles: Tiles[] = [];
      for (let i = 0; i < 5; i++) {
        // All tiles the first time, then some of them in any order, not all of which have really changed.
        const places = Array.from({ length: count }, (_, t) => t).filter(() => i === 0 || random() < 0.4).sort(() => random() - 0.5);
        const next = frames.at(-1)!.slice();
        const pixels = new Uint32Array(places.length * TILE * TILE).fill(0xdeadbeef);
        places.forEach((place, n) => {
          for (let p = 0; p < TILE * TILE; p++) {
            const x = (place % columns) * TILE + (p % TILE);
            const y = Math.floor(place / columns) * TILE + Math.floor(p / TILE);
            if (x >= width || y >= height) continue;
            if (i > 0 && random() < 0.1) next[y * width + x] = rgb(random() * 256, 7, 9);
            pixels[n * TILE * TILE + p] = next[y * width + x];
          }
        });
        if (i > 0) frames.push(next);
        tiles.push({ places: Uint32Array.from(places), pixels });
      }
      const direct = both((engine) => {
        const screen = engine.screen(width, height, 1);
        const changes = frames.map((frame) => screen.draw(frame));
        screen.free();
        return changes;
      });
      const tiled = both((engine) => {
        const screen = engine.screen(width, height, 1);
        const changes = tiles.map((some) => screen.drawTiles(some));
        screen.free();
        return changes;
      });
      expect(tiled).toEqual(direct);
    }
  });

  it('reduces colours, dithers and compresses', () => {
    const random = randomizer(23);
    for (let round = 0; round < 500; round++) {
      const width = whole(random, 1, 60);
      const height = whole(random, 1, 40);
      const frame = picture(random, width * height, width);
      const colors = whole(random, 1, 255);
      const share = random() < 0.7;
      const deltas = Array.from({ length: 4 }, () => part(random));
      const chosen = deltas.map(() => settings(random));
      both((engine) => {
        const screen = engine.screen(width, height, 0);
        screen.draw(frame);
        const palette = engine.palette(screen, colors);
        screen.free();
        engine.share(share ? palette : null);
        return { palette, frames: deltas.map((delta, i) => engine.gif(delta, chosen[i])) };
      });
    }
  });

  it('settles ties in the same way', () => {
    // Palettes on a grid, with some entries twice: many partners are equally good for the colours in between.
    const random = randomizer(31);
    for (let round = 0; round < 80; round++) {
      const gap = pick(random, [16, 32, 51, 64]);
      const level = () => Math.min(255, whole(random, 0, Math.ceil(255 / gap)) * gap);
      const entries = Array.from({ length: whole(random, 2, 200) }, () => [level(), level(), level()]);
      const palette = { rgb: Uint8Array.from([...entries, ...entries.slice(0, whole(random, 0, 50))].flat()), exact: false };
      const between = () => Math.min(255, level() + gap / 2);
      const colors = Uint32Array.from({ length: 900 }, () => rgb(between(), between(), random() < 0.5 ? level() : between()));
      const delta: Delta = { x: 3, y: 5, width: 30, height: 30, colors, mask: null, changed: colors.length };
      both((engine) => {
        engine.share(palette);
        return engine.gif(delta, { colors: 256, dither: pick(randomizer(round), [0.5, 1]), lossy: 100 });
      });
    }
  });

  it('agrees on whole screens, where the dictionary fills up and tens of thousands of colours are pooled', () => {
    const width = 700;
    const height = 420;
    for (const [noise, colors, dither, lossy] of [[0, 256, 1, 0], [6, 256, 1, 0], [40, 200, 0.5, 14], [255, 128, 0.25, 26]]) {
      const [a, b] = [0.2, 0.9].map((t) => screenFrame(width, height, t, noise));
      both((engine) => {
        const screen = engine.screen(width, height, 1);
        const first = screen.draw(a)!;
        const palette = engine.palette(screen, 255);
        engine.share(palette);
        const shown: Screen = engine.screen(width, height, 2);
        const frames = [shown.follow(screen, first)!, shown.follow(screen, screen.draw(b)!)!].map((d) => engine.gif(d, { colors, dither, lossy }));
        screen.free();
        shown.free();
        return { palette, frames };
      });
    }
  });

  it('filters rows for PNG', () => {
    const random = randomizer(5);
    for (let round = 0; round < 300; round++) {
      const delta = part(random);
      const step = whole(random, 1, 40);
      both((engine) => engine.png(delta, step));
    }
  });

  it('sees the same', () => {
    const random = randomizer(7);
    const image = (width: number, height: number, detail: number): Grey => {
      const data = new Uint8Array(width * height);
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) data[y * width + x] = (Math.floor(x / detail) * 57 + Math.floor(y / detail) * 91 + Math.floor((x * y) / 50) * 13 + random() * 12) & 255;
      return { width, height, data };
    };
    for (let round = 0; round < 400; round++) {
      const width = whole(random, 8, 60);
      const height = whole(random, 8, 40);
      const rgba = new Uint8ClampedArray(picture(random, width * height, width).buffer);
      both((engine) => engine.grey(rgba, width, height));

      const now = image(width, height, whole(random, 1, 9));
      const before = random() < 0.2 ? now : image(width, height, whole(random, 1, 9));
      both((engine) => engine.change(before, now));

      const w = whole(random, 4, width);
      const h = whole(random, 4, height);
      const x = whole(random, 0, width - w);
      const y = whole(random, 0, height - h);
      const patch: Grey = { width: w, height: h, data: new Uint8Array(w * h) };
      for (let row = 0; row < h; row++) patch.data.set(now.data.subarray((y + row) * width + x, (y + row) * width + x + w), row * w);
      const noise = pick(random, [0, 3, 60, 250]);
      for (let i = 0; i < patch.data.length; i++) patch.data[i] = Math.min(255, patch.data[i] + random() * noise);
      const near = random() < 0.3 ? { x, y } : { x: whole(random, -5, width), y: whole(random, -5, height) };
      const found = both((engine) => engine.find(now, patch, near));
      if (near.x === x && near.y === y && noise === 0) expect(found).toEqual({ x, y, error: 0 });
    }
  });

  it('finds out where the surroundings of something went', () => {
    const random = randomizer(11);
    for (let round = 0; round < 60; round++) {
      const [width, height] = [whole(random, 9, 300), whole(random, 9, 200)];
      const [detail, noise] = [whole(random, 1, 9), pick(random, [0, 0, 5, 60])];
      const then: Grey = { width, height, data: Uint8Array.from({ length: width * height }, (_, i) => (Math.floor((i % width) / detail) * 57 + Math.floor(i / width / detail) * 91 + Math.floor(((i % width) * i) / 900) * 13) & 255) };
      // Most of it moves, a bar on the left stays, and something else appears.
      const [dx, dy] = pick(random, [[0, 0], [0, whole(random, -90, 90)], [whole(random, -90, 90), 0], [whole(random, -6, 6), whole(random, -6, 6)]]);
      const [bar, block] = [whole(random, 0, width >> 1), whole(random, 0, height)];
      const image: Grey = { width, height, data: then.data.map((value, i) => {
        const [x, y] = [i % width, Math.floor(i / width)];
        if (x < bar) return value;
        if (y > block && y < block + 20) return 255 - value;
        const [fromX, fromY] = [x - dx, y - dy];
        const moved = fromX >= 0 && fromY >= 0 && fromX < width && fromY < height ? then.data[fromY * width + fromX] : 240;
        return Math.min(255, moved + random() * noise);
      }) };
      const [w, h] = [whole(random, 1, width), whole(random, 1, height)];
      const box = { x: whole(random, 0, width - w), y: whole(random, 0, height - h), width: w, height: h };
      const near = pick(random, [{ x: 0, y: 0 }, { x: dx, y: dy }, { x: whole(random, -300, 300), y: whole(random, -300, 300) }]);
      const { share, went } = both((engine) => engine.shift(image, then, box, near, pick(randomizer(round + 1), [-1, -0.3, 0, 0.5, 1])));
      expect(share >= 0 && share <= 1 && Number.isFinite(went)).toBe(true);
    }
  });
});
