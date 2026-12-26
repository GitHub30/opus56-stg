import { outputDuration } from '../editor/timeline.ts';
import { loadEngine } from '../engine/index.ts';
import { openMedia, type MediaFile } from '../media/source.ts';
import { AnimationEncoder, type AnimationFormat } from './animation.ts';
import { Drawers } from './drawers.ts';
import { resultSize, type Size } from './frames.ts';
import { isVideo } from './limits.ts';
import { guessRhythm, type Rhythm } from './outlook.ts';
import { PictureReel } from './reel.ts';
import { search, type Trial, type Weighed } from './search.ts';
import { BITRATE_SLOPE, overhead, planVideo, QUANTIZER_STEP, VideoEncoding } from './video.ts';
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

/** Only a file that has to fit needs a forecast. */
async function foresee({ settings, project }: Job, media: MediaFile): Promise<Rhythm | null> {
  const efforts = settings.limit === null ? null : await media.efforts();
  return efforts && guessRhythm(efforts, project.segments);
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
  const [engine, entries, guess] = await Promise.all([loadEngine(), media.entries(), foresee(job, media)]);
  const encoder = new AnimationEncoder(engine, format, job.workers, guess);
  const drawers = new Drawers(job.files, project, engine.module, entries ? job.drawers : 1, job.drawing);
  let reel: PictureReel | null = null;

  /** Makes one file. Null when it was given up because it was getting too big. */
  const attempt = async (trial: Trial, number: number, limit: number): Promise<{ made: Made | null; bytes: number; again?(): number }> => {
    const size = resultSize(project, media, width, trial.scale, false);
    if (!reel || reel.fps !== trial.fps || reel.size.width !== size.width || reel.size.height !== size.height)
      reel = new PictureReel(engine, drawers, project, entries ?? [], size, trial.fps, job.memory);
    const { file, bytes, again, frames } = await encoder.encode(reel, trial.quality, limit, progressFor(number), isCancelled);
    if (cancelled) throw new Error('Cancelled');
    const attempt: Attempt = { number, bytes, fits: file !== null && bytes <= limit, ...size, fps: trial.fps, quality: trial.quality };
    send({ type: 'attempt', attempt });
    return { bytes, again, made: file && { file, attempt, frames } };
  };

  try {
    let result: Made | null = null;
    if (settings.limit === null) result = (await attempt({ scale: 1, fps, quality: 1 }, 1, Infinity)).made;
    else {
      const { limit } = settings;
      const found = await search<Made>({
        limit, fps, priority: settings.priority, minScale: Math.min(1, SMALLEST_WIDTH / width), firstScale: Math.min(1, FIRST_WIDTH / width),
        weigh: async (trial, number) => {
          const { bytes, again, made } = await attempt(trial, number, limit);
          return { bytes, again, complete: made !== null, made: made ?? undefined };
        },
      });
      if (!found) throw new ExportError('too-big');
      result = found.made!;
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
const FIRST_VIDEO_WIDTH = 1920;
/** Beyond this, loss is hard to see even when looking for it. */
const EXACT_QUALITY = 0.85;

/** Fast-forwarded parts can fill more frames per second than the recording has. */
const fastest = (job: Job) => Math.max(1, ...job.project.segments.filter((s) => !s.cut).map((s) => s.speed));

async function exportVideo(job: Job, media: MediaFile, container: 'mp4' | 'webm'): Promise<void> {
  const { project, settings } = job;
  const duration = outputDuration(project.segments);
  const fps = Math.min(settings.fps, 60, Math.max(1, Math.round(media.frameRate * fastest(job))));
  const sizeOf = (scale: number) => resultSize(project, media, settings.width, scale, true);
  const whole = sizeOf(1);
  const plan = await planVideo(container, media, settings.sound, whole, settings.limit === null ? Infinity : (settings.limit * 8) / duration);
  // What remains for the pictures.
  const room = settings.limit === null ? Infinity : settings.limit - overhead(plan, project, fps);
  if (room < 4000) throw new ExportError('too-big');

  const encoding = new VideoEncoding(media, project, plan, await foresee(job, media));
  let number = 0;
  const weigh = async (trial: Trial, exact: boolean): Promise<Weighed<Made>> => {
    const size = sizeOf(trial.scale);
    const outcome = await encoding.encode(size, trial.fps, trial.quality, exact, room, progressFor(++number), isCancelled);
    if (!outcome) throw new Error('Cancelled');
    const { file, again, frames, perfect, least } = outcome;
    const bytes = file?.size ?? outcome.bytes;
    const attempt: Attempt = { number, bytes, fits: file !== null && bytes <= (settings.limit ?? Infinity), ...size, fps: trial.fps, quality: perfect ? 1 : trial.quality };
    send({ type: 'attempt', attempt });
    // Whether a file fits is up to the whole of it, not to an estimate of what is in it besides the pictures.
    const rest = file && settings.limit !== null ? settings.limit - room : 0;
    return { bytes: bytes - rest, complete: file !== null, again, perfect, least, made: file ? { file, attempt, frames } : undefined };
  };
  let result: Made | undefined;
  if (settings.limit === null) result = (await weigh({ scale: 1, fps, quality: plan.exact ? EXACT_QUALITY : 1 }, plan.exact)).made;
  else {
    const common = {
      limit: room, fps, priority: settings.priority, minScale: Math.min(1, SMALLEST_WIDTH / whole.width),
      firstScale: Math.min(1, FIRST_VIDEO_WIDTH / whole.width),
    };
    // Ordinary recordings fit like this, and are sharp from the first frame on. Restless ones do better with a bitrate.
    const found = (plan.exact && (await search<Made>({ ...common, whole: true, firstQuality: EXACT_QUALITY, step: QUANTIZER_STEP, weigh: (trial) => weigh(trial, true) })))
      || (await search<Made>({ ...common, firstQuality: encoding.firstQuality(sizeOf(common.firstScale), fps, room), slope: BITRATE_SLOPE, weigh: (trial) => weigh(trial, false) }));
    if (!found) throw new ExportError('too-big');
    result = found.made;
  }
  if (!result) throw new ExportError('broken', 'No file was made');
  send({
    type: 'done', blob: result.file, result: result.attempt, frames: result.frames, duration,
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
