import { type Delta, type Engine, type GifFrame, type GifSettings, loadEngine, type SharedPalette } from '../engine/index.ts';
import { deflate } from './png.ts';

export type FrameJob =
  | { kind: 'gif'; delta: Delta; settings: GifSettings }
  | { kind: 'webp'; delta: Delta; quality: number }
  | { kind: 'apng'; delta: Delta; step: number };

/** What a worker hands back: a GIF frame, or a picture that is already compressed, and whether it has holes. */
export type FrameResult = { gif: GifFrame } | { data: Uint8Array<ArrayBuffer>; blend: boolean };

/** Comes before the first job. The palette only matters to GIFs. */
export type FrameTold = { kernel: WebAssembly.Module | null } | { palette: SharedPalette };

let loading!: Promise<Engine>;

/** With fewer changed pixels than this, holes cost less than drawing the unchanged ones again. */
const HOLES_BELOW = 0.3;

function withHoles({ colors, mask, changed }: Delta): boolean {
  if (!mask || changed >= colors.length * HOLES_BELOW) return false;
  for (let i = 0; i < colors.length; i++) if (mask[i] === 0) colors[i] = 0;
  return true;
}

async function run(job: FrameJob): Promise<FrameResult> {
  const { delta } = job;
  if (job.kind === 'webp') {
    const { width, height, colors } = delta;
    const blend = withHoles(delta);
    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(colors.buffer), width, height), 0, 0);
    const blob = await canvas.convertToBlob({ type: 'image/webp', quality: job.quality });
    if (blob.type !== 'image/webp') throw new Error('This browser cannot make WebP files');
    return { data: new Uint8Array(await blob.arrayBuffer()), blend };
  }
  const engine = await loading;
  if (job.kind === 'gif') return { gif: engine.gif(delta, job.settings) };
  // In a PNG, unchanged pixels compress to almost nothing as holes, so they are always left out.
  return { data: await deflate(engine.png(delta, job.step)), blend: delta.mask !== null };
}

addEventListener('message', async ({ data }: MessageEvent<{ id: number; job: FrameJob } | FrameTold>) => {
  if ('kernel' in data) {
    loading = loadEngine(data.kernel);
    return;
  }
  // Everything waits for the engine in line, so a palette is in place before the frames that were sent after it.
  if ('palette' in data) return (await loading).share(data.palette);
  try {
    const result = await run(data.job);
    postMessage({ id: data.id, result }, { transfer: [('gif' in result ? result.gif.image : result.data).buffer] });
  } catch (error) {
    postMessage({ id: data.id, error: String(error) });
  }
});
