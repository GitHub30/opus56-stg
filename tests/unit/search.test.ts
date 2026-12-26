import { describe, expect, it } from 'vitest';
import { choices, Experience, reshape, search, type Priority, type Trial } from '~/export/search.ts';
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
    // Text at its own size beats a perfect copy of half the size.
    const middle = await at(18e6);
    expect(middle.result.trial.scale).toBe(1);
    expect(middle.result.trial.quality).toBeGreaterThan(0.6);
    const large = await at(150e6);
    expect(Math.max(...large.seen.map((t) => t.scale))).toBeLessThan(0.7);
    for (const { result, seen } of [small, middle, large]) {
      expect(seen[0].scale).toBe(0.5);
      expect(result.bytes).toBeLessThanOrEqual(10e6);
    }
    for (const { result } of [middle, large]) expect(result.bytes).toBeGreaterThan(9.3e6);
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

  it('has the whole picture in good quality first, and then only settings that make smaller files', () => {
    for (const priority of ['sharp', 'smooth', 'balanced'] as const) {
      const list = choices({ fps: 30, priority, minScale: 0.1 });
      expect(list[0]).toEqual({ scale: 1, fps: 30, quality: 1 });
      const { scale, fps, quality } = list.at(-1)!;
      expect([scale, fps]).toEqual([0.1, 5]);
      expect(quality).toBeLessThan(0.06);
      const shapes = list.map((c) => c.scale ** 1.7 * (c.fps / 30) ** 0.75);
      for (let i = 1; i < list.length; i++) expect(shapes[i]).toBeLessThanOrEqual(shapes[i - 1] + 1e-9);
      expect(list.length).toBeLessThan(600);
    }
    // Where the picture looks good for longer, it stays whole for longer.
    const list = choices({ fps: 30, priority: 'balanced', minScale: 0.1, shrinkBelow: 17 / 51, step: 1 / 51 });
    const first = list.findIndex((c) => c.scale < 1 || c.fps < 30);
    expect(list[first - 1].quality * 51).toBeCloseTo(17);
    expect(list[first].quality * 51).toBeCloseTo(23);
  });

  it('copes with clips that keep to no rule and with forecasts that are far off', async () => {
    const shares: number[] = [];
    let tries = 0;
    const count = 300;
    for (let i = 0; i < count; i++) {
      const random = randomizer(i * 7919 + 13);
      const swing = () => random() + random() + random() - 1.5;
      const limit = [3e6, 5e6, 10e6][i % 3];
      const full = limit * 10 ** (random() * 2.2 - 0.5);
      const [scalePower, fpsPower, slope] = [1.2 + random() * 0.9, 0.3 + random() * 0.7, 0.8 + random() * 2.2];
      const waves = Array.from({ length: 4 }, () => ({ height: swing() * 0.3, pace: random() * 6, start: random() * 6 }));
      const bias = swing() * 0.45;
      const result = await search({
        limit, fps: 30, priority: (['sharp', 'balanced', 'smooth'] as const)[i % 3], minScale: 0.1,
        weigh: async ({ scale, fps, quality }) => {
          tries++;
          const x = scalePower * Math.log(scale) + fpsPower * Math.log(fps / 30) + slope * (quality - 1);
          const bytes = full * Math.exp(x + waves.reduce((sum, w) => sum + w.height * Math.sin(w.pace * x + w.start), 0));
          return bytes > limit ? { bytes: Math.max(limit * 1.03, bytes * Math.exp(bias + swing() * 0.25)), complete: false } : { bytes, complete: true };
        },
      });
      expect(result!.bytes).toBeLessThanOrEqual(limit);
      if (result!.trial.quality < 0.99 || result!.trial.scale < 1) shares.push(result!.bytes / limit);
    }
    shares.sort((a, b) => a - b);
    expect(shares[Math.floor(shares.length * 0.05)]).toBeGreaterThan(0.9);
    expect(tries / count).toBeLessThan(4.7);
  });

  it('goes by the files that were made, and by the usual rules far away from them', () => {
    const at = (quality: number, scale = 1) => ({ scale, fps: 30, quality });
    const lessons = [{ trial: at(0.8), bytes: 5e6, forecast: false }, { trial: at(0.6), bytes: 4.6e6, forecast: false }];
    const experience = new Experience(30, 1.7, Math.log(3e6), lessons);
    for (const { trial, bytes } of lessons) {
      const seen = experience.predict(trial);
      expect(seen.bytes / bytes).toBeCloseTo(1, 1);
      expect(seen.doubt).toBeLessThan(0.02);
    }
    // This clip reacts less to quality than usual, which goes on like that.
    expect(experience.predict(at(0.4)).bytes).toBeGreaterThan(3.7e6);
    expect(experience.predict(at(0.4)).bytes).toBeLessThan(4.6e6);
    const far = experience.predict(at(0.6, 0.3));
    expect(far.bytes / (4.6e6 * 0.3 ** 1.7)).toBeCloseTo(1, 0);
    expect(far.doubt).toBeGreaterThan(0.3);
    const rough = new Experience(30, 1.7, Math.log(3e6), lessons.map((l) => ({ ...l, forecast: true })));
    expect(rough.predict(at(0.8)).doubt).toBeGreaterThan(0.2);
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
    expect(made.length).toBeLessThanOrEqual(4);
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
    const seen: Trial[] = [];
    const best = await search({
      limit: 1e6, fps: 30, priority: 'balanced', minScale: 0.1, firstQuality: 1, step: 1 / 51,
      weigh: async (trial) => {
        seen.push(trial);
        return { bytes: 4e6 * trial.scale ** 1.7 * Math.exp(2.3 * (trial.quality - 1)), complete: true };
      },
    });
    for (const { quality } of seen) expect(quality * 51).toBeCloseTo(Math.round(quality * 51), 9);
    expect(new Set(seen.map((t) => JSON.stringify(t))).size).toBe(seen.length);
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

  it('takes back what it said about a file that was given up', async () => {
    const seen: string[] = [];
    let known = false;
    const best = await search({
      limit: 1000, fps: 30, priority: 'balanced', minScale: 0.1, firstQuality: 1,
      weigh: async ({ quality }) => {
        const bytes = 1050 * Math.exp(1.5 * (quality - 1));
        seen.push(quality.toFixed(2));
        // The first file is given up with a forecast that is far too high.
        if (quality === 1) return { bytes: 2600, complete: false, again: () => (known ? 1050 : 2600) };
        known = true;
        return { bytes, complete: true };
      },
    });
    expect(best!.bytes).toBeGreaterThan(930);
    expect(seen.length).toBeLessThanOrEqual(5);
  });

  it('settles the shape and turns to the quality when sizes jump from one shape to the next', async () => {
    const random = randomizer(5);
    const shares = { jumpy: [] as number[], plain: [] as number[] };
    let [tries, most] = [0, 0];
    const count = 300;
    for (let i = 0; i < count; i++) {
      const seed = random();
      // Up to a third more or less, as nobody can tell before.
      const jump = ({ scale, fps }: Trial) => Math.exp((randomizer(Math.round((seed + scale * 7 + fps * 3) * 1e6))() - 0.5) * 0.55);
      const [whole, growth] = [1e6 * 1.5 ** (1 + random() * 6), 1.2 + random() * 3.5];
      // Now and then, more quality even makes a file smaller.
      const waver = (quality: number) => 1 + 0.02 * Math.sin(quality * 90 + seed * 6);
      const sizeOf = (trial: Trial) => whole * jump(trial) * waver(trial.quality) * trial.scale ** 1.7 * (trial.fps / 30) ** 0.75 * Math.exp(growth * (trial.quality - 1));
      for (const jumpy of [true, false]) {
        let number = 0;
        const seen = new Set<string>();
        const best = await search({
          limit: 1e6, fps: 30, priority: (['sharp', 'balanced', 'smooth'] as const)[i % 3], minScale: 0.1, firstQuality: 1, slope: 2.8, jumpy,
          weigh: async (trial) => {
            number++;
            seen.add(JSON.stringify(trial));
            const bytes = sizeOf(trial);
            // What is far too big is given up with a rough forecast.
            return bytes > 1.25e6 ? { bytes: Math.max(1.03e6, bytes * (0.8 + random() * 0.4)), complete: false } : { bytes, complete: true };
          },
        });
        expect(best!.bytes).toBeLessThanOrEqual(1e6);
        expect(best!.bytes).toBe(sizeOf(best!.trial));
        expect(seen.size).toBe(number);
        if (jumpy) [tries, most] = [tries + number, Math.max(most, number)];
        if (best!.trial.quality < 0.99 || best!.trial.scale < 1) shares[jumpy ? 'jumpy' : 'plain'].push(best!.bytes / 1e6);
      }
    }
    const tenth = (all: number[]) => all.sort((a, b) => a - b)[Math.floor(all.length / 10)];
    expect(tenth(shares.jumpy)).toBeGreaterThan(0.92);
    expect(tenth(shares.jumpy)).toBeGreaterThan(tenth(shares.plain) + 0.03);
    expect(tries / count).toBeLessThan(6);
    expect(most).toBeLessThanOrEqual(11);
  });

  it('goes on from more quality even where that made the file smaller', async () => {
    const seen: number[] = [];
    const best = await search({
      limit: 1000, fps: 30, priority: 'balanced', minScale: 0.1, firstQuality: 0.6, jumpy: true,
      weigh: async ({ quality }) => {
        seen.push(quality);
        return { bytes: quality < 0.7 ? 880 : quality < 0.85 ? 870 : 950, complete: true };
      },
    });
    expect(best!.bytes).toBe(950);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it('rather enlarges a small picture than making it better and better', async () => {
    // Firefox was seen to take next to no notice of the quality, and to save less with a smaller picture than others do.
    for (const response of [0.3, 0.5, 1]) {
      let number = 0;
      const best = await search({
        limit: 1000, fps: 30, priority: 'balanced', minScale: 0.1, firstQuality: 1, slope: 2.8, jumpy: true,
        weigh: async ({ scale, fps }) => {
          number++;
          return { bytes: 1280 * (scale ** 1.7 * (fps / 30) ** 0.75) ** response, complete: true };
        },
      });
      expect(best!.bytes, `${response}`).toBeGreaterThan(900);
      expect(best!.bytes, `${response}`).toBeLessThanOrEqual(1000);
      expect(best!.trial.quality, `${response}`).toBeLessThan(0.86);
      expect(number, `${response}`).toBeLessThanOrEqual(11);
    }
  });

  it('makes sure that the whole picture does not fit before it settles for a smaller one', async () => {
    for (const priority of ['sharp', 'balanced', 'smooth'] as const) {
      const shapes = new Set<string>();
      const best = await search({
        limit: 1000, fps: 30, priority, minScale: 0.1, firstQuality: 27 / 51, shrinkBelow: 17 / 51, step: 1 / 51, slope: 2.6, jumpy: true,
        weigh: async ({ scale, fps, quality }) => {
          shapes.add(`${scale} ${fps}`);
          // Where things only move about, smaller or fewer pictures hardly save anything: they have to be drawn anew.
          return { bytes: 1500 * scale ** 0.2 * (fps / 30) ** 0.1 * Math.exp(2.4 * (quality - 27 / 51)), complete: true };
        },
      });
      expect([...shapes]).toEqual(['1 30']);
      expect(best!.bytes).toBeGreaterThan(920);
      expect(best!.bytes).toBeLessThanOrEqual(1000);
    }
  });
});
