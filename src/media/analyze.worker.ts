import { newProject, turnedSize, type Path, type Rect } from '../editor/project.ts';
import { renderFrame } from '../editor/render.ts';
import { type Grey, loadEngine } from '../engine/index.ts';
import { Novelty } from './novelty.ts';
import { type Frame, openMedia, type MediaFile } from './source.ts';
import { Tracker } from './track.ts';

export type AnalyzeRequest =
  | { type: 'open'; files: Blob[] }
  /** Small pictures for the timeline, and how much moves when. */
  | { type: 'survey'; id: number; thumbs: number; thumbHeight: number }
  /** Where some rectangles of the turned frame go. */
  | { type: 'track'; id: number; rects: Rect[]; span: Span; turns: 0 | 1 | 2 | 3; flip: boolean }
  | { type: 'stop'; id: number };

export type AnalyzeReply =
  | { type: 'thumb'; id: number; time: number; image: ImageBitmap }
  | { type: 'activity'; id: number; rate: number; values: Float32Array; complete: boolean }
  /** How far the search has come, 0..1. */
  | { type: 'following'; id: number; done: number }
  | { type: 'paths'; id: number; found: Found[] }
  | { type: 'failed'; id: number };

/** Source seconds. */
export interface Span {
  /** When the areas are where they are said to be. */
  time: number;
  from: number;
  to: number;
  /** How far to go on beyond both ends, as long as anything can still be seen there. */
  before: number;
  after: number;
}

/** What became of one area. */
export interface Found {
  path: Path;
  /** Share of the frames between `from` and `to` in which it was seen. */
  seen: number;
  /** The first and the last frame in which it was seen. */
  first: number;
  last: number;
}

const reply = (message: AnalyzeReply, transfer: Transferable[] = []) => postMessage(message, { transfer });

const loading = loadEngine();
let media: Promise<MediaFile>;
const stopped = new Set<number>();

/** Most frames looked at in one survey. A very long recording is sampled more thinly. */
const MOST_SAMPLES = 6000;

async function survey({ id, thumbs, thumbHeight }: Extract<AnalyzeRequest, { type: 'survey' }>) {
  const [engine, file] = await Promise.all([loading, media]);
  const rate = Math.min(10, Math.max(2, file.frameRate), MOST_SAMPLES / file.duration);
  const count = Math.max(1, Math.floor(file.duration * rate));
  const times = Array.from({ length: count }, (_, i) => i / rate);
  const width = 160;
  const height = Math.max(8, Math.round((width * file.height) / file.width));
  const look = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true, alpha: false })!;
  look.imageSmoothingQuality = 'medium';
  const thumbWidth = Math.max(1, Math.round((thumbHeight * file.width) / file.height));

  const values = new Float32Array(count);
  const novelty = new Novelty((a, b) => engine.change(a, b), rate);
  let index = 0;
  let nextThumb = 0;
  let reported = performance.now();
  try {
    for await (const frame of file.framesAt(times)) {
      if (stopped.has(id)) return void frame?.close();
      if (frame) {
        frame.draw(look, width, height);
        values[index] = novelty.next(engine.grey(look.getImageData(0, 0, width, height).data, width, height));
        if (index >= nextThumb) {
          const thumb = new OffscreenCanvas(thumbWidth, thumbHeight);
          const context = thumb.getContext('2d')!;
          context.imageSmoothingQuality = 'high';
          frame.draw(context, thumbWidth, thumbHeight);
          const image = thumb.transferToImageBitmap();
          reply({ type: 'thumb', id, time: times[index], image }, [image]);
          nextThumb += count / thumbs;
        }
        frame.close();
      }
      index++;
      if (performance.now() - reported > 700) {
        reported = performance.now();
        reply({ type: 'activity', id, rate, values: values.slice(0, index), complete: false });
      }
    }
  } catch (error) {
    console.warn('Only the beginning could be looked at:', error);
    // Nobody should cut a part because nothing is known about it.
    values.fill(255, index);
  }
  reply({ type: 'activity', id, rate, values, complete: true });
}

/** Longer side of the pictures that are searched. */
const TRACK_SIZE = 480;
/** Most bytes of footage that are held in memory on the way back. */
const HELD = 48e6;
/** Seconds without a trace of any of them after which the search ends, once it is beyond the time that was asked for. */
const GIVE_UP = 0.5;

/** One area on its way through the frames. */
class Trail {
  readonly points: { t: number; dx: number; dy: number }[] = [];
  first: number;
  last: number;
  private seen = 0;
  private looked = 0;

  constructor(private tracker: Tracker, private readonly start: { x: number; y: number }, private readonly picture: { width: number; height: number }, private readonly span: Span, time: number) {
    this.first = this.last = time;
  }

  turnAround(tracker: Tracker) {
    this.tracker = tracker;
  }

  next(grey: Grey, t: number) {
    const at = this.tracker.next(grey);
    this.points.push({ t, dx: (at.x - this.start.x) / this.picture.width, dy: (at.y - this.start.y) / this.picture.height });
    const asked = t >= this.span.from && t <= this.span.to;
    if (asked) this.looked++;
    if (!at.seen) return;
    if (asked) this.seen++;
    this.first = Math.min(this.first, t);
    this.last = Math.max(this.last, t);
  }

