import { signal } from '@preact/signals';
import { canEncodeVideo } from 'mediabunny';
import { hold } from '../app/hold.ts';
import { prefs } from '../app/state.ts';
import type { Project } from '../editor/project.ts';
import type { HelperOrder } from './helper.ts';
import type { FormatId } from './limits.ts';
import { Staff } from './staff.ts';
import type { Attempt, Drawing, ExportProblem, ExportReply, ExportRequest, ExportSettings } from './types.ts';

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

/** Which way frames are drawn is found out by trying, unless someone who looks for a problem has set it by hand. */
function drawing(): Drawing {
  const wish = prefs.read('drawing');
  return wish === 'cpu' || wish === 'gpu' ? wish : 'auto';
}

/** One export, from the first attempt to the finished file. */
export class ExportRun {
  readonly attempts = signal<readonly Attempt[]>([]);
  readonly progress = signal<{ number: number; done: number }>({ number: 1, done: 0 });
  readonly outcome = signal<Outcome | null>(null);
  private readonly worker: Worker;
  private readonly staff = new Staff((news) => this.worker.postMessage(news));

  constructor(files: Blob[], project: Project, readonly settings: ExportSettings) {
    hold('export', true);
    this.worker = new Worker(new URL('./export.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = ({ data }: MessageEvent<ExportReply | HelperOrder>) => {
      if (data.type === 'progress') this.progress.value = data;
      else if (data.type === 'helper' || data.type === 'dismiss') this.staff.follow(data);
      else if (data.type === 'attempt') {
        this.attempts.value = [...this.attempts.peek(), data.attempt];
        this.progress.value = { number: data.attempt.number + 1, done: 0 };
      } else if (data.type === 'done') this.end({ ok: true, ...data });
      else this.end({ ok: false, problem: data.problem });
    };
    this.worker.onerror = (event) => {
      // Without a message when the script could not even be loaded.
      console.warn('The export stopped:', event.message);
      this.end({ ok: false, problem: 'broken' });
    };
    const workers = Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4) - 1));
    // Every one of these has a decoder and a canvas of its own.
    const drawers = mixesUpFrames() ? 1 : Math.min(workers, touch() ? 2 : 4);
    this.worker.postMessage({ type: 'start', files, project, settings, memory: spareMemory(), workers, drawers, drawing: drawing() } satisfies ExportRequest);
  }

  private end(outcome: Outcome) {
    this.cancel();
    hold('file', outcome.ok);
    this.outcome.value = outcome;
  }

  /** The file is somewhere safe. */
  saved() {
    hold('file', false);
  }

  /** Stops, or lets go of the file. */
  cancel() {
    hold('export', false);
    hold('file', false);
    this.worker.terminate();
    this.staff.dismiss();
  }
}

/**
 * WebKit on Linux gives workers that draw video frames at the same time each other's pictures. It converts them in one
 * place for all of them (seen in WebKitGTK 2.52). Safari has other code for this.
 */
function mixesUpFrames() {
  const { userAgent } = navigator;
  return userAgent.includes('AppleWebKit') && userAgent.includes('Linux') && !userAgent.includes('Chrom');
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
