import {
  AudioSample, AudioSampleSource, BufferTarget, CanvasSource, canEncodeAudio, canEncodeVideo, getFirstEncodableVideoCodec, Mp4OutputFormat, Output,
  Quality, WebMOutputFormat, type AudioCodec, type VideoCodec,
} from 'mediabunny';
import type { Project } from '../editor/project.ts';
import { kept, outputDuration } from '../editor/timeline.ts';
import { segmentSound } from '../media/sound.ts';
import type { MediaFile } from '../media/source.ts';
import { drawFrames, type Size } from './frames.ts';
import { Outlook, type Rhythm, SURPLUS } from './outlook.ts';
import { ExportError } from './types.ts';

export interface VideoPlan {
  container: 'mp4' | 'webm';
  video: VideoCodec;
  /** Set if the encoder can be told how good each frame has to be, instead of how many bits it may use: what it calls the first quantizer after 0. */
  exact: 1 | 4 | null;
  /** `sampleRate` is that of the footage, `encoded` the one in the file. */
  audio: { codec: AudioCodec; bitrate: number; channels: number; sampleRate: number; encoded: number } | null;
}

/** Bits per pixel with which each codec shows even restless clips without visible loss. Most need far less. */
const DENSITY: Partial<Record<VideoCodec, number>> = { avc: 0.3, vp9: 0.2, av1: 0.17, vp8: 0.3 };
/** VP9 and AV1 have 64 quantizers. This is the coarsest of them, and the finest one worth using. */
const COARSEST = 63;
const FINEST = 12;
/** With this one, loss is hard to see even when looking for it… */
const FLAWLESS = 20;
/** …and beyond this one, letters fall apart. */
const LEGIBLE = 46;
/** In between: whatever the clip is like, a first file made with this one tells a lot about all others. */
const MIDDLE = 36;
const exactly = (quantizer: number) => (COARSEST - quantizer) / (COARSEST - FINEST);
/** A fifth of the bits a clip needs at two fifths of the quality: about where a smaller picture begins to look better. */
const BITRATE_SLOPE = 2.8;

/** The quality of files that may have any size. */
export const flawless = ({ exact }: VideoPlan) => (exact ? exactly(FLAWLESS) : 1);

/** What the search for the best file has to know about an encoder. */
export const habitsOf = ({ exact }: VideoPlan) =>
  exact
    ? { firstQuality: exactly(MIDDLE), shrinkBelow: exactly(LEGIBLE), step: 1 / (COARSEST - FINEST), slope: 2.6, jumpy: true }
    : { firstQuality: 1, slope: BITRATE_SLOPE, jumpy: true };

/** Encoders may use more than their bitrate for a while, but not all of the time. */
const OVERSHOOT = 1.3;
/** They also spread their bytes in another way for each bitrate, so forecasts are often off by this much. */
const LEEWAY = 0.25;

/** Seconds from one whole picture to the next. They cost a lot, and players only need them to jump to a place quickly. */
const KEY_FRAMES = 10;

type Control = { quantizer: number } | { bitrate: number };

/** Sound worth having starts at about 48 kbit/s. Beyond that it should not take more than a fifth of the file. */
const AUDIO_BITRATES = [128_000, 96_000, 64_000, 48_000];

export async function planVideo(container: 'mp4' | 'webm', media: MediaFile, sound: boolean, size: Size, bitrate: number): Promise<VideoPlan> {
  const codecs: VideoCodec[] = container === 'mp4' ? ['avc'] : ['vp9', 'av1', 'vp8'];
  const video = await getFirstEncodableVideoCodec(codecs, size);
  if (!video) throw new ExportError('encoder', `No ${codecs.join('/')} encoder`);
  // Told a bitrate, encoders waste bits on what stands still, and blur what is new. H.264 encoders differ too much for anything else.
  // Browsers count quantizers in steps of four, up to 255. Only Chromium did not before version 145.
  const exact = video !== 'vp9' && video !== 'av1' ? null : (await obeys(video, size, 4)) ? 4 : (await obeys(video, size, 1)) ? 1 : null;
  let audio: VideoPlan['audio'] = null;
  if (sound && media.audio) {
    const [channels, sourceRate] = await Promise.all([media.audio.track.getNumberOfChannels(), media.audio.track.getSampleRate()]);
    const numberOfChannels = Math.min(2, channels);
    // AAC plays everywhere, but not every browser can make it.
    for (const codec of (container === 'mp4' ? ['aac', 'opus'] : ['opus']) as AudioCodec[]) {
      // Encoders know few rates besides these two, whatever the footage has.
      const encoded = codec === 'aac' && sourceRate % 11025 === 0 ? 44100 : 48000;
      const most = codec === 'opus' ? 96_000 : 128_000;
      const able: number[] = [];
      for (const rate of AUDIO_BITRATES)
        if (rate <= most && (await canEncodeAudio(codec, { numberOfChannels, sampleRate: encoded, quality: new Quality({ bitrate: rate }) }))) able.push(rate);
      if (!able.length) continue;
      audio = { codec, bitrate: able.find((rate) => rate <= bitrate * 0.2) ?? able.at(-1)!, channels: numberOfChannels, sampleRate: sourceRate, encoded };
      break;
    }
  }
  return { container, video, exact, audio };
}

