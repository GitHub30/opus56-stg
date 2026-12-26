import type { Project } from '../editor/project.ts';
import { renderFrame } from '../editor/render.ts';
import { outputFrames } from '../editor/timeline.ts';
import { type Change, type Engine, loadEngine } from '../engine/index.ts';
import { weigh } from '../engine/types.ts';
import { type Frame, type MediaFile, openMedia } from '../media/source.ts';
import { drawFrames, type Size } from './frames.ts';
import { gpuPainter, type Painter, plainPainter } from './painter.ts';
import type { Stretch } from './stretches.ts';

export type DrawOrder =
  | { type: 'open'; files: Blob[]; project: Project; kernel: WebAssembly.Module | null }
  /** Finds out whether the graphics card would be faster. */
  | { type: 'try'; id: number; size: Size; fps: number }
  /** `ahead` is how many bytes may be on their way or waiting before the drawing pauses. */
  | ({ type: 'draw'; id: number; size: Size; fps: number; ahead: number; gpu: boolean } & Stretch)
  | { type: 'taken'; id: number; bytes: number }
  /** Orders with lower numbers are no longer wanted. */
  | { type: 'drop'; before: number };

export type DrawReply =
  | { id: number; gpu: boolean }
  /** What changed since the frame before. The first one of every order is a whole picture. */
  | { id: number; change: Change | null; whole: boolean }
  | { id: number; error: string };

let ready!: Promise<[Engine, MediaFile]>;
let project!: Project;
let turn: Promise<void> = Promise.resolve();
/** The order being worked on, and how many bytes of it have not been taken yet. */
let current = 0;
let waiting = 0;
let dropped = 0;
let wake: (() => void) | null = null;
let painter: { size: Size; gpu: boolean; is: Painter } | null = null;

const reply = (message: DrawReply, transfer: Transferable[] = []) => postMessage(message, { transfer });

/** Lets messages in. Frames that are already decoded would otherwise be drawn without a break. */
const channel = new MessageChannel();
let breath: (() => void) | null = null;
channel.port1.onmessage = () => breath?.();
const breathe = () =>
  new Promise<void>((resolve) => {
    breath = resolve;
    channel.port2.postMessage(null);
  });

async function painterFor(engine: Engine, size: Size, gpu: boolean): Promise<Painter> {
  if (painter && painter.gpu === gpu && painter.size.width === size.width && painter.size.height === size.height) return painter.is;
  painter?.is.close();
  painter = null;
  const is = gpu ? await gpuPainter(engine, size, true) : plainPainter(engine, size);
  if (!is) throw new Error('There is no graphics card to draw with');
  painter = { size, gpu, is };
  return is;
}

async function draw({ id, size, fps, from, to, ahead, gpu }: Extract<DrawOrder, { type: 'draw' }>) {
  const [engine, media] = await ready;
  if (id < dropped) return;
  current = id;
  waiting = 0;
  const { context, room, changes } = await painterFor(engine, size, gpu);
  let whole = true;
  let breathed = performance.now();
  let failure: { error: unknown } | null = null;
  let sending: Promise<void> = Promise.resolve();
  const send = (change: Change | null, whole: boolean) => {
    waiting += weigh(change);
    reply({ id, change, whole }, change ? [change.colors.buffer, ...(change.bits ? [change.bits.buffer] : [])] : []);
  };
  try {
    await drawFrames(media, project, fps, context, async ({ same }) => {
      const all = whole;
      whole = false;
      if (!same) await room();
      const change = same ? null : changes(all);
      sending = sending.then(async () => send(await change, all));
      sending.catch((error: unknown) => (failure ??= { error }));
      if (performance.now() - breathed > 12) {
        await breathe();
        breathed = performance.now();
      }
      while (waiting > ahead && id >= dropped) await new Promise<void>((resolve) => (wake = resolve));
      return id >= dropped && !failure;
    }, { from, to });
  } finally {
    // The next order starts with a clean slate.
    await sending.catch(() => {});
  }
  if (failure) throw (failure as { error: unknown }).error;
}

/** Pictures used to compare speeds. Decoders lend out only so many at once. */
const SAMPLES = 4;
const ROUNDS = 4;
/** The graphics card has to be clearly faster, since processors share the work among several cores. */
const FASTER = 0.6;

/** Draws a few pictures both ways and compares not only the time but also the result. */
async function gpuIsFaster({ size, fps }: Extract<DrawOrder, { type: 'try' }>): Promise<boolean> {
  const [engine, media] = await ready;
  const { width, height } = size;
  const rival = await gpuPainter(engine, size, false);
  if (!rival) return false;
  const plain = await painterFor(engine, size, false);
  const frames: Frame[] = [];
  try {
    const start = outputFrames(project.segments, fps)[0].source;
    for await (const frame of media.frames(start)) if (frames.push(frame) === SAMPLES) break;
    const time = async (painter: Painter, most: number): Promise<number> => {
      const began = performance.now();
      let from = 0;
      let last: unknown;
      for (let round = 0; round < ROUNDS; round++) {
        // The first round warms everything up.
        if (round === 1) {
          await last;
          from = performance.now();
        }
        for (const [i, frame] of frames.entries()) {
          await painter.room();
          if (performance.now() - began > most) return Infinity;
          renderFrame(painter.context, frame, project, media, { time: frame.time });
          last = painter.changes(round + i === 0);
        }
      }
      await last;
      return performance.now() - from;
    };
    const slow = await time(plain, Infinity);
    // A slow one is not given the time to prove how slow it is.
    const fast = await time(rival, slow + 200);
    if (fast >= slow * FASTER) return false;
    const look = ({ context }: Painter) => context.getImageData(0, 0, width, height).data;
    // Both canvases have to show the same picture, and what came back in tiles has to be what is on the canvas.
    const whole = await rival.changes(true);
    const [a, b, c] = [look(plain), look(rival), new Uint8Array(whole!.colors.buffer)];
    let [apart, wrong] = [0, 0];
    for (let i = 0; i < a.length; i++) {
      apart += Math.abs(a[i] - b[i]);
      wrong = Math.max(wrong, Math.abs(b[i] - c[i]));
    }
    return apart / a.length < 3 && wrong <= 1;
  } finally {
    for (const frame of frames) frame.close();
    rival.close();
  }
}

addEventListener('message', ({ data }: MessageEvent<DrawOrder>) => {
  if (data.type === 'open') {
    ({ project } = data);
    ready = Promise.all([loadEngine(data.kernel), openMedia(data.files)]);
    // Whoever draws first reports the problem.
    ready.catch(() => undefined);
  } else if (data.type === 'draw') {
    turn = turn.then(() => draw(data)).catch((error: unknown) => reply({ id: data.id, error: String(error) }));
  } else if (data.type === 'try') {
    turn = turn.then(() => gpuIsFaster(data)).then((gpu) => reply({ id: data.id, gpu }), () => reply({ id: data.id, gpu: false }));
  } else {
    if (data.type === 'drop') dropped = data.before;
    else if (data.id === current) waiting -= data.bytes;
    wake?.();
  }
});
