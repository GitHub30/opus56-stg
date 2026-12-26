import { outputDuration } from '../editor/timeline.ts';
import { loadEngine } from '../engine/index.ts';
import { openMedia, type MediaFile } from '../media/source.ts';
import { AnimationEncoder, type AnimationFormat } from './animation.ts';
import { Drawers } from './drawers.ts';
import { resultSize, type Size } from './frames.ts';
import { isVideo } from './limits.ts';
import { PictureReel } from './reel.ts';
import { nextBitrate, type Pass, reshape, search, type Trial } from './search.ts';
import { density, encodeVideo, overhead, planVideo } from './video.ts';
import { type Attempt, ExportError, type ExportReply, type ExportRequest } from './types.ts';

type Job = Extract<ExportRequest, { type: 'start' }>;

let cancelled = false;
const isCancelled = () => cancelled;
const send = (message: ExportReply) => postMessage(message);

function progressFor(number: number) {
  let sent = 0;
  return (done: number) => {
    const now = performance.now();
    if (now - sent < 60 && done < 1) return;
    sent = now;
    send({ type: 'progress', number, done });
  };
}

/** Extra limits on the shape of a GIF, as a largest scale for a frame rate. */
function gifScale(size: Size, duration: number, fps: number, pixels: number): number {
  return Math.min(1, Math.sqrt(pixels / (size.width * size.height * Math.max(1, Math.round(duration * fps)))));
}

interface Made {
  file: Blob;
  attempt: Attempt;
  frames: number;
}

async function exportAnimation(job: Job, media: MediaFile, format: AnimationFormat): Promise<void> {
  const { project, settings } = job;
  const duration = outputDuration(project.segments);
  let fps = Math.min(settings.fps, 50, Math.max(1, media.frameRate * fastest(job)));
  let { width } = resultSize(project, media, settings.width, 1, false);
  if (format === 'gif' && settings.gif) {
    fps = Math.min(fps, (settings.gif.frames - 1) / duration);
    width *= gifScale(resultSize(project, media, width, 1, false), duration, fps, settings.gif.pixels * 0.99);
  }
  const [engine, entries] = await Promise.all([loadEngine(), media.entries()]);
  const encoder = new AnimationEncoder(engine, format, job.workers);
  const drawers = new Drawers(job.files, project, engine.module, entries ? job.drawers : 1, job.drawing);
  let reel: PictureReel | null = null;

  /** Makes one file. Null when it was given up because it was getting too big. */
  const attempt = async (trial: Trial, number: number, limit: number): Promise<{ made: Made | null; bytes: number }> => {
    const size = resultSize(project, media, width, trial.scale, false);
    if (!reel || reel.fps !== trial.fps || reel.size.width !== size.width || reel.size.height !== size.height)
      reel = new PictureReel(engine, drawers, project, entries ?? [], size, trial.fps, job.memory);
    const { file, bytes, frames } = await encoder.encode(reel, trial.quality, limit, progressFor(number), isCancelled);
    if (cancelled) throw new Error('Cancelled');
    const attempt: Attempt = { number, bytes, fits: file !== null && bytes <= limit, ...size, fps: trial.fps, quality: trial.quality };
    send({ type: 'attempt', attempt });
    return { bytes, made: file && { file, attempt, frames } };
  };

  try {
    let result: Made | null = null;
    if (settings.limit === null) result = (await attempt({ scale: 1, fps, quality: 1 }, 1, Infinity)).made;
    else {
      const { limit } = settings;
      const files = new Map<string, Made>();
      const key = (t: Trial) => `${t.scale}/${t.fps}/${t.quality}`;
      const found = await search({
        limit, fps, priority: settings.priority, minScale: Math.min(1, SMALLEST_WIDTH / width), firstScale: Math.min(1, FIRST_WIDTH / width),
        weigh: async (trial, number) => {
          const { bytes, made } = await attempt(trial, number, limit);
          if (made && bytes <= limit) files.set(key(trial), made);
          return { bytes, complete: made !== null };
        },
      });
      if (!found) throw new ExportError('too-big');
      result = files.get(key(found.trial))!;
    }
    if (!result) throw new ExportError('broken', 'No file was made');
    send({ type: 'done', blob: result.file, result: result.attempt, frames: result.frames, duration, note: null });
  } finally {
    encoder.close();
    drawers.close();
  }
}

