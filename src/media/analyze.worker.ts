import { newProject, turnedSize, type Path, type Rect } from '../editor/project.ts';
import { renderFrame } from '../editor/render.ts';
import { type Frame, openMedia, type MediaFile } from './source.ts';
import { toGrey, Tracker, type Grey } from './track.ts';

export type AnalyzeRequest =
  | { type: 'open'; files: Blob[] }
  /** Small pictures for the timeline, and how much moves when. */
  | { type: 'survey'; id: number; thumbs: number; thumbHeight: number }
  /** Where a rectangle of the turned frame goes between two moments. */
  | { type: 'track'; id: number; rect: Rect; time: number; from: number; to: number; turns: 0 | 1 | 2 | 3; flip: boolean }
  | { type: 'stop'; id: number };

export type AnalyzeReply =
  | { type: 'thumb'; id: number; time: number; image: ImageBitmap }
  | { type: 'activity'; id: number; rate: number; values: Float32Array; complete: boolean }
  /** How far the search has come, 0..1. */
  | { type: 'following'; id: number; done: number }
  /** `seen` is the share of frames in which it was found. */
  | { type: 'path'; id: number; path: Path; seen: number }
  | { type: 'failed'; id: number };

const reply = (message: AnalyzeReply, transfer: Transferable[] = []) => postMessage(message, { transfer });

let media: Promise<MediaFile>;
const stopped = new Set<number>();

/** Most frames looked at in one survey. A very long recording is sampled more thinly. */
const MOST_SAMPLES = 6000;
const TILE = 8;

/** The strongest change in any small tile. An average over the frame would miss a blinking cursor. */
function change(a: Grey, b: Grey): number {
  let most = 0;
  for (let y = 0; y + TILE <= a.height; y += TILE)
    for (let x = 0; x + TILE <= a.width; x += TILE) {
      let sum = 0;
      for (let row = 0; row < TILE; row++) {
        const p = (y + row) * a.width + x;
        for (let i = 0; i < TILE; i++) sum += Math.abs(a.data[p + i] - b.data[p + i]);
      }
      if (sum > most) most = sum;
    }
  return most / (TILE * TILE);
}