const ENCODING = { latencyMode: 'quality', contentHint: 'text' } as const;

/** Whether an encoder does what it is told with quantizers. Firefox says so of all of its own, but none pays any attention to them. */
async function obeys(video: VideoCodec, size: Size, unit: 1 | 4): Promise<boolean> {
  const [coarse, fine] = [COARSEST, FINEST].map((quantizer) => new Quality({ quantizer: quantizer * unit }));
  if (!(await canEncodeVideo(video, { ...size, ...ENCODING, quality: coarse }))) return false;
  try {
    const [least, most] = await Promise.all([sampleBytes(video, coarse), sampleBytes(video, fine)]);
    return least * 2 < most;
  } catch (error) {
    console.warn(error);
    return false;
  }
}

/** What a small picture full of detail weighs. */
async function sampleBytes(video: VideoCodec, quality: Quality): Promise<number> {
  const canvas = new OffscreenCanvas(128, 128);
  const context = canvas.getContext('2d', { alpha: false })!;
  for (let i = 0; i < 1024; i++) {
    context.fillStyle = `rgb(${(i * 97) % 256} ${(i * 57) % 256} ${(i * 31) % 256})`;
    context.fillRect((i % 32) * 4, Math.floor(i / 32) * 4, 4, 4);
  }
  let bytes = 0;
  const output = new Output({ format: new WebMOutputFormat(), target: new BufferTarget() });
  const picture = new CanvasSource(canvas, { codec: video, quality, ...ENCODING, onEncodedPacket: (packet) => (bytes += packet.byteLength) });
  output.addVideoTrack(picture);
  await output.start();
  await picture.add(0, 1);
  await output.finalize();
  return bytes;
}

export interface VideoOutcome {
  /** Null when it was given up because it would not have fitted. */
  file: Blob | null;
  /** Bytes of the pictures alone, or a forecast. */
  bytes: number;
  /** A better forecast once more is known about the clip. */
  again?(): number;
  frames: number;
  /** More quality would not change the picture any more. */
  perfect: boolean;
  /** Less quality would not make the file any smaller. */
  least: boolean;
}

export class VideoEncoding {
  private rhythm: Rhythm | null = null;
  /** Bits per second that the clip was seen to need for a flawless picture of some size and speed. */
  private need: { bitrate: number; pixels: number; fps: number } | null = null;

  /** `guess` tells where the clip is busy, as far as that is known beforehand. */
  constructor(private readonly media: MediaFile, private readonly project: Project, private readonly plan: VideoPlan, private readonly guess: Rhythm | null) {}

  /** Bits per second that make a flawless picture. */
  private flawless({ width, height }: Size, fps: number): number {
    const pixels = width * height;
    const most = pixels * fps * (DENSITY[this.plan.video] ?? 0.3);
    // Told to save half of what a clip would never have used, an encoder saves nothing.
    return this.need ? Math.min(most, this.need.bitrate * (pixels / this.need.pixels) ** 0.85 * (fps / this.need.fps) ** 0.75 * 1.1) : most;
  }

  /** What to tell the encoder for a quality between 0 and 1. */
  private control(size: Size, fps: number, quality: number): Control {
    const { exact } = this.plan;
    if (exact) return { quantizer: Math.round(COARSEST + (FINEST - COARSEST) * quality) * exact };
    return { bitrate: Math.max(8000, Math.round(this.flawless(size, fps) * Math.exp(BITRATE_SLOPE * (quality - 1)))) };
  }