/** Nothing can be recognised in a picture that is narrower than this. */
const SMALLEST_WIDTH = 120;
const FIRST_WIDTH = 1280;

/** Fast-forwarded parts can fill more frames per second than the recording has. */
const fastest = (job: Job) => Math.max(1, ...job.project.segments.filter((s) => !s.cut).map((s) => s.speed));

const VIDEO_PASSES = 5;

async function exportVideo(job: Job, media: MediaFile, container: 'mp4' | 'webm'): Promise<void> {
  const { project, settings } = job;
  const duration = outputDuration(project.segments);
  const sourceFps = Math.max(1, Math.round(media.frameRate * fastest(job)));
  let shape = { scale: 1, fps: Math.min(settings.fps, 60, sourceFps) };
  let size = resultSize(project, media, settings.width, 1, true);
  const plan = await planVideo(container, media, settings.sound, size);
  const { fine, least } = density(plan.video);
  const needed = (rate: number) => size.width * size.height * shape.fps * rate;
  const available = () => settings.limit === null ? Infinity : ((settings.limit * 0.985 - overhead(plan, project, shape.fps)) * 8) / duration;

  // Too few bits per pixel turn text into mush. A smaller or slower picture is easier to read.
  for (let i = 0; i < 6 && available() < needed(least * 2.2); i++) {
    const before = shape;
    shape = reshape(shape, Math.max(0.05, available() / needed(least * 2.6)), settings.priority, Math.min(1, 160 / size.width));
    size = resultSize(project, media, settings.width, shape.scale, true);
    if (before.scale === shape.scale && before.fps === shape.fps) break;
  }
  // Quality 1 is where loss stops being visible in ordinary recordings. Restless ones gain from more, if there is room.
  const { limit } = settings;
  const most = needed(fine * (limit === null ? 1.5 : 6));
  let bitrate: number | null = Math.min(needed(fine * 1.5), available());
  if (!(bitrate > 8000)) throw new ExportError('too-big');

  let best: { file: Blob; attempt: Attempt; frames: number } | null = null;
  const passes: Pass[] = [];
  for (let number = 1; bitrate !== null && number <= VIDEO_PASSES; number++) {
    const made = await encodeVideo(media, project, plan, size, shape.fps, bitrate, progressFor(number), isCancelled);
    if (!made) throw new Error('Cancelled');
    const bytes = made.file.size;
    const fits = limit === null || bytes <= limit;
    const attempt: Attempt = { number, bytes, fits, ...size, fps: shape.fps, quality: Math.min(1, bitrate / needed(fine)) };
    send({ type: 'attempt', attempt });
    if (fits && (!best || bytes > best.attempt.bytes)) best = { file: made.file, attempt, frames: made.frames };
    if (limit === null || (fits && bytes >= limit * 0.955)) break;
    passes.push({ bitrate, bytes });
    bitrate = nextBitrate(passes, limit * 0.98, most);
  }
  if (!best) throw new ExportError('too-big');
  send({
    type: 'done', blob: best.file, result: best.attempt, frames: best.frames, duration,
    note: container === 'mp4' && plan.audio?.codec === 'opus' ? 'opus-in-mp4' : null,
  });
}

addEventListener('message', async ({ data }: MessageEvent<ExportRequest>) => {
  if (data.type === 'cancel') {
    cancelled = true;
    return;
  }
  cancelled = false;
  let media: MediaFile | null = null;
  try {
    media = await openMedia(data.files);
    const { format } = data.settings;
    if (outputDuration(data.project.segments) <= 0) throw new ExportError('broken', 'Nothing is left to export');
    if (isVideo(format)) await exportVideo(data, media, format as 'mp4' | 'webm');
    else await exportAnimation(data, media, format as AnimationFormat);
  } catch (error) {
    if (cancelled) return;
    console.warn(error);
    send({ type: 'failed', problem: error instanceof ExportError ? error.problem : 'broken', detail: String(error) });
  } finally {
    media?.dispose();
  }
});
