import { describe, expect, it } from 'vitest';
import { enlarge, Outlook, reshape, type Rhythm, search, type Priority, type Trial } from '~/export/search.ts';
import { randomizer } from './helpers.ts';

/** A made-up clip: how its file size depends on the trial. Real clips differ a lot, so the parameters are varied. */
interface Clip {
  bytes: number;
  scalePower: number;
  fpsPower: number;
  slope: number;
  /** Bends the curve, as palettes and dithering do. */
  bend: number;
  wobble: number;
}
const sizeOf = (clip: Clip, { scale, fps, quality }: Trial, random: () => number) =>
  clip.bytes * scale ** clip.scalePower * (fps / 30) ** clip.fpsPower * Math.exp(clip.slope * (quality - 1) + clip.bend * quality * (quality - 1)) * (1 + (random() - 0.5) * clip.wobble);

async function run(clip: Clip, limit: number, priority: Priority = 'balanced', early = true) {
  const trials: { trial: Trial; bytes: number; complete: boolean }[] = [];
  const random = randomizer(Math.round(clip.bytes % 1e6) + 7);
  const result = await search({
    limit, fps: 30, priority, minScale: 0.15,
    weigh: async (trial) => {
      const bytes = sizeOf(clip, trial, random);
      // Too big runs are abandoned, and the forecast is off by up to a fifth.
      const complete = !early || bytes < limit * 1.15;
      const seen = complete ? bytes : bytes * (0.85 + random() * 0.35);
      trials.push({ trial, bytes: seen, complete });
      return { bytes: seen, complete };
    },
  });
  return { result, trials };
}
const typical: Clip = { bytes: 40e6, scalePower: 1.7, fpsPower: 0.75, slope: 1.7, bend: 0, wobble: 0.01 };

