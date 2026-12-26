import { type Delta, type Engine, type GifFrame, type GifSettings, loadEngine, type SharedPalette } from '../engine/index.ts';
import { serve } from './helper.ts';
import { deflate } from './png.ts';

export type FrameJob =
  | { kind: 'gif'; delta: Delta; settings: GifSettings }
  | { kind: 'webp'; delta: Delta; quality: number; padded: boolean }
  | { kind: 'apng'; delta: Delta; step: number };

/** What a worker hands back: a GIF frame, or a picture that is already compressed, and whether it has holes. */
export type FrameResult = { gif: GifFrame } | { data: Uint8Array<ArrayBuffer>; blend: boolean };

/** Comes before the first job. The palette only matters to GIFs. */
export type FrameTold = { kernel: WebAssembly.Module | null } | { palette: SharedPalette };

let loading!: Promise<Engine>;

/**
 * Unchanged pixels can be left out as holes or be drawn again. Below the first share of changed pixels holes are always
 * smaller, above the second one they never are. In between, a scrolled page takes a third less without them and a moved
 * window a third less with them, so both are tried.
 */
const HOLES_BELOW = 0.05;
const NO_HOLES_ABOVE = 0.9;

/** `padded` pictures have pixels at the edges that have to stay holes, because it is not known what is there. */
async function smaller(delta: Delta, padded: boolean, compress: (delta: Delta) => Promise<Uint8Array<ArrayBuffer>>): Promise<FrameResult> {
  const share = delta.changed / delta.colors.length;
  const holes = delta.mask && share < NO_HOLES_ABOVE ? await compress(delta) : null;
  if (holes && share < HOLES_BELOW) return { data: holes, blend: true };
  const filled = await compress({ ...delta, mask: null });
  return holes && holes.length < filled.length ? { data: holes, blend: true } : { data: filled, blend: padded };
}

async function webp({ colors, mask, width, height }: Delta, quality: number): Promise<Uint8Array<ArrayBuffer>> {
  const picture = mask ? colors.map((color, i) => (mask[i] ? color : 0)) : colors;
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(picture.buffer), width, height), 0, 0);
  const blob = await canvas.convertToBlob({ type: 'image/webp', quality });
  if (blob.type !== 'image/webp') throw new Error('This browser cannot make WebP files');
  return new Uint8Array(await blob.arrayBuffer());
}

async function run(job: FrameJob): Promise<FrameResult> {
  if (job.kind === 'webp') return smaller(job.delta, job.padded, (delta) => webp(delta, job.quality));
  const engine = await loading;
  if (job.kind === 'apng') return smaller(job.delta, false, (delta) => deflate(engine.png(delta, job.step)));
  // Drawn again with other colours to choose from, still parts of a GIF would begin to flicker. So they are always holes.
  return { gif: engine.gif(job.delta, job.settings) };
}

const reply = serve<{ id: number; job: FrameJob } | FrameTold, { id: number; result: FrameResult } | { id: number; error: string }>(async (data) => {
  if ('kernel' in data) {
    loading = loadEngine(data.kernel);
    return;
  }
  // Everything waits for the engine in line, so a palette is in place before the frames that were sent after it.
  if ('palette' in data) return (await loading).share(data.palette);
  try {
    const result = await run(data.job);
    reply({ id: data.id, result }, [('gif' in result ? result.gif.image : result.data).buffer]);
  } catch (error) {
    reply({ id: data.id, error: String(error) });
  }
});
