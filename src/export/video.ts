import {
  AudioSample, AudioSampleSource, BufferTarget, CanvasSource, canEncodeAudio, canEncodeVideo, getFirstEncodableVideoCodec, Mp4OutputFormat, Output,
  Quality, WebMOutputFormat, type AudioCodec, type VideoCodec,
} from 'mediabunny';
import type { Project } from '../editor/project.ts';
import { kept, outputDuration } from '../editor/timeline.ts';
import { segmentSound } from '../media/sound.ts';
import type { MediaFile } from '../media/source.ts';
import { drawFrames, type Size } from './frames.ts';
import { Outlook, type Rhythm } from './outlook.ts';
import { ExportError } from './types.ts';

export interface VideoPlan {
  container: 'mp4' | 'webm';
  video: VideoCodec;
  /** Whether the encoder can be told how good each frame has to be, instead of how many bits it may use. */
  exact: boolean;
  /** `sampleRate` is that of the footage, `encoded` the one in the file. */
  audio: { codec: AudioCodec; bitrate: number; channels: number; sampleRate: number; encoded: number } | null;
}

/** Bits per pixel with which each codec shows even restless clips without visible loss. Most need far less. */
const DENSITY: Partial<Record<VideoCodec, number>> = { avc: 0.3, vp9: 0.2, av1: 0.17, vp8: 0.3 };
/** The coarsest and the finest quantizer worth using with VP9 and AV1, which count from 0 to 63. */
const COARSEST = 63;
const FINEST = 12;
export const QUANTIZER_STEP = 1 / (COARSEST - FINEST);
/** A fifth of the bits a clip needs at two fifths of the quality: about where a smaller picture begins to look better. */
export const BITRATE_SLOPE = 2.8;

/** Encoders may use more than their bitrate for a while, but not all of the time. */
const OVERSHOOT = 1.3;

/** Seconds from one whole picture to the next. They cost a lot, and players only need them to jump to a place quickly. */
const KEY_FRAMES = 10;

type Control = { quantizer: number } | { bitrate: number };

/** Sound worth having starts at about 48 kbit/s. Beyond that it should not take more than a fifth of the file. */
const AUDIO_BITRATES = [128_000, 96_000, 64_000, 48_000];

export async function planVideo(container: 'mp4' | 'webm', media: MediaFile, sound: boolean, size: Size, bitrate: number): Promise<VideoPlan> {
  const codecs: VideoCodec[] = container === 'mp4' ? ['avc'] : ['vp9', 'av1', 'vp8'];
  const video = await getFirstEncodableVideoCodec(codecs, size);
  if (!video) throw new ExportError('encoder', `No ${codecs.join('/')} encoder`);
  // Sharp from the first frame on, where a bitrate only gets there after a while. H.264 encoders differ too much for it.
  const exact = (video === 'vp9' || video === 'av1') && (await canEncodeVideo(video, { ...size, ...ENCODING, quality: new Quality({ quantizer: 40 }) }));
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
  /** Encoders that watch their bitrate spread the bytes in another way than those that are told a quality. */
  private readonly rhythms: { quantizer: Rhythm | null; bitrate: Rhythm | null } = { quantizer: null, bitrate: null };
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
  private control(size: Size, fps: number, quality: number, exact: boolean): Control {
    if (exact) return { quantizer: Math.round(COARSEST + (FINEST - COARSEST) * quality) };
    return { bitrate: Math.max(8000, Math.round(this.flawless(size, fps) * Math.exp(BITRATE_SLOPE * (quality - 1)))) };
  }

  /** The quality to begin with if so many bytes may be used: once the needs of the clip are known, that is close to the end. */
  firstQuality(size: Size, fps: number, bytes: number): number {
    if (!this.need) return 1;
    const quality = 1 + Math.log((bytes * 8) / outputDuration(this.project.segments) / this.flawless(size, fps)) / BITRATE_SLOPE;
    return Math.min(1, Math.max(0.45, quality));
  }

  /**
   * Encodes the whole clip once, unless its pictures alone turn out to weigh more than `limit`.
   * `exact` tells the encoder how good each frame has to be, instead of how many bits it may use.
   */
  async encode(size: Size, fps: number, quality: number, exact: boolean, limit: number, progress: (done: number) => void): Promise<VideoOutcome> {
    const { media, project, plan } = this;
    const how = this.control(size, fps, quality, exact);
    const kind = exact ? 'quantizer' : 'bitrate';
    const length = outputDuration(project.segments);
    // Told a bitrate, these encoders use quiet moments to improve the picture. H.264 encoders hardly do.
    const guess = this.guess && (exact || plan.video === 'avc' ? this.guess : (done: number) => (this.guess!(done) + done) / 2);
    const outlook = new Outlook({ limit, rhythm: this.rhythms[kind], guess, pace: 'bitrate' in how ? ((how.bitrate * length) / 8) * OVERSHOOT : undefined });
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
      const used = (bytes * 8) / length;
      if (!('bitrate' in how)) {
        // Good enough to be taken for flawless.
        if (quality > 0.6) this.need ??= { bitrate: used, pixels: size.width * size.height, fps };
        return { perfect: false, least: false };
      }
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
        const again = () => outlook.total(this.rhythms[kind] ?? guess);
        const bytes = Math.max(limit * 1.03, again());
        return { file: null, bytes, again, frames, ...judge(bytes) };
      }
      await output.finalize();
    } catch (error) {
      await output.cancel().catch(() => undefined);
      throw error;
    }
    this.rhythms[kind] = outlook.learn();
    progress(1);
    return { file: new Blob([target.buffer!], { type: mp4 ? 'video/mp4' : 'video/webm' }), bytes, frames, ...judge(bytes) };
  }
}

/** Bytes a file needs besides the picture: sound, and the tables that say where everything is. */
export const overhead = (plan: VideoPlan, project: Project, fps: number) => {
  const seconds = outputDuration(project.segments);
  return ((plan.audio?.bitrate ?? 0) / 8) * seconds * 1.03 + 1500 + seconds * fps * 14 + (plan.audio ? seconds * 50 * 10 : 0);
};
