import { cropPixels, isShown, type Project } from '../editor/project.ts';
import { renderFrame } from '../editor/render.ts';
import { outputDuration, outputFrames } from '../editor/timeline.ts';
import type { MediaFile } from '../media/source.ts';
import { DeltaTracker, type Delta } from './gif/delta.ts';

export interface Size {
  width: number;
  height: number;
}

/** Size of the result for a given largest width. Never larger than the source. */
export function resultSize(project: Project, media: Size, maxWidth: number, scale: number, even: boolean): Size {
  const crop = cropPixels(project, media.width, media.height);
  const factor = Math.min(1, maxWidth / crop.width) * scale;
  if (!even) return { width: Math.max(1, Math.round(crop.width * factor)), height: Math.max(1, Math.round(crop.height * factor)) };
  return { width: Math.max(2, Math.round((crop.width * factor) / 2) * 2), height: Math.max(2, Math.round((crop.height * factor) / 2) * 2) };
}

/** Changes from one moment to the next that do not come from the footage: an overlay appears, leaves or moves. */
function overlaysDiffer(project: Project, a: number, b: number): boolean {
  return project.overlays.some((o) => isShown(o, a) !== isShown(o, b) || (o.path !== undefined && isShown(o, a)));
}

/**
 * Draws every frame of the result in order. `visit` is told whether the picture is the same as the one before, in which
 * case nothing was drawn. Returning false stops.
 */
export async function drawFrames(
  media: MediaFile, project: Project, fps: number, context: OffscreenCanvasRenderingContext2D,
  visit: (frame: { index: number; count: number; at: number; duration: number; same: boolean }) => Promise<boolean> | boolean,
): Promise<void> {
  const frames = outputFrames(project.segments, fps);
  let index = 0;
  let shown = Number.NaN;
  let shownAt = 0;
  for await (const picture of media.framesAt(frames.map((f) => f.source))) {
    const { source, at, duration } = frames[index];
    const time = picture?.time ?? shown;
    const same = time === shown && !overlaysDiffer(project, shownAt, source);
    if (picture) {
      if (!same) renderFrame(context, picture, project, media, { time: source });
      picture.close();
    }
    shown = time;
    shownAt = source;
    if (!(await visit({ index, count: frames.length, at, duration, same }))) return;
    index++;
  }
}

/** A change between two frames, without the pixels that stayed the same. */
interface Packed {
  x: number;
  y: number;
  width: number;
  height: number;
  colors: Uint32Array;
  /** One bit per pixel of the rectangle, or null when all of them changed. */
  bits: Uint8Array | null;
}

function pack({ x, y, width, height, colors, mask, changed }: Delta): Packed {
  if (!mask) return { x, y, width, height, colors, bits: null };
  const packed = new Uint32Array(changed);
  const bits = new Uint8Array((mask.length + 7) >> 3);
  let next = 0;
  for (let i = 0; i < mask.length; i++)
    if (mask[i]) {
      bits[i >> 3] |= 1 << (i & 7);
      packed[next++] = colors[i];
    }
  return { x, y, width, height, colors: packed, bits };
}

export interface Picture {
  index: number;
  count: number;
  duration: number;
  /** The whole picture as 0xAABBGGRR, or null when it is the same as the one before. Only valid until the next one. */
  pixels: Uint32Array | null;
}

/** Differences up to this are not worth remembering. The finest quality setting ignores more than that. */
const CACHE_TOLERANCE = 1;

/**
 * The frames of the result as pixels. The first time through they are decoded and drawn, and what changes from frame to
 * frame is kept, so that later attempts at the same size start from memory.
 */
export class PictureReel {
  /** Of the finished clip, in seconds. */
  readonly duration: number;
  private frames: { packed: Packed | null; duration: number }[] = [];
  private complete = false;
  private bytes = 0;

  constructor(
    private readonly media: MediaFile,
    private readonly project: Project,
    readonly size: Size,
    readonly fps: number,
    /** Bytes the kept changes may take up. */
    private readonly memory: number,
  ) {
    this.duration = outputDuration(project.segments);
  }

  async play(visit: (picture: Picture) => Promise<boolean> | boolean): Promise<void> {
    if (this.complete) await this.replay(visit);
    else await this.draw(visit);
  }

  private async draw(visit: (picture: Picture) => Promise<boolean> | boolean) {
    const { width, height } = this.size;
    const context = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true, alpha: false })!;
    const tracker = new DeltaTracker(width, height, CACHE_TOLERANCE);
    this.frames = [];
    this.bytes = 0;
    let keeping = this.memory > 0;
    let finished = false;
    await drawFrames(this.media, this.project, this.fps, context, async ({ index, count, duration, same }) => {
      const pixels = same ? null : new Uint32Array(context.getImageData(0, 0, width, height).data.buffer);
      if (keeping) {
        const delta = pixels && tracker.next(pixels);
        const packed = delta && pack(delta);
        this.bytes += packed ? packed.colors.byteLength + (packed.bits?.byteLength ?? 0) : 0;
        if (this.bytes > this.memory) {
          keeping = false;
          this.frames = [];
        } else this.frames.push({ packed, duration });
      }
      const goOn = await visit({ index, count, duration, pixels });
      finished = goOn && index === count - 1;
      return goOn;
    });
    this.complete = keeping && finished;
    if (!this.complete) this.frames = [];
  }

  private async replay(visit: (picture: Picture) => Promise<boolean> | boolean) {
    const { width, height } = this.size;
    const pixels = new Uint32Array(width * height);
    for (let index = 0; index < this.frames.length; index++) {
      const { packed, duration } = this.frames[index];
      if (packed) {
        let next = 0;
        let bit = 0;
        for (let y = packed.y; y < packed.y + packed.height; y++)
          for (let x = packed.x, i = y * width + packed.x; x < packed.x + packed.width; x++, i++, bit++)
            if (packed.bits === null || packed.bits[bit >> 3] & (1 << (bit & 7))) pixels[i] = packed.colors[next++];
      }
      if (!(await visit({ index, count: this.frames.length, duration, pixels: packed ? pixels : null }))) return;
    }
  }
}