  /** Points between two at the same place carry no information. */
  found(): Found {
    const { points, first, last } = this;
    points.sort((a, b) => a.t - b.t);
    const useful = points.filter((p, i) => {
      const [before, after] = [points[i - 1], points[i + 1]];
      return !before || !after || before.dx !== p.dx || before.dy !== p.dy || after.dx !== p.dx || after.dy !== p.dy;
    });
    return { path: { t: useful.map((p) => p.t), dx: useful.map((p) => p.dx), dy: useful.map((p) => p.dy) }, seen: this.looked ? this.seen / this.looked : 1, first, last };
  }
}

/**
 * Every single frame is looked at. With fewer, something hidden would show for a moment whenever the page jumps between
 * two looks.
 */
async function track({ id, rects, span, turns, flip }: Extract<AnalyzeRequest, { type: 'track' }>) {
  const [engine, file] = await Promise.all([loading, media]);
  const project = { ...newProject(file.duration), turns, flip };
  const turned = turnedSize(project, file.width, file.height);
  const scale = Math.min(1, TRACK_SIZE / Math.max(turned.width, turned.height));
  const width = Math.round(turned.width * scale);
  const height = Math.round(turned.height * scale);
  const context = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true, alpha: false })!;
  const look = (frame: Frame): Grey => {
    renderFrame(context, frame, project, file);
    return engine.grey(context.getImageData(0, 0, width, height).data, width, height);
  };

  // The patch needs some surroundings to be recognisable, at least when the marked area is small.
  const margin = Math.round(Math.min(width, height) * 0.02);
  const patches = rects.map((rect) => {
    const x = Math.min(width - 4, Math.max(0, Math.round(rect.x * width) - margin));
    const y = Math.min(height - 4, Math.max(0, Math.round(rect.y * height) - margin));
    return {
      x, y,
      width: Math.max(4, Math.min(width, Math.round((rect.x + rect.w) * width) + margin) - x),
      height: Math.max(4, Math.min(height, Math.round((rect.y + rect.h) * height) + margin) - y),
    };
  });
  let trails: Trail[] = [];
  let reported = 0;
  const report = (t: number) => {
    const now = performance.now();
    if (now - reported < 100) return;
    reported = now;
    const { time, from, to } = span;
    const done = t >= time ? (t - time) / (to - from) : (to - time + (time - t)) / (to - from);
    reply({ type: 'following', id, done: Math.min(1, done) });
  };

  let first: Grey | null = null;
  let firstTime = span.time;
  for await (const frame of file.frames(span.time, Math.max(span.to, span.after))) {
    const t = frame.time;
    if (first && t > span.to && t > Math.max(...trails.map((trail) => trail.last)) + GIVE_UP) {
      frame.close();
      break;
    }
    const grey = look(frame);
    frame.close();
    if (stopped.has(id)) return;
    if (!first) {
      first = grey;
      firstTime = t;
      trails = patches.map((patch) => new Trail(new Tracker(engine, grey, patch), patch, { width, height }, span, t));
    }
    for (const trail of trails) trail.next(grey, t);
    report(t);
  }
  if (!first) throw new Error('There is no frame at that moment');

  // Frames only decode forwards, so the way back is read in short stretches, each turned around in memory.
  for (const [i, trail] of trails.entries()) trail.turnAround(new Tracker(engine, first, patches[i]));
  const stretch = Math.max(0.5, HELD / (width * height) / Math.max(1, file.frameRate));
  const earliest = Math.max(0, Math.min(span.from, span.before));
  for (let end = firstTime; end > earliest + 1e-4;) {
    // What lies beyond the time that was asked for is often not needed, so it is read in small steps.
    const start = Math.max(earliest, end > span.from + 1e-4 ? Math.max(span.from, end - stretch) : end - GIVE_UP);
    const held: { grey: Grey; t: number }[] = [];
    for await (const frame of file.frames(start, end)) {
      // The first one may have started before this stretch, and belongs to the next one then.
      const early = frame.time < start && frame.time > earliest;
      if (!early && frame.time < end - 1e-4) held.push({ grey: look(frame), t: frame.time });
      frame.close();
      if (stopped.has(id)) return;
    }
    for (const { grey, t } of held.reverse()) {
      for (const trail of trails) trail.next(grey, t);
      report(t);
    }
    end = start;
    if (end <= span.from && end < Math.min(...trails.map((trail) => trail.first)) - GIVE_UP) break;
  }
  reply({ type: 'paths', id, found: trails.map((trail) => trail.found()) });
}

addEventListener('message', ({ data }: MessageEvent<AnalyzeRequest>) => {
  if (data.type === 'open') {
    media = openMedia(data.files);
    media.catch(() => undefined);
  } else if (data.type === 'stop') stopped.add(data.id);
  else
    (data.type === 'survey' ? survey(data) : track(data)).catch((error: unknown) => {
      console.warn(error);
      reply({ type: 'failed', id: data.id });
    });
});
