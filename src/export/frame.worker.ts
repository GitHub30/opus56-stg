import type { Delta } from './gif/delta.ts';
import { encodeFrame, type FrameData, type FrameSettings } from './gif/frame.ts';
import { Palette } from './gif/palette.ts';
import { deflate, filterRows } from './png.ts';

export type FrameJob =
  | { kind: 'gif'; delta: Delta; settings: FrameSettings }
  | { kind: 'webp'; delta: Delta; quality: number }
  | { kind: 'apng'; delta: Delta; step: number };

/** What a worker hands back: a GIF frame, or a picture that is already compressed, and whether it has holes. */
export type FrameResult = { gif: FrameData } | { data: Uint8Array<ArrayBuffer>; blend: boolean };

export type FrameTold = { palette: Uint8Array; exact: boolean };

let global: Palette | null = null;

/** With fewer changed pixels than this, holes cost less than drawing the unchanged ones again. */
const HOLES_BELOW = 0.3;

function withHoles({ colors, mask, changed }: Delta): boolean {
  if (!mask || changed >= colors.length * HOLES_BELOW) return false;
  for (let i = 0; i < colors.length; i++) if (mask[i] === 0) colors[i] = 0;
  return true;
}

async function run(job: FrameJob): Promise<FrameResult> {
  if (job.kind === 'gif') return { gif: encodeFrame(job.delta, job.settings, global) };
  const { delta } = job;
  const { width, height, colors } = delta;
  if (job.kind === 'webp') {
    const blend = withHoles(delta);
    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(colors.buffer), width, height), 0, 0);
    const blob = await canvas.convertToBlob({ type: 'image/webp', quality: job.quality });
    if (blob.type !== 'image/webp') throw new Error('This browser cannot make WebP files');
    return { data: new Uint8Array(await blob.arrayBuffer()), blend };
  }
  const bytes = new Uint8Array(colors.buffer);
  if (job.step > 1) {
    const table = Uint8Array.from({ length: 256 }, (_, v) => Math.min(255, Math.round(v / job.step) * job.step));
    for (let i = 0; i < bytes.length; i++) if ((i & 3) !== 3) bytes[i] = table[bytes[i]];
  }
  // In a PNG, unchanged pixels compress to almost nothing as holes, so they are always left out.
  const blend = delta.mask !== null;
  if (delta.mask) for (let i = 0; i < colors.length; i++) if (delta.mask[i] === 0) colors[i] = 0;
  return { data: await deflate(filterRows(bytes, width, height, 4)), blend };
}

addEventListener('message', async ({ data }: MessageEvent<{ id: number; job: FrameJob } | FrameTold>) => {
  if ('palette' in data) {
    global = new Palette(data.palette, data.exact, true);
    return;
  }
  try {
    const result = await run(data.job);
    postMessage({ id: data.id, result }, { transfer: [('gif' in result ? result.gif.image : result.data).buffer as ArrayBuffer] });
  } catch (error) {
    postMessage({ id: data.id, error: String(error) });
  }
});