describe('size search', () => {
  it('uses the best quality right away when everything fits', async () => {
    const { result, trials } = await run({ ...typical, bytes: 2e6 }, 10e6);
    expect(result!.trial).toEqual({ scale: 1, fps: 30, quality: 1 });
    expect(trials.length).toBeLessThanOrEqual(2);
  });

  it('lands just below the limit for all kinds of clips, in few tries', async () => {
    const random = randomizer(4242);
    let worst = 1;
    let tries = 0;
    const count = 400;
    for (let i = 0; i < count; i++) {
      const clip: Clip = {
        bytes: 1e6 * 10 ** (random() * 2.4), scalePower: 1.2 + random() * 0.9, fpsPower: 0.3 + random() * 0.7,
        slope: 0.8 + random() * 2.6, bend: random() * 0.8 - 0.4, wobble: 0.02 * random(),
      };
      const limit = [3e6, 5e6, 10e6][i % 3];
      const { result, trials } = await run(clip, limit, (['sharp', 'balanced', 'smooth'] as const)[i % 3]);
      expect(result, JSON.stringify({ clip, limit })).not.toBeNull();
      expect(result!.bytes).toBeLessThanOrEqual(limit);
      const saturated = result!.trial.quality === 1 && result!.trial.scale === 1;
      if (!saturated) worst = Math.min(worst, result!.bytes / limit);
      tries += trials.length;
    }
    expect(worst).toBeGreaterThan(0.9);
    expect(tries / count).toBeLessThan(5);
  });

  it('starts small and only enlarges the picture when there is room', async () => {
    const at = async (bytes: number) => {
      const seen: Trial[] = [];
      const result = await search({
        limit: 10e6, fps: 30, priority: 'balanced', minScale: 0.1, firstScale: 0.5,
        weigh: async (trial) => {
          seen.push(trial);
          return { bytes: sizeOf({ ...typical, bytes }, trial, () => 0.5), complete: true };
        },
      });
      return { result: result!, seen };
    };
    const small = await at(3e6);
    expect(small.result.trial).toEqual({ scale: 1, fps: 30, quality: 1 });
    const middle = await at(18e6);
    expect(middle.result.trial.scale).toBeGreaterThan(0.6);
    expect(middle.result.trial.scale).toBeLessThan(1);
    expect(middle.result.bytes).toBeGreaterThan(8e6);
    const large = await at(60e6);
    expect(Math.max(...large.seen.map((t) => t.scale))).toBe(0.5);
    for (const { result } of [small, middle, large]) expect(result.bytes).toBeLessThanOrEqual(10e6);
  });

  it('gives up something different depending on the priority', () => {
    const start = { scale: 1, fps: 30 };
    const [sharp, smooth, balanced] = (['sharp', 'smooth', 'balanced'] as const).map((p) => reshape(start, 0.35, p, 0.1));
    expect(sharp.scale).toBeGreaterThan(balanced.scale);
    expect(balanced.scale).toBeGreaterThan(smooth.scale);
    expect(smooth.fps).toBe(30);
    expect(sharp.fps).toBeLessThan(balanced.fps);
    for (const shape of [sharp, smooth, balanced]) expect(shape.scale ** 1.7 * (shape.fps / 30) ** 0.75).toBeCloseTo(0.35, 2);
    expect(reshape(start, 1, 'balanced', 0.1)).toEqual(start);
    expect(reshape(start, 1e-9, 'balanced', 0.1)).toEqual({ scale: 0.1, fps: 5 });
  });

  it('grows back by as much as there is room, and never beyond the whole picture', () => {
    for (const priority of ['sharp', 'smooth', 'balanced'] as const) {
      const small = { scale: 0.4, fps: 10 };
      const next = enlarge(small, 1.8, priority, 30);
      expect((next.scale / 0.4) ** 1.7 * (next.fps / 10) ** 0.75).toBeCloseTo(1.8, 2);
      expect(enlarge(small, 1e9, priority, 30)).toEqual({ scale: 1, fps: 30 });
      expect(enlarge(small, 0.5, priority, 30)).toEqual(small);
    }
    expect(enlarge({ scale: 0.4, fps: 10 }, 1.8, 'sharp', 30).fps).toBeCloseTo(10);
    expect(enlarge({ scale: 0.4, fps: 10 }, 1.8, 'smooth', 30).scale).toBeCloseTo(0.4);
  });

  it('reports failure when nothing fits, instead of trying forever', async () => {
    const { result, trials } = await run({ ...typical, bytes: 5e12 }, 1e6);
    expect(result).toBeNull();
    expect(trials.length).toBeLessThanOrEqual(9);
  });
});