  /** Encodes the whole clip once, unless its pictures alone turn out to weigh more than `limit`. */
  async encode(size: Size, fps: number, quality: number, limit: number, progress: (done: number) => void): Promise<VideoOutcome> {
    const { media, project, plan } = this;
    const how = this.control(size, fps, quality);
    const length = outputDuration(project.segments);
    // Told a bitrate, these encoders use quiet moments to improve the picture. H.264 encoders hardly do.
    const guess = this.guess && (plan.exact || plan.video === 'avc' ? this.guess : (done: number) => (this.guess!(done) + done) / 2);
    const watched = 'bitrate' in how ? { pace: ((how.bitrate * length) / 8) * OVERSHOOT, leeway: LEEWAY } : {};
    const outlook = new Outlook({ limit, rhythm: this.rhythm, guess, ...watched });
    let bytes = 0;

    const mp4 = plan.container === 'mp4';
    const target = new BufferTarget();
    const output = new Output({ format: mp4 ? new Mp4OutputFormat({ fastStart: 'in-memory' }) : new WebMOutputFormat(), target });
    const canvas = new OffscreenCanvas(size.width, size.height);
    const context = canvas.getContext('2d', { alpha: false })!;
    const picture = new CanvasSource(canvas, {
      codec: plan.video, quality: new Quality('quantizer' in how ? how : { ...how, bitrateMode: 'variable' }), keyFrameInterval: KEY_FRAMES, ...ENCODING,
      onEncodedPacket: (packet) => outlook.add((bytes += packet.byteLength), Math.min(1, (packet.timestamp + packet.duration) / length)),
    });
    output.addVideoTrack(picture, { frameRate: fps });
    const sound = plan.audio && new AudioSampleSource({
      codec: plan.audio.codec, quality: new Quality({ bitrate: plan.audio.bitrate }), transform: { sampleRate: plan.audio.encoded },
    });
    if (sound) output.addAudioTrack(sound);
    await output.start();

    /** Compares what the encoder used with what it was allowed. */
    const judge = (bytes: number) => {
      if (!('bitrate' in how)) return { perfect: false, least: false };
      const used = (bytes * 8) / length;
      const perfect = used < how.bitrate * 0.5;
      // Only the first time: some encoders always use less than they may, which must not be taken for modesty again and again.
      if (perfect) this.need ??= { bitrate: used, pixels: size.width * size.height, fps };
      return { perfect, least: used > how.bitrate * 1.4 };
    };

    let frames = 0;
    /** Whether all frames were handed over before it turned out that the file is too big. */
    let whole = false;
    const drawing = drawFrames(media, project, fps, context, async ({ index, count, at, duration }) => {
      await picture.add(at, duration);
      frames++;
      progress(((index + 1) / count) * 0.97);
      whole = index === count - 1;
      return whole || !outlook.lost;
    });
    const sounding = async () => {
      if (!sound || !plan.audio) return;
      const { channels, sampleRate } = plan.audio;
      let written = 0;
      for (const segment of kept(project.segments))
        for await (const { samples } of segmentSound(media.audio!, segment, 0, channels, sampleRate)) {
          if (outlook.lost && !whole) return;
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
      if (!whole) {
        await output.cancel();
        const again = () => outlook.total(this.rhythm ?? guess);
        const bytes = Math.max(limit * SURPLUS, again());
        return { file: null, bytes, again, frames, ...judge(bytes) };
      }
      await output.finalize();
    } catch (error) {
      await output.cancel().catch(() => undefined);
      throw error;
    }
    this.rhythm = outlook.learn();
    progress(1);
    return { file: new Blob([target.buffer!], { type: mp4 ? 'video/mp4' : 'video/webm' }), bytes, frames, ...judge(bytes) };
  }
}

/** Bytes a file needs besides the picture: sound, and the tables that say where everything is. */
export const overhead = (plan: VideoPlan, project: Project, fps: number) => {
  const seconds = outputDuration(project.segments);
  return ((plan.audio?.bitrate ?? 0) / 8) * seconds * 1.03 + 1500 + seconds * fps * 14 + (plan.audio ? seconds * 50 * 10 : 0);
};
