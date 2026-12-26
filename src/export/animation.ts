import { type Area, type Delta, type Engine, type GifFrame, type Screen, SHARED_COLORS } from '../engine/types.ts';
import type { FrameJob, FrameResult, FrameTold } from './frame.worker.ts';
import type { Size } from './frames.ts';
import { rung } from './gif/quality.ts';
import type { PictureReel } from './reel.ts';
import { GifWriter } from './gif/writer.ts';
import { ApngWriter } from './png.ts';
import { Pool } from './pool.ts';
import { WebpWriter } from './webp.ts';

export type AnimationFormat = 'gif' | 'webp' | 'apng';

export interface AnimationOutcome {
  /** Null when it was given up because it would not have fitted. */
  file: Blob | null;
  /** Size of the file, or a forecast. */
  bytes: number;
  /** Pictures in the file. Fewer than drawn, because ones that show no change are joined with the one before. */
  frames: number;
}

/** What differs between the formats: how a frame is compressed, how time is counted, and how files are put together. */
interface Recipe {
  /** Clock ticks per second. */
  ticks: number;
  longest: number;
  /** Differences up to this are left as they were. */
  tolerance: number;
  /** Frames have to start at even positions. */
  even: boolean;
  job(delta: Delta): FrameJob;
  open(size: Size, first: Screen, tell: (message: FrameTold) => void): {
    readonly size: number;
    add(area: Area, ticks: number, result: FrameResult): void;
    /** Shows the same picture for longer. */
    hold(ticks: number): void;
    finish(): Blob;
  };
}

function recipe(engine: Engine, format: AnimationFormat, quality: number): Recipe {
  if (format === 'gif') {
    const { tolerance, ...settings } = rung(quality);
    return {
      ticks: 100, longest: 65535, tolerance, even: false,
      job: (delta) => ({ kind: 'gif', delta, settings }),
      open({ width, height }, first, tell) {
        const palette = engine.palette(first, Math.min(SHARED_COLORS, settings.colors));
        tell({ palette });
        const writer = new GifWriter(width, height, palette.rgb);
        return {
          get size() {
            return writer.size;
          },
          add: (area, delay, result) => writer.add({ ...area, delay }, (result as { gif: GifFrame }).gif),
          hold: (delay) => writer.pause(delay),
          finish: () => new Blob([writer.finish()], { type: 'image/gif' }),
        };
      },
    };
  }
  // Both take a compressed picture and a length in milliseconds.
  const webp = format === 'webp';
  return {
    ticks: 1000, longest: webp ? 0xffffff : 65535, tolerance: 1.5 + (1 - quality) * 9, even: webp,
    job: (delta) => webp
      ? { kind: 'webp', delta, quality: 0.2 + quality * 0.75 }
      : { kind: 'apng', delta, step: Math.max(1, Math.round((1 - quality) ** 1.3 * 40)) },
    open({ width, height }) {
      const writer = webp ? new WebpWriter(width, height) : new ApngWriter(width, height);
      let last: { area: Area; result: Extract<FrameResult, { data: unknown }> } | null = null;
      const add = (area: Area, duration: number, result: Extract<FrameResult, { data: unknown }>) => {
        last = { area, result };
        const { data, blend } = result;
        if (writer instanceof WebpWriter) writer.add({ ...area, duration, blend, file: data });
        else writer.add({ ...area, duration, blend, data });
      };
      return {
        get size() {
          return writer.size;
        },
        add: (area, duration, result) => add(area, duration, result as Extract<FrameResult, { data: unknown }>),
        // Only an APNG can get here, after a minute without change. Drawing the same thing again is harmless.
        hold: (duration) => last && add(last.area, duration, last.result),
        finish: () => writer.finish(),
      };
    },
  };
}

/** Grows a change so that it starts at even positions. Added pixels are marked as unchanged. */
function alignEven(delta: Delta): Delta {
  const left = delta.x & 1;
  const top = delta.y & 1;
  if (!left && !top) return delta;
  const width = delta.width + left;
  const height = delta.height + top;
  const colors = new Uint32Array(width * height);
  const mask = new Uint8Array(width * height);
  for (let y = 0; y < delta.height; y++) {
    const from = y * delta.width;
    const to = (y + top) * width + left;
    colors.set(delta.colors.subarray(from, from + delta.width), to);
    if (delta.mask) mask.set(delta.mask.subarray(from, from + delta.width), to);
    else mask.fill(1, to, to + delta.width);
  }
  return { x: delta.x - left, y: delta.y - top, width, height, colors, mask, changed: delta.changed };
}

