import { signal } from '@preact/signals';
import { canEncodeVideo } from 'mediabunny';
import type { Project } from '../editor/project.ts';
import type { FormatId } from './limits.ts';
import type { Attempt, ExportProblem, ExportReply, ExportRequest, ExportSettings } from './types.ts';

export type Outcome =
  | { ok: true; blob: Blob; result: Attempt; frames: number; duration: number; note: 'opus-in-mp4' | null }
  | { ok: false; problem: ExportProblem };

const MIB = 1024 * 1024;
const touch = () => matchMedia('(hover: none)').matches;

/** Memory for frames that are kept between attempts. Phones close pages that take too much. */
function spareMemory(): number {
  const { deviceMemory = 4 } = navigator as Navigator & { deviceMemory?: number };
  return Math.min(touch() ? 96 : 384, deviceMemory * 48) * MIB;
}

/** One export, from the first attempt to the finished file. */
export class ExportRun {
  readonly attempts = signal<readonly Attempt[]>([]);
  readonly progress = signal<{ number: number; done: number }>({ number: 1, done: 0 });
  readonly outcome = signal<Outcome | null>(null);
  private readonly worker: Worker;

  constructor(files: Blob[], project: Project, readonly settings: ExportSettings) {
    this.worker = new Worker(new URL('./export.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = ({ data }: MessageEvent<ExportReply>) => {
      if (data.type === 'progress') this.progress.value = data;
      else if (data.type === 'attempt') {
        this.attempts.value = [...this.attempts.peek(), data.attempt];
        this.progress.value = { number: data.attempt.number + 1, done: 0 };
      } else if (data.type === 'done') this.end({ ok: true, ...data });
      else this.end({ ok: false, problem: data.problem });
    };
    this.worker.onerror = (event) => {
      console.warn(event.message);
      this.end({ ok: false, problem: 'broken' });
    };
    const workers = Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4) - 1));
    this.worker.postMessage({ type: 'start', files, project, settings, memory: spareMemory(), workers } satisfies ExportRequest);
  }

  private end(outcome: Outcome) {
    this.worker.terminate();
    this.outcome.value = outcome;
  }

  cancel() {
    this.worker.terminate();
  }
}

/** The formats this browser can make. */
export async function makeable(): Promise<ReadonlySet<FormatId>> {
  const size = { width: 1280, height: 720 };
  const webp = async () => {
    // Browsers that cannot make WebP files hand back a PNG instead.
    const canvas = new OffscreenCanvas(1, 1);
    canvas.getContext('2d');
    return (await canvas.convertToBlob({ type: 'image/webp' })).type === 'image/webp';
  };
  const [avc, vp9, av1, vp8, hasWebp] = await Promise.all([
    canEncodeVideo('avc', size), canEncodeVideo('vp9', size), canEncodeVideo('av1', size), canEncodeVideo('vp8', size), webp().catch(() => false),
  ]);
  const formats: FormatId[] = ['gif', 'apng'];
  if (avc) formats.push('mp4');
  if (vp9 || av1 || vp8) formats.push('webm');
  if (hasWebp) formats.push('webp');
  return new Set(formats);
}