/** Video encoders are told a bitrate, more or less keep to it, and cannot go below or above what a clip needs. */
describe('size search with video encoders', () => {
  interface Encoder {
    /** Bits per second for a flawless picture at full size and speed, and the least the encoder can make do with. */
    most: number;
    least: number;
    /** By how much it misses the bitrate it is told. */
    miss: number;
    /** How much of the usual saving a smaller or slower picture brings. */
    response: number;
  }
  const seconds = 14;
  const nominal = 1280 * 800 * 30 * 0.3;
  const encode = async (encoder: Encoder, limit: number, priority: Priority = 'balanced') => {
    const made: { trial: Trial; bytes: number; complete: boolean }[] = [];
    let need = Infinity;
    const best = await search<number>({
      limit, fps: 30, priority, minScale: 0.1, firstQuality: 1, slope: 2.8,
      weigh: async (trial, number) => {
        const effort = (trial.scale ** 1.7 * (trial.fps / 30) ** 0.75) ** encoder.response;
        // What 1 stands for is corrected once it is known how much the clip needs, as the exporter does it.
        const told = Math.min(nominal * trial.scale ** 2 * (trial.fps / 30), need * trial.scale ** 1.7 * (trial.fps / 30) ** 0.75 * 1.1) * Math.exp(2.8 * (trial.quality - 1));
        const used = Math.min(encoder.most * effort, Math.max(encoder.least * effort, told * encoder.miss));
        if (used < told * 0.5 && need === Infinity) need = used / (trial.scale ** 1.7 * (trial.fps / 30) ** 0.75);
        const bytes = (used * seconds) / 8;
        made.push({ trial, bytes, complete: bytes < limit * 1.1 });
        return { bytes, complete: bytes < limit * 1.1, perfect: used < told * 0.5, least: used > told * 1.4, made: number };
      },
    });
    return { best, made };
  };

  it('is done after one file when the clip needs little', async () => {
    const { best, made } = await encode({ most: 200_000, least: 90_000, miss: 1, response: 1 }, 10e6);
    expect(made).toHaveLength(1);
    expect(best!.trial).toEqual({ scale: 1, fps: 30, quality: 1 });
    expect(best!.made).toBe(1);
  });

  it('shrinks the picture by enough when the encoder hardly reacts to anything', async () => {
    // As measured: 559 kB however few bits it was allowed, and 5% less for a picture that should have saved 17%.
    const { best, made } = await encode({ most: 330_000, least: 319_000, miss: 1, response: 0.25 }, 500_000);
    expect(best!.bytes).toBeLessThanOrEqual(500_000);
    expect(best!.bytes).toBeGreaterThan(350_000);
    expect(made.length).toBeLessThanOrEqual(6);
  });

  it('does not take an encoder that is content for one that cannot do with less', async () => {
    // 2.9 MB at best, however much it is allowed. A third of that is fine for the whole picture.
    const { best, made } = await encode({ most: 1_680_000, least: 200_000, miss: 1, response: 1 }, 1_200_000);
    expect(best!.trial.scale).toBe(1);
    expect(best!.trial.fps).toBe(30);
    expect(best!.bytes).toBeGreaterThan(1_100_000);
    expect(made.length).toBeLessThanOrEqual(3);
  });

  it('gets close to the limit whatever the clip and the encoder are like', async () => {
    const random = randomizer(77);
    let tries = 0;
    const shares: number[] = [];
    const count = 400;
    for (let i = 0; i < count; i++) {
      const most = 100_000 * 200 ** random();
      const encoder = { most, least: most * (0.05 + random() * 0.4), miss: 0.6 + random() * 0.9, response: 0.4 + random() * 0.7 };
      const limit = [500_000, 3_000_000, 10_000_000][i % 3];
      // Not even a stamp would fit.
      if ((encoder.least * (0.1 ** 1.7 * (5 / 30) ** 0.75) ** encoder.response * seconds) / 8 > limit * 0.8) continue;
      const { best, made } = await encode(encoder, limit, (['sharp', 'balanced', 'smooth'] as const)[i % 3]);
      expect(best, JSON.stringify({ encoder, limit })).not.toBeNull();
      expect(best!.bytes).toBeLessThanOrEqual(limit);
      expect(made[best!.made! - 1].bytes).toBe(best!.bytes);
      tries += made.length;
      if (best!.trial.scale < 1 || best!.trial.quality < 1) shares.push(best!.bytes / limit);
    }
    shares.sort((a, b) => a - b);
    expect(shares[Math.floor(shares.length * 0.1)]).toBeGreaterThan(0.85);
    expect(tries / count).toBeLessThan(5);
  });

  it('only asks for qualities the encoder can tell apart', async () => {
    const seen: number[] = [];
    const best = await search({
      limit: 1e6, fps: 30, priority: 'balanced', minScale: 0.1, firstQuality: 1, step: 1 / 51,
      weigh: async ({ quality, scale }) => {
        seen.push(quality * 51);
        return { bytes: 4e6 * scale ** 1.7 * Math.exp(2.3 * (quality - 1)), complete: true };
      },
    });
    for (const q of seen) expect(q).toBeCloseTo(Math.round(q), 9);
    expect(new Set(seen.map((q) => q.toFixed(6))).size).toBe(seen.length);
    expect(best!.bytes).toBeGreaterThan(0.94e6);
    expect(best!.bytes).toBeLessThanOrEqual(1e6);
  });

  it('prefers more quality to a bigger file, as encoders waste bits when they are told to save them', async () => {
    const best = await search({
      limit: 1e6, fps: 30, priority: 'balanced', minScale: 0.1, firstQuality: 0.6,
      weigh: async ({ quality }) => ({ bytes: quality < 0.8 ? 0.6e6 : 0.5e6, complete: true }),
    });
    expect(best!.trial.quality).toBe(1);
  });
});

