import {
  AudioSample, AudioSampleSource, BufferTarget, CanvasSource, canEncodeAudio, getFirstEncodableVideoCodec, Mp4OutputFormat, Output, Quality,
  WebMOutputFormat, type AudioCodec, type VideoCodec,
} from 'mediabunny';
import type { Project } from '../editor/project.ts';
import { kept, outputDuration } from '../editor/timeline.ts';
import { segmentSound } from '../media/sound.ts';
import type { MediaFile } from '../media/source.ts';
import { drawFrames, type Size } from './frames.ts';
import { ExportError } from './types.ts';

export interface VideoPlan {
  container: 'mp4' | 'webm';
  video: VideoCodec;
  audio: { codec: AudioCodec; bitrate: number; channels: number; sampleRate: number } | null;
}

/** Bits per pixel at which each codec shows screen content without visible loss, and the least that is still readable. */
const DENSITY: Partial<Record<VideoCodec, { fine: number; least: number }>> = {
  avc: { fine: 0.2, least: 0.02 },
  vp9: { fine: 0.13, least: 0.012 },
  av1: { fine: 0.11, least: 0.01 },
  vp8: { fine: 0.2, least: 0.025 },
};
export const density = (codec: VideoCodec) => DENSITY[codec] ?? DENSITY.avc!;

export async function planVideo(container: 'mp4' | 'webm', media: MediaFile, sound: boolean, size: Size): Promise<VideoPlan> {
  const codecs: VideoCodec[] = container === 'mp4' ? ['avc'] : ['vp9', 'av1', 'vp8'];
  const video = await getFirstEncodableVideoCodec(codecs, size);
  if (!video) throw new ExportError('encoder', `No ${codecs.join('/')} encoder`);
  let audio: VideoPlan['audio'] = null;
  if (sound && media.audio) {
    const [channels, sourceRate] = await Promise.all([media.audio.track.getNumberOfChannels(), media.audio.track.getSampleRate()]);
    const options = { numberOfChannels: Math.min(2, channels), sampleRate: sourceRate === 44100 ? 44100 : 48000 };
    // AAC plays everywhere, but not every browser can make it.
    for (const codec of (container === 'mp4' ? ['aac', 'opus'] : ['opus']) as AudioCodec[]) {
      const sampleRate = codec === 'opus' ? 48000 : options.sampleRate;
      if (!(await canEncodeAudio(codec, { ...options, sampleRate, quality: new Quality({ bitrate: 128_000 }) }))) continue;
      audio = { codec, bitrate: codec === 'opus' ? 96_000 : 128_000, channels: options.numberOfChannels, sampleRate: sourceRate };
      break;
    }
  }
  return { container, video, audio };
}

/** Encodes the whole clip once at a given video bitrate. Null when cancelled. */
export async function encodeVideo(
  media: MediaFile, project: Project, plan: VideoPlan, size: Size, fps: number, bitrate: number,
  progress: (done: number) => void, cancelled: () => boolean,
): Promise<{ file: Blob; frames: number } | null> {
  const mp4 = plan.container === 'mp4';
  const target = new BufferTarget();
  const output = new Output({ format: mp4 ? new Mp4OutputFormat({ fastStart: 'in-memory' }) : new WebMOutputFormat(), target });
  const canvas = new OffscreenCanvas(size.width, size.height);
  const context = canvas.getContext('2d', { alpha: false })!;
  const picture = new CanvasSource(canvas, {
    codec: plan.video, quality: new Quality({ bitrate: Math.round(bitrate), bitrateMode: 'variable' }), keyFrameInterval: 5, latencyMode: 'quality', contentHint: 'text',
  });
  output.addVideoTrack(picture, { frameRate: fps });
  const sound = plan.audio && new AudioSampleSource({ codec: plan.audio.codec, quality: new Quality({ bitrate: plan.audio.bitrate }) });
  if (sound) output.addAudioTrack(sound);
  await output.start();

  let frames = 0;
  const drawing = drawFrames(media, project, fps, context, async ({ index, count, at, duration }) => {
    if (cancelled()) return false;
    await picture.add(at, duration);
    frames++;
    progress(((index + 1) / count) * 0.97);
    return true;
  });
  const sounding = async () => {
    if (!sound || !plan.audio) return;
    const { channels, sampleRate } = plan.audio;
    let written = 0;
    for (const segment of kept(project.segments))
      for await (const { samples } of segmentSound(media.audio!, segment, 0, channels, sampleRate)) {
        if (cancelled()) return;
        const length = samples[0].length;
        const data = new Float32Array(length * channels);
        samples.forEach((channel, c) => data.set(channel, c * length));
        const sample = new AudioSample({ data, format: 'f32-planar', numberOfChannels: channels, sampleRate, timestamp: written / sampleRate });
        written += length;
        await sound.add(sample);
        sample.close();
      }
    sound.close();
  };
  try {
    await Promise.all([drawing.then(() => picture.close()), sounding()]);
    if (cancelled()) {
      await output.cancel();
      return null;
    }
    await output.finalize();
  } catch (error) {
    await output.cancel().catch(() => undefined);
    throw error;
  }
  progress(1);
  return { file: new Blob([target.buffer!], { type: mp4 ? 'video/mp4' : 'video/webm' }), frames };
}

/** Bytes a file needs besides the picture: sound, and the tables that say where everything is. */
export const overhead = (plan: VideoPlan, project: Project, fps: number) => {
  const seconds = outputDuration(project.segments);
  return ((plan.audio?.bitrate ?? 0) / 8) * seconds * 1.03 + 1500 + seconds * fps * 14 + (plan.audio ? seconds * 50 * 10 : 0);
};