async function survey({ id, thumbs, thumbHeight }: Extract<AnalyzeRequest, { type: 'survey' }>) {
  const file = await media;
  const rate = Math.min(10, Math.max(2, file.frameRate), MOST_SAMPLES / file.duration);
  const count = Math.max(1, Math.floor(file.duration * rate));
  const times = Array.from({ length: count }, (_, i) => i / rate);
  const width = 160;
  const height = Math.max(TILE, Math.round((width * file.height) / file.width));
  const look = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true, alpha: false })!;
  look.imageSmoothingQuality = 'medium';
  const thumbWidth = Math.max(1, Math.round((thumbHeight * file.width) / file.height));

  const values = new Float32Array(count);
  let before: Grey | null = null;
  let index = 0;
  let nextThumb = 0;
  let reported = performance.now();
  for await (const frame of file.framesAt(times)) {
    if (stopped.has(id)) return void frame?.close();
    if (frame) {
      frame.draw(look, width, height);
      const grey = toGrey(look.getImageData(0, 0, width, height).data, width, height);
      if (before) values[index] = change(before, grey);
      before = grey;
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
  reply({ type: 'activity', id, rate, values, complete: true });
}

/** Longer side of the pictures that are searched. */
const TRACK_SIZE = 480;
/** Seconds of footage that are held in memory at once on the way back. */
const STRETCH = 1.2;

/**
 * Every single frame is looked at. With fewer, something hidden would show for a moment whenever the page jumps between
 * two looks.
 */
async function track({ id, rect, time, from, to, turns, flip }: Extract<AnalyzeRequest, { type: 'track' }>) {
  const file = await media;
  const project = { ...newProject(file.duration), turns, flip };
  const turned = turnedSize(project, file.width, file.height);
  const scale = Math.min(1, TRACK_SIZE / Math.max(turned.width, turned.height));
  const width = Math.round(turned.width * scale);
  const height = Math.round(turned.height * scale);
  const context = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true, alpha: false })!;
  const look = (frame: Frame): Grey => {
    renderFrame(context, frame, project, file);
    return toGrey(context.getImageData(0, 0, width, height).data, width, height);
  };

  // The patch needs some surroundings to be recognisable, at least when the marked area is small.
  const margin = Math.round(Math.min(width, height) * 0.02);
  const x = Math.max(0, Math.round(rect.x * width) - margin);
  const y = Math.max(0, Math.round(rect.y * height) - margin);
  const box = {
    x, y,
    width: Math.max(4, Math.min(width, Math.round((rect.x + rect.w) * width) + margin) - x),
    height: Math.max(4, Math.min(height, Math.round((rect.y + rect.h) * height) + margin) - y),
  };
  const points: { t: number; dx: number; dy: number }[] = [];
  let seen = 0;
  let looked = 0;
  let reported = 0;
  const follow = (tracker: Tracker, grey: Grey, t: number) => {
    const at = tracker.next(grey);
    points.push({ t, dx: (at.x - box.x) / width, dy: (at.y - box.y) / height });
    looked++;
    if (at.seen) seen++;
    const now = performance.now();
    if (now - reported < 100) return;
    reported = now;
    const done = t >= time ? (t - time) / (to - from) : (to - time + (time - t)) / (to - from);
    reply({ type: 'following', id, done: Math.min(1, done) });
  };

  const forward: { tracker: Tracker | null } = { tracker: null };
  let first: Grey | null = null;
  let firstTime = time;
  for await (const frame of file.frames(time, to)) {
    const grey = look(frame);
    frame.close();
    if (stopped.has(id)) return;
    if (first === null) {
      first = grey;
      firstTime = frame.time;
      forward.tracker = new Tracker(grey, box);
      points.push({ t: frame.time, dx: 0, dy: 0 });
    } else follow(forward.tracker!, grey, frame.time);
  }
  if (!first) throw new Error('There is no frame at that moment');

  // Frames only decode forwards, so the way back is read in short stretches, each turned around in memory.
  const backward = new Tracker(first, box);
  for (let end = firstTime; end > from + 1e-4; end -= STRETCH) {
    const stretch: { grey: Grey; t: number }[] = [];
    for await (const frame of file.frames(Math.max(from, end - STRETCH), end)) {
      // The first one may have started before this stretch, and belongs to the next one then.
      const early = frame.time < end - STRETCH && frame.time > from;
      if (!early && frame.time < end - 1e-4) stretch.push({ grey: look(frame), t: frame.time });
      frame.close();
      if (stopped.has(id)) return;
    }
    for (const { grey, t } of stretch.reverse()) follow(backward, grey, t);
  }
  points.sort((a, b) => a.t - b.t);

  // Points on a straight line between their neighbours carry no information.
  const path: Path = { t: [], dx: [], dy: [] };
  for (const [i, p] of points.entries()) {
    const last = path.t.length - 1;
    const next = points[i + 1];
    if (last >= 0 && next) {
      const share = (p.t - path.t[last]) / (next.t - path.t[last]);
      const off = Math.max(Math.abs(path.dx[last] + (next.dx - path.dx[last]) * share - p.dx), Math.abs(path.dy[last] + (next.dy - path.dy[last]) * share - p.dy));
      // Points that were left out are not checked again, so this only holds for runs that do not move at all.
      if (off < 1e-6 && p.dx === path.dx[last] && p.dy === path.dy[last]) continue;
    }
    path.t.push(p.t);
    path.dx.push(p.dx);
    path.dy.push(p.dy);
  }
  reply({ type: 'path', id, path, seen: looked ? seen / looked : 1 });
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