describe('outlook', () => {
  const watch = (sizes: (i: number) => number, rhythm: Rhythm | null = null, limit = 1000) => {
    const outlook = new Outlook(limit, rhythm);
    let bytes = 0;
    for (let i = 0; i < 100; i++) {
      bytes += sizes(i);
      outlook.add(bytes, (i + 1) / 100);
      if (outlook.lost) return { outlook, bytes, after: i + 1 };
    }
    return { outlook, bytes, after: null };
  };
  /** Most of what happens is over after a fifth of the time, as in many recordings. */
  const busyStart = (scale: number) => (i: number) => scale * (i ? (i < 20 ? 20 : 2) : 100);

  it('gives up early only when even a quiet rest would not save the file', () => {
    const { after, outlook } = watch(() => 40);
    expect(after).toBeLessThan(20);
    expect(outlook.total()).toBeCloseTo(4000, -1);
    expect(watch(() => 9).after).toBeNull();
    expect(watch(busyStart(1)).after).toBeNull();
    expect(watch((i) => (i ? 2 : 1100)).after).toBe(1);
  });

  it('knows better once a file of the clip has been finished', () => {
    const rhythm = watch(busyStart(1)).outlook.learn();
    expect([rhythm(0.01), rhythm(0.2), rhythm(0.6), rhythm(1)].map((v) => Math.round(v * 540))).toEqual([0, 380, 460, 540]);
    // 640 bytes in all, of which a naive forecast would have made 2000 after a fifth of the time.
    const early = new Outlook(1000, rhythm);
    let bytes = 0;
    for (let i = 0; i < 20; i++) early.add((bytes += busyStart(1)(i)), (i + 1) / 100);
    expect(early.lost).toBe(false);
    expect(early.total()).toBeCloseTo(640, 0);
    expect(early.total(null)).toBeGreaterThan(1900);
    // Twice as much does not fit, and that shows long before the limit has been reached.
    const { after, outlook } = watch(busyStart(2), rhythm);
    expect(after).toBeLessThan(25);
    expect(outlook.total()).toBeCloseTo(1280, 0);
    expect(watch(busyStart(1.5), rhythm).after).toBeNull();
  });

  it('takes back what it said about a file that was given up', async () => {
    const seen: string[] = [];
    let known = false;
    const best = await search({
      limit: 1000, fps: 30, priority: 'balanced', minScale: 0.1, firstQuality: 1, whole: true,
      weigh: async ({ quality }) => {
        const bytes = 1050 * Math.exp(1.5 * (quality - 1));
        seen.push(quality.toFixed(2));
        // The first file is given up with a forecast that is far too high.
        if (quality === 1) return { bytes: 2600, complete: false, again: () => (known ? 1050 : 2600) };
        known = true;
        return { bytes, complete: true };
      },
    });
    expect(best!.bytes).toBeGreaterThan(955);
    expect(seen.length).toBeLessThanOrEqual(3);
  });

  it('can be told to leave the picture as large as it is', async () => {
    const shapes = new Set<number>();
    const run = (bytes: number) => search({
      limit: 1000, fps: 30, priority: 'balanced', minScale: 0.1, firstQuality: 0.85, step: 1 / 51, whole: true,
      weigh: async ({ quality, scale }) => {
        shapes.add(scale);
        return { bytes: bytes * Math.exp(2.3 * (quality - 1)), complete: true };
      },
    });
    expect((await run(5000))!.trial.quality).toBeLessThan(0.35);
    expect(await run(30_000)).toBeNull();
    expect([...shapes]).toEqual([1]);
  });
});