/** Once this much is over the limit there is no point in going on. */
const HOPELESS = 1.06;

/** What the whole file would weigh, judged by the part that is done. The first frame is a full picture, so it is counted apart. */
export const forecast = (first: number, rest: number, done: number): number => (done > 0 ? first + rest / done : Infinity);

export class AnimationEncoder {
  private readonly pool: Pool<FrameJob, FrameResult>;

  constructor(private readonly engine: Engine, private readonly format: AnimationFormat, workers: number) {
    this.pool = new Pool(() => new Worker(new URL('./frame.worker.ts', import.meta.url), { type: 'module' }), workers);
    this.pool.tell({ kernel: engine.module } satisfies FrameTold);
  }

  async encode(reel: PictureReel, quality: number, limit: number, progress: (done: number) => void, cancelled: () => boolean): Promise<AnimationOutcome> {
    const { width, height } = reel.size;
    const { ticks, longest, tolerance, even, job, open } = recipe(this.engine, this.format, quality);
    /** What someone who watches the file sees. */
    const shown = this.engine.screen(width, height, tolerance);
    let writer!: ReturnType<Recipe['open']>;
    let writing: Promise<unknown> = Promise.resolve();
    let failure: { error: unknown } | null = null;
    let firstBytes = 0;
    let frames = 0;
    let hopeless = 0;

    // Lengths are whole ticks. Rounding when each frame starts, not how long it lasts, keeps the total right.
    let clock = 0;
    let pending: { delta: Delta; from: number } | null = null;

    const flush = async () => {
      if (!pending) return;
      const { delta, from } = pending;
      const { x, y, width, height, colors, mask } = delta;
      // Browsers slow down GIF frames that are shorter than two hundredths of a second.
      let length = Math.max(ticks === 100 ? 2 : 1, Math.round(clock * ticks) - from);
      await this.pool.room();
      const encoded = this.pool.run(job(delta), mask ? [colors.buffer, mask.buffer] : [colors.buffer]);
      writing = Promise.all([encoded, writing]).then(([result]) => {
        writer.add({ x, y, width, height }, Math.min(longest, length), result);
        for (length -= longest; length > 0; length -= longest) writer.hold(Math.min(longest, length));
        if (frames++ === 0) firstBytes = writer.size;
      });
      writing.catch((error: unknown) => (failure ??= { error }));
    };

    await reel.play(async ({ index, count, duration, screen, area }) => {
      if (failure || cancelled()) return false;
      if (index === 0) writer = open(reel.size, screen, (message) => this.pool.tell(message));
      const delta = area && shown.follow(screen, area);
      if (delta) {
        await flush();
        pending = { delta: even ? alignEven(delta) : delta, from: Math.round(clock * ticks) };
      }
      clock += duration;
      const done = (index + 1) / count;
      progress(done * 0.98);
      if (frames > 0 && done > 0.12) {
        // One busy moment is not proof. Be clearly over for a while, or already over in fact.
        const expected = forecast(firstBytes, writer.size - firstBytes, done);
        hopeless = expected > limit * HOPELESS * (1 + (1 - done) * 0.35) ? hopeless + 1 : 0;
        if (writer.size > limit || (hopeless > 6 && done > 0.25)) return false;
      }
      return true;
    }).finally(() => shown.free());

    const whole = clock > reel.duration - 0.5 / reel.fps;
    if (whole && !cancelled()) await flush();
    await writing.catch(() => undefined);
    if (failure) throw (failure as { error: unknown }).error;
    if (cancelled()) return { file: null, bytes: Infinity, frames };
    if (!whole) return { file: null, bytes: Math.max(limit * 1.01, forecast(firstBytes, writer.size - firstBytes, clock / reel.duration)), frames };
    progress(1);
    const file = writer.finish();
    return { file, bytes: file.size, frames };
  }

  close() {
    this.pool.close();
  }
}
