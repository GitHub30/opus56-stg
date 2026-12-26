import { computed, signal } from '@preact/signals';
import type { AnalyzeReply, AnalyzeRequest, Found, Span } from '../media/analyze.worker.ts';
import type { Project, Rect } from './project.ts';
import type { Document } from './store.ts';
import { idleRanges, type Segments } from './timeline.ts';

export type { Found, Span };

/** What a worker finds out about the footage in the background: pictures for the timeline, and where nothing happens. */
export interface Thumb {
  time: number;
  image: ImageBitmap;
}
export const thumbs = signal<readonly Thumb[]>([]);
export const activity = signal<{ rate: number; values: Float32Array; complete: boolean } | null>(null);

const THUMB_HEIGHT = 96;
const MOST_THUMBS = 120;

let worker: Worker | null = null;
let nextId = 1;
const searches = new Map<number, { progress: (done: number) => void; resolve: (result: Found[] | null) => void }>();

const ask = (message: AnalyzeRequest) => worker?.postMessage(message);

const giveUp = () => {
  for (const { resolve } of searches.values()) resolve(null);
  searches.clear();
};

export function startAnalysis(document: Document, again = false) {
  const { files, media } = document;
  stopAnalysis();
  const mine = new Worker(new URL('../media/analyze.worker.ts', import.meta.url), { type: 'module' });
  worker = mine;
  mine.onmessage = ({ data }: MessageEvent<AnalyzeReply>) => {
    if (worker !== mine) return;
    if (data.type === 'thumb') thumbs.value = [...thumbs.peek(), { time: data.time, image: data.image }];
    else if (data.type === 'activity') activity.value = data;
    else if (data.type === 'following') searches.get(data.id)?.progress(data.done);
    else {
      searches.get(data.id)?.resolve(data.type === 'paths' ? data.found : null);
      searches.delete(data.id);
    }
  };
  // Its script could not be loaded, or it ran into something nobody thought of.
  mine.onerror = (event) => {
    event.preventDefault();
    if (worker !== mine) return;
    console.warn('The footage is not looked at:', event.message);
    if (!again) startAnalysis(document, true);
    else stopAnalysis();
  };
  ask({ type: 'open', files });
  ask({ type: 'survey', id: nextId++, thumbs: Math.min(MOST_THUMBS, Math.max(16, Math.ceil(media.duration * 4))), thumbHeight: THUMB_HEIGHT });
}

export function stopAnalysis() {
  worker?.terminate();
  worker = null;
  for (const { image } of thumbs.peek()) image.close();
  thumbs.value = [];
  activity.value = null;
  giveUp();
  fastening.value = null;
}

/**
 * Areas are being fastened to what is under them, those of one overlay or of many. An export has to wait for that, or
 * something private could show.
 */
export const fastening = signal<{ id: string | null; done: number; stop: () => void } | null>(null);

/**
 * Finds out where the contents of some areas go, all seen at the same moment. Null when it was stopped or could not be
 * done.
 */
export function follow(project: Project, rects: readonly Rect[], span: Span, progress: (done: number) => void, signal: AbortSignal): Promise<Found[] | null> {
  const id = nextId++;
  return new Promise((resolve) => {
    if (!worker || signal.aborted) return resolve(null);
    searches.set(id, { progress, resolve });
    signal.addEventListener('abort', () => {
      ask({ type: 'stop', id });
      searches.delete(id);
      resolve(null);
    });
    ask({ type: 'track', id, rects: rects.map(({ x, y, w, h }) => ({ x, y, w, h })), span, turns: project.turns, flip: project.flip });
  });
}

/** What counts as nothing happening. */
export type Stillness = 'frozen' | 'small';
export const stillness = signal<Stillness>('frozen');
export const idleMinimum = signal(1);
// Measured in levels of brightness within a small tile. Small letters that are typed on a large screen are above the
// first, a pointer that crosses the screen stays below the second. A blinking caret does not count at all, see Novelty.
const THRESHOLD: Record<Stillness, number> = { frozen: 0.7, small: 14 };
/** Stillness that stays in place before each removed part, so the result does not feel rushed. */
const BREATH = 0.35;

export const idle = computed(() => {
  const found = activity.value;
  if (!found?.complete) return null;
  return idleRanges(found.values, found.rate, THRESHOLD[stillness.value], idleMinimum.value + BREATH, BREATH);
});

/** How much of these ranges is not cut or sped up yet. */
export function untouched(segments: Segments, ranges: readonly { start: number; end: number }[]): number {
  let sum = 0;
  for (const s of segments)
    if (!s.cut && s.speed === 1) for (const r of ranges) sum += Math.max(0, Math.min(s.end, r.end) - Math.max(s.start, r.start));
  return sum;
}
