import { computed, signal } from '@preact/signals';
import type { AnalyzeReply, AnalyzeRequest } from '../media/analyze.worker.ts';
import type { Path, Project, Rect } from './project.ts';
import { type Document } from './store.ts';
import { idleRanges, type Segments } from './timeline.ts';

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
const following = new Map<number, { progress: (done: number) => void; resolve: (result: { path: Path; seen: number } | null) => void }>();

const ask = (message: AnalyzeRequest) => worker?.postMessage(message);

export function startAnalysis({ files, media }: Document) {
  stopAnalysis();
  const mine = new Worker(new URL('../media/analyze.worker.ts', import.meta.url), { type: 'module' });
  worker = mine;
  mine.onmessage = ({ data }: MessageEvent<AnalyzeReply>) => {
    if (worker !== mine) return;
    if (data.type === 'thumb') thumbs.value = [...thumbs.peek(), { time: data.time, image: data.image }];
    else if (data.type === 'activity') activity.value = data;
    else if (data.type === 'following') following.get(data.id)?.progress(data.done);
    else {
      following.get(data.id)?.resolve(data.type === 'path' ? data : null);
      following.delete(data.id);
    }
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
  for (const { resolve } of following.values()) resolve(null);
  following.clear();
}

/** Finds out where the content of an area goes. Null when it was stopped or could not be done. */
export function follow(
  project: Project, rect: Rect, time: number, from: number, to: number, progress: (done: number) => void, signal: AbortSignal,
): Promise<{ path: Path; seen: number } | null> {
  const id = nextId++;
  return new Promise((resolve) => {
    if (!worker) return resolve(null);
    following.set(id, { progress, resolve });
    signal.addEventListener('abort', () => {
      ask({ type: 'stop', id });
      following.delete(id);
      resolve(null);
    });
    const { x, y, w, h } = rect;
    ask({ type: 'track', id, rect: { x, y, w, h }, time, from, to, turns: project.turns, flip: project.flip });
  });
}

/** What counts as nothing happening. */
export type Stillness = 'frozen' | 'pointer';
export const stillness = signal<Stillness>('frozen');
export const idleMinimum = signal(1);
// Measured in levels of brightness within a small tile: a blinking caret stays below the first, a pointer that crosses
// the screen stays below the second.
const THRESHOLD: Record<Stillness, number> = { frozen: 2, pointer: 14 };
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
