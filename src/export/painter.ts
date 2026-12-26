import type { Change, Engine } from '../engine/types.ts';
import type { Size } from './frames.ts';
import { Watcher } from './gpu.ts';

/** Differences up to this are not worth passing on. The finest quality setting ignores more than that. */
const TOLERANCE = 1;

/** A canvas that tells what changed since it was last looked at. */
export interface Painter {
  readonly context: OffscreenCanvasRenderingContext2D;
  /** Waits until there is room for another picture. */
  room(): Promise<void>;
  /** What is new on the canvas, or all of it. The canvas can be used again at once. Answers come in order. */
  changes(all: boolean): Change | null | Promise<Change | null>;
  close(): void;
}

/** Draws and compares on the processor. */
export function plainPainter(engine: Engine, { width, height }: Size): Painter {
  const context = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true, alpha: false })!;
  let screen = engine.screen(width, height, TOLERANCE);
  return {
    context,
    room: async () => {},
    changes: (all) => {
      if (all) {
        screen.free();
        screen = engine.screen(width, height, TOLERANCE);
      }
      return screen.draw(new Uint32Array(context.getImageData(0, 0, width, height).data.buffer));
    },
    close: () => screen.free(),
  };
}

/** Draws and compares on the graphics card. Only the parts that changed come back from there. */
export async function gpuPainter(engine: Engine, size: Size, insist: boolean): Promise<Painter | null> {
  const watcher = await Watcher.create(size, TOLERANCE, insist);
  if (!watcher) return null;
  const { width, height } = size;
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d', { alpha: false })!;
  let screen = engine.screen(width, height, TOLERANCE);
  let before: Promise<unknown> = Promise.resolve();
  return {
    context,
    room: () => watcher.room(),
    changes: (all) => {
      const looking = watcher.look(canvas, all);
      const change = before.then(async () => {
        const { done, ...tiles } = await looking;
        try {
          if (all) {
            screen.free();
            screen = engine.screen(width, height, TOLERANCE);
          }
          return screen.drawTiles(tiles);
        } finally {
          done();
        }
      });
      before = change.catch(() => {});
      return change;
    },
    close: () => {
      void before.then(() => screen.free());
      watcher.close();
    },
  };
}
