import type { Project } from '../editor/project.ts';
import { type Change, weigh } from '../engine/types.ts';
import type { DrawOrder, DrawReply } from './draw.worker.ts';
import type { Size } from './frames.ts';
import type { Stretch } from './stretches.ts';
import type { Drawing } from './types.ts';

export interface Drawn {
  change: Change | null;
  /** The change is a whole picture, which does not build on the one before. */
  whole: boolean;
}

/** A stretch and the worker that draws it. */
interface Work extends Stretch {
  readonly id: number;
  worker: Worker;
  /** Frames that have arrived, those already used included. */
  received: number;
  readonly ready: Drawn[];
  failures: number;
  error: Error | null;
  wake: (() => void) | null;
}

/** Below this many pixels in all, trying the graphics card takes longer than it could save. */
const WORTH_TRYING = 250e6;

/** Decoders give up now and then, for instance when a graphics driver restarts. A new one gets another go. */
const TRIES = 2;

/** Workers that decode and draw the result, each a different stretch of it. The frames come out in order. */
export class Drawers {
  private readonly all = new Set<Worker>();
  /** Workers whose script could not be loaded. They say so once, which may be before there is anything to draw. */
  private readonly dead = new WeakMap<Worker, string>();
  private readonly idle: Worker[];
  private next = 1;
  /** Settled once, because graphics cards and processors do not draw exactly the same colours. */
  private gpu: Promise<boolean> | null;

  constructor(
    private readonly files: Blob[],
    private readonly project: Project,
    private readonly kernel: WebAssembly.Module | null,
    readonly count: number,
    drawing: Drawing,
  ) {
    this.gpu = drawing === 'auto' ? null : Promise.resolve(drawing === 'gpu');
    this.idle = Array.from({ length: count }, () => this.create());
  }

  private create(): Worker {
    const worker = new Worker(new URL('./draw.worker.ts', import.meta.url), { type: 'module' });
    this.all.add(worker);
    worker.addEventListener('error', (event) => {
      event.preventDefault();
      this.dead.set(worker, event.message || 'A worker stopped');
    });
    worker.postMessage({ type: 'open', files: this.files, project: this.project, kernel: this.kernel } satisfies DrawOrder);
    return worker;
  }

  private tryGpu(size: Size, fps: number): Promise<boolean> {
    const id = this.next++;
    const [worker] = this.idle;
    if (this.dead.has(worker)) return Promise.resolve(false);
    return new Promise((resolve) => {
      worker.onmessage = ({ data }: MessageEvent<DrawReply>) => {
        if (data.id === id && 'gpu' in data) resolve(data.gpu);
      };
      worker.onerror = () => resolve(false);
      worker.postMessage({ type: 'try', id, size, fps } satisfies DrawOrder);
    });
  }

  /** @param memory bytes that finished frames may take up while they wait */
  async *draw(size: Size, fps: number, plan: readonly Stretch[], memory: number): AsyncGenerator<Drawn, void, unknown> {
    const frames = plan[plan.length - 1].to;
    if (!this.gpu && 'gpu' in navigator && size.width * size.height * frames > WORTH_TRYING) this.gpu = this.tryGpu(size, fps);
    let gpu = (await this.gpu) ?? false;
    const works: Work[] = [];
    const tell = (work: Work, order: DrawOrder) => work.worker.postMessage(order);

    const order = (work: Work) => {
      work.worker.onmessage = ({ data }: MessageEvent<DrawReply>) => {
        // Something may be left over from an attempt that was given up.
        if (data.id !== work.id || 'gpu' in data) return;
        if ('error' in data) return failed(work, data.error);
        work.ready.push(data);
        if (++work.received === work.to - work.from) start(work.worker);
        work.wake?.();
      };
      work.worker.onerror = () => failed(work, this.dead.get(work.worker)!);
      if (this.dead.has(work.worker)) return failed(work, this.dead.get(work.worker)!);
      tell(work, { type: 'draw', id: work.id, size, fps, gpu, ahead: memory / this.count, from: work.from + work.received, to: work.to });
    };

    const start = (worker: Worker) => {
      if (works.length === plan.length) return void this.idle.push(worker);
      const work: Work = { ...plan[works.length], id: this.next++, worker, received: 0, ready: [], failures: 0, error: null, wake: null };
      works.push(work);
      order(work);
    };

    const failed = (work: Work, message: string) => {
      work.worker.terminate();
      this.all.delete(work.worker);
      work.worker = this.create();
      if (gpu) {
        gpu = false;
        this.gpu = Promise.resolve(false);
      }
      if (++work.failures < TRIES) {
        console.warn('Drawing again after a failure:', message);
        order(work);
      } else work.error = new Error(message);
      work.wake?.();
    };

    for (const worker of this.idle.splice(0)) start(worker);
    try {
      for (let i = 0; i < plan.length; i++) {
        // Stretches are started in order, so this one is under way at the latest since the one before was finished.
        const work = works[i];
        for (let taken = work.from; taken < work.to; taken++) {
          while (work.ready.length === 0) {
            if (work.error) throw work.error;
            await new Promise<void>((resolve) => (work.wake = resolve));
          }
          const drawn = work.ready.shift()!;
          const bytes = weigh(drawn.change);
          if (bytes > 0) tell(work, { type: 'taken', id: work.id, bytes });
          yield drawn;
        }
      }
    } finally {
      for (const work of works)
        if (work.received < work.to - work.from) {
          work.worker.onmessage = work.worker.onerror = null;
          tell(work, { type: 'drop', before: this.next });
          this.idle.push(work.worker);
        }
    }
  }

  close() {
    for (const worker of this.all) worker.terminate();
  }
}
