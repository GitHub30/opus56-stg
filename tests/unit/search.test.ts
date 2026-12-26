import { describe, expect, it } from 'vitest';
import { nextBitrate, type Pass, reshape, search, type Priority, type Trial } from '~/export/search.ts';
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

  it('reports failure when nothing fits, instead of trying forever', async () => {
    const { result, trials } = await run({ ...typical, bytes: 5e12 }, 1e6);
    expect(result).toBeNull();
    expect(trials.length).toBeLessThanOrEqual(9);
  });
});

describe('video bitrate', () => {
  /** Plays the passes the exporter makes against an encoder that answers with `sizeAt`. */
  const passes = (sizeAt: (bitrate: number) => number, first: number, limit: number, most = Infinity) => {
    const made: Pass[] = [];
    let bitrate: number | null = first;
    while (bitrate !== null && made.length < 5) {
      const bytes = sizeAt(bitrate);
      made.push({ bitrate, bytes });
      if (bytes <= limit && bytes >= limit * 0.955) break;
      bitrate = nextBitrate(made, limit * 0.98, most);
    }
    return made;
  };

  it('lands just below the limit whether the encoder overshoots, undershoots or answers sluggishly', () => {
    for (const factor of [0.5, 0.8, 1, 1.3, 2])
      for (const power of [0.5, 0.8, 1, 1.2]) {
        const made = passes((b) => factor * 1e6 * (b / 1e6) ** power, 1e6, 1e6);
        const last = made[made.length - 1].bytes / 1e6;
        expect(last, `factor ${factor}, power ${power}: ${made.map((m) => (m.bytes / 1e6).toFixed(3))}`).toBeLessThanOrEqual(1);
        expect(last, `factor ${factor}, power ${power}`).toBeGreaterThanOrEqual(0.955);
        expect(made.length).toBeLessThanOrEqual(5);
      }
  });

  it('stops once more bits change nothing', () => {
    expect(passes((b) => Math.min(300_000, b / 4), 1e6, 10e6).length).toBeLessThanOrEqual(3);
  });

  it('never asks for more than the most that makes sense', () => {
    expect(passes((b) => b / 10, 1e6, 10e6, 2e6).map((m) => m.bitrate)).toEqual([1e6, 2e6]);
  });
});
