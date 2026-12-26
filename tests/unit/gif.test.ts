import { describe, expect, it } from 'vitest';
import { type Delta, type GifSettings, SHARED_COLORS } from '~/engine/types.ts';
import { ByteSink } from '~/export/bytes.ts';
import { GifWriter } from '~/export/gif/writer.ts';
import { GifDecoder, GifError } from '~/media/gif-decoder.ts';
import { engines, ffmpegFrames, psnr, randomizer, rgb, screenFrame, worst } from './helpers.ts';

const EXACT: GifSettings = { colors: 256, dither: 0, lossy: 0 };
const { kernel, reference } = await engines();

const decodeAll = (gif: Uint8Array) => {
  const decoder = new GifDecoder(gif);
  return decoder.frames.map((_, i) => decoder.render(i).slice());
};

describe.each([['kernel', kernel], ['reference', reference]])('GIF made by the %s', (_, engine) => {
  function encode(frames: Uint32Array[], width: number, height: number, settings: GifSettings, tolerance = 0, sharing = true) {
    const all = { x: 0, y: 0, width, height };
    const screen = engine.screen(width, height, 0);
    const shown = engine.screen(width, height, tolerance);
    let writer: GifWriter | null = null;
    let pending: { delta: Delta; delay: number } | null = null;
    const flush = () => pending && writer!.add({ ...pending.delta, delay: pending.delay }, engine.gif(pending.delta, settings));
    for (const frame of frames) {
      screen.draw(frame);
      if (!writer) {
        const palette = sharing ? engine.palette(screen, SHARED_COLORS) : null;
        engine.share(palette);
        writer = new GifWriter(width, height, palette?.rgb ?? null);
      }
      const delta = shown.follow(screen, all);
      if (delta) {
        flush();
        pending = { delta, delay: 7 };
      } else pending!.delay += 7;
    }
    flush();
    screen.free();
    shown.free();
    return writer!.finish();
  }

  it('is lossless when the colours fit, and ffmpeg agrees with our decoder', () => {
    const width = 161;
    const height = 97;
    const random = randomizer(5);
    const colors = Array.from({ length: 200 }, () => rgb(random() * 255, random() * 255, random() * 255));
    const frames = Array.from({ length: 6 }, (_, f) =>
      Uint32Array.from({ length: width * height }, (_, i) => colors[(i * (f + 3) + (i >> 5) * f) % 200]));
    const gif = encode(frames, width, height, EXACT);
    const ours = decodeAll(gif);
    const theirs = ffmpegFrames(gif, 'gif', width, height);
    expect(theirs).toHaveLength(6);
    frames.forEach((frame, i) => {
      expect(worst(ours[i], frame)).toBe(0);
      expect(worst(theirs[i], frame)).toBe(0);
    });
  });

  it('writes streams of every awkward length and alphabet correctly', () => {
    // Sizes around the 255-byte block edge and the 4096-code dictionary edge, where off-by-one errors live.
    const random = randomizer(99);
    for (const alphabet of [1, 2, 3, 4, 5, 16, 17, 255, 256]) {
      for (const total of [1, 2, 3, 7, 254, 255, 256, 257, 1019, 4095, 4096, 4097, 20000]) {
        const palette = Array.from({ length: alphabet }, (_, i) => rgb(i, 255 - i, (i * 7) & 255));
        const frame = Uint32Array.from({ length: total }, () => palette[Math.floor(random() * alphabet)]);
        const gif = encode([frame], total, 1, EXACT, 0, false);
        expect(worst(decodeAll(gif)[0], frame)).toBe(0);
      }
    }
  });

  it('keeps the dictionary past 4096 codes and still decodes elsewhere', () => {
    const width = 640;
    const height = 400;
    const frame = screenFrame(width, height, 0.3, 3);
    const gif = encode([frame], width, height, { colors: 256, dither: 1, lossy: 0 });
    const [theirs] = ffmpegFrames(gif, 'gif', width, height);
    expect(worst(theirs, decodeAll(gif)[0])).toBe(0);
    expect(psnr(theirs, frame)).toBeGreaterThan(38);
  });

  it('reproduces a screen recording closely, and more cheaply as quality drops', () => {
    const width = 480;
    const height = 300;
    const frames = Array.from({ length: 24 }, (_, i) => screenFrame(width, height, i / 12, 2));
    const run = (settings: GifSettings, tolerance: number) => {
      const gif = encode(frames, width, height, settings, tolerance);
      const out = ffmpegFrames(gif, 'gif', width, height);
      return { size: gif.length, quality: out.reduce((s, f, i) => s + psnr(f, frames[i]), 0) / out.length };
    };
    const high = run({ colors: 256, dither: 1, lossy: 0 }, 2);
    const middle = run({ colors: 200, dither: 0.5, lossy: 12 }, 4);
    const low = run({ colors: 64, dither: 0, lossy: 36 }, 10);
    expect(high.quality).toBeGreaterThan(36);
    expect(middle.quality).toBeGreaterThan(30);
    expect(low.quality).toBeGreaterThan(22);
    expect(middle.size).toBeLessThan(high.size);
    expect(low.size).toBeLessThan(middle.size);
  });

  it('never lets lossy error run away', () => {
    const width = 400;
    const height = 60;
    // A soft ramp is where substituted colours would smear furthest.
    const frame = Uint32Array.from({ length: width * height }, (_, i) => {
      const v = Math.round(((i % width) / width) * 255);
      return rgb(v, v, v);
    });
    const [out] = decodeAll(encode([frame], width, height, { colors: 256, dither: 0, lossy: 20 }, 0, false));
    expect(worst(out, frame)).toBeLessThanOrEqual(60);
    expect(psnr(out, frame)).toBeGreaterThan(26);
  });

  it('merges still frames and drops noise below the tolerance', () => {
    const width = 200;
    const height = 120;
    const base = screenFrame(width, height, 0);
    const frames = Array.from({ length: 10 }, (_, i) => {
      const f = base.slice();
      if (i >= 5) for (let k = 300; k < 330; k++) f[k] = rgb(200, 10, 10);
      // one level of flicker, as a video codec leaves behind
      if (i % 2) for (let k = 0; k < f.length; k += 3) f[k] = f[k] === rgb(255, 255, 255) ? rgb(254, 254, 254) : f[k];
      return f;
    });
    const decoder = new GifDecoder(encode(frames, width, height, EXACT, 3));
    expect(decoder.frames).toHaveLength(2);
    expect(decoder.frames.map((f) => f.delay)).toEqual([35, 35]);
    expect(decoder.frames[1].width).toBe(30);
  });

  it('lets slow fades through', () => {
    const screen = engine.screen(4, 4, 5);
    const replay = engine.screen(4, 4, 0);
    for (let v = 0; v <= 200; v++) {
      const change = screen.draw(new Uint32Array(16).fill(rgb(v, v, v)));
      if (change) replay.apply(change);
      expect(Math.abs((replay.pixels()[0] & 255) - v)).toBeLessThanOrEqual(5);
    }
  });

  it('keeps flat brand colours exact while reducing thousands of others', () => {
    const width = 300;
    const height = 200;
    const random = randomizer(8);
    const frame = Uint32Array.from({ length: width * height }, (_, i) => {
      const x = i % width;
      if (x < 100) return rgb(255, 255, 255);
      if (x < 120) return rgb(228, 87, 46);
      return rgb(random() * 255, random() * 255, random() * 255);
    });
    const [out] = decodeAll(encode([frame], width, height, { colors: 256, dither: 1, lossy: 0 }, 0, false));
    expect(out[5]).toBe(rgb(255, 255, 255));
    expect(out[110]).toBe(rgb(228, 87, 46));
  });

  it('rejects or survives broken input instead of hanging', () => {
    expect(() => new GifDecoder(new Uint8Array(0))).toThrow(GifError);
    expect(() => new GifDecoder(new TextEncoder().encode('GIF89a plus nonsense'))).toThrow(GifError);
    const good = encode([screenFrame(120, 80, 0), screenFrame(120, 80, 1)], 120, 80, EXACT);
    const random = randomizer(3);
    for (let i = 0; i < 300; i++) {
      const bad = good.slice(0, Math.floor(good.length * (0.2 + random() * 0.8)));
      for (let k = 0; k < 8; k++) bad[13 + Math.floor(random() * (bad.length - 13))] = random() * 255;
      try {
        decodeAll(bad);
      } catch (error) {
        expect(error).toBeInstanceOf(GifError);
      }
    }
  });
});

describe('GIF files', () => {
  it('reads files made by another encoder', async () => {
    const { execFileSync } = await import('node:child_process');
    const gif = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x120:rate=10:duration=2', '-f', 'gif', '-'], { maxBuffer: 1 << 26 });
    const ours = decodeAll(gif);
    const theirs = ffmpegFrames(gif, 'gif', 160, 120);
    expect(ours).toHaveLength(theirs.length);
    ours.forEach((f, i) => expect(worst(f, theirs[i])).toBe(0));
    const decoder = new GifDecoder(gif);
    expect(decoder.duration).toBeCloseTo(2, 1);
    // seeking backwards gives the same picture as playing forwards
    decoder.render(15);
    expect(worst(decoder.render(4), theirs[4])).toBe(0);
  });

  it('grows its buffer', () => {
    const sink = new ByteSink(2);
    sink.ascii('hello');
    sink.u32(0x04030201);
    expect([...sink.take()]).toEqual([104, 101, 108, 108, 111, 1, 2, 3, 4]);
  });
});
