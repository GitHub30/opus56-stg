import { ALL_FORMATS, BlobSource, EncodedPacketSink, Input, VideoSampleSink, type InputAudioTrack, type InputVideoTrack, type VideoSample } from 'mediabunny';
import type { Context2D } from '../editor/render.ts';
import { GifDecoder } from './gif-decoder.ts';

export interface Frame {
  /** Seconds from the start of the source. */
  readonly time: number;
  /** Seconds it stays on screen. */
  readonly duration: number;
  /** Draws the whole frame into a box at the origin. */
  draw(context: Context2D, width: number, height: number): void;
  close(): void;
}

export interface Effort {
  readonly time: number;
  readonly bytes: number;
}

/** Anything that can be edited: a video, an animated image, or a set of pictures. Works on the page and in workers. */
export interface MediaFile {
  readonly width: number;
  readonly height: number;
  readonly duration: number;
  /** Frames per second where something moves, see `liveliest`. */
  readonly frameRate: number;
  readonly audio: { track: InputAudioTrack; offset: number } | null;
  /** Frames in order, starting with the one that is on screen at `from`, up to those that begin before `to`. Each has to be closed. */
  frames(from?: number, to?: number): AsyncGenerator<Frame, void, unknown>;
  /** The frames on screen at these moments, which have to be ascending. Skips decoding where it can. */
  framesAt(times: Iterable<number>): AsyncGenerator<Frame | null, void, unknown>;
  frameAt(time: number): Promise<Frame | null>;
  /** Moments from which frames can be decoded without the ones before. Null where several decoders would not help. */
  entries(): Promise<readonly number[] | null>;
  /** How many bytes the file itself spends on each change of the picture. Null if it does not say. */
  efforts(): Promise<readonly Effort[] | null>;
  dispose(): void;
}

export type OpenProblem = 'unsupported' | 'codec' | 'empty' | 'broken';
export class OpenError extends Error {
  constructor(readonly problem: OpenProblem, options?: ErrorOptions) {
    super(problem, options);
  }
}

/** Seconds a still picture is shown for when several are joined into one clip. */
export const STILL_SECONDS = 1;

/** Files round when their pictures begin, many to a thousandth of a second. Whatever begins this soon is there already. */
const HAIR = 1e-3;

/** With fewer, cuts and covers could not begin where they were put. Frames that show nothing new cost next to nothing. */
const LEAST_RATE = 10;

/**
 * Frames per second where something moves. Many recorders, and most GIFs, leave out frames that show nothing new, so
 * that the average of the whole clip may be far lower.
 *
 * @param starts when each frame begins, ascending
 */
export function liveliest(starts: readonly number[]): number {
  const gaps = starts.slice(1).map((start, i) => start - starts[i]).filter((gap) => gap > HAIR).sort((a, b) => a - b);
  if (gaps.length === 0) return LEAST_RATE;
  // A few are shorter by accident, and all of them are rounded.
  const short = gaps[Math.floor(gaps.length * 0.05)];
  const usual = gaps.filter((gap) => gap > short / 1.5 && gap < short * 1.5);
  return Math.max(LEAST_RATE, usual.length / usual.reduce((sum, gap) => sum + gap, 0));
}

/**
 * WebKit on Linux converts the frames of all videos in one place, and gives threads that draw at the same time each
 * other's pictures (seen in WebKitGTK 2.52). Safari has other code for this.
 */
const MIXES_UP = ['AppleWebKit', 'Linux'].every((word) => navigator.userAgent.includes(word)) && !navigator.userAgent.includes('Chrom');

/** Does something while no other thread does. */
async function alone<T>(work: () => T): Promise<T> {
  try {
    return await navigator.locks.request('frame', work);
  } catch {
    // Without any storage there are no locks either.
    return work();
  }
}

/** Frames at the beginning of a video that tell how many there are per second. */
const FRAMES_TO_COUNT = 1000;

class VideoFile implements MediaFile {
  readonly audio: MediaFile['audio'];
  private readonly sink: VideoSampleSink;
  private copier: OffscreenCanvasRenderingContext2D | null = null;

  private constructor(
    private readonly input: Input,
    private readonly track: InputVideoTrack,
    audio: InputAudioTrack | null,
    /** Some files start late. Everything is counted from the first picture. */
    private readonly offset: number,
    readonly width: number,
    readonly height: number,
    readonly duration: number,
    readonly frameRate: number,
  ) {
    this.sink = new VideoSampleSink(track);
    this.audio = audio && { track: audio, offset };
  }

  static async open(blob: Blob): Promise<VideoFile> {
    const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) });
    try {
      const track = await input.getPrimaryVideoTrack().catch((cause: unknown) => {
        throw new OpenError('unsupported', { cause });
      });
      if (!track) throw new OpenError('empty');
      if (!(await track.canDecode())) throw new OpenError('codec');
      const audio = await input.getPrimaryAudioTrack();
      const [width, height, offset, end] = await Promise.all([
        track.getDisplayWidth(), track.getDisplayHeight(), track.getFirstTimestamp(), track.computeDuration(),
      ]);
      const duration = end - offset;
      if (!(duration > 0) || !(width > 0) || !(height > 0)) throw new OpenError('empty');
      const starts: number[] = [];
      for await (const { timestamp } of new EncodedPacketSink(track).packets(undefined, undefined, { metadataOnly: true }))
        if (starts.push(timestamp) === FRAMES_TO_COUNT) break;
      const frameRate = liveliest(starts.sort((a, b) => a - b));
      return new VideoFile(input, track, audio && (await audio.canDecode()) ? audio : null, offset, width, height, duration, frameRate);
    } catch (error) {
      input.dispose();
      throw error;
    }
  }

  private async wrap(sample: VideoSample): Promise<Frame> {
    const { duration } = sample;
    const time = Math.max(0, sample.timestamp - this.offset);
    if (!MIXES_UP) return { time, duration, draw: (context, width, height) => sample.draw(context, 0, 0, width, height), close: () => sample.close() };
    const { width, height } = this;
    const copier = (this.copier ??= new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true, alpha: false })!);
    const image = await alone(() => {
      sample.draw(copier, 0, 0, width, height);
      return copier.canvas.transferToImageBitmap();
    });
    sample.close();
    return { time, duration, draw: (context, w, h) => context.drawImage(image, 0, 0, w, h), close: () => image.close() };
  }

  async *frames(from = 0, to = Infinity): AsyncGenerator<Frame, void, unknown> {
    for await (const sample of this.sink.samples(from + this.offset + HAIR, to + this.offset)) yield await this.wrap(sample);
  }

  async *framesAt(times: Iterable<number>): AsyncGenerator<Frame | null, void, unknown> {
    const { offset } = this;
    const shifted = (function* () {
      for (const time of times) yield time + offset + HAIR;
    })();
    for await (const sample of this.sink.samplesAtTimestamps(shifted)) yield sample && (await this.wrap(sample));
  }

  async frameAt(time: number): Promise<Frame | null> {
    const sample = await this.sink.getSample(time + this.offset + HAIR);
    return sample && this.wrap(sample);
  }

  async entries(): Promise<readonly number[]> {
    const packets = new EncodedPacketSink(this.track);
    const options = { metadataOnly: true };
    const times: number[] = [];
    for (let key = await packets.getFirstKeyPacket(options); key; key = await packets.getNextKeyPacket(key, options)) times.push(key.timestamp - this.offset);
    return times;
  }

  async efforts(): Promise<readonly Effort[]> {
    const found: (Effort & { key: boolean })[] = [];
    for await (const packet of new EncodedPacketSink(this.track).packets(undefined, undefined, { metadataOnly: true }))
      found.push({ time: packet.timestamp - this.offset, bytes: packet.byteLength, key: packet.type === 'key' });
    // Whole pictures come at regular intervals and tell nothing about what is going on. The frames around them do.
    const around = (i: number) => (found[i] && !found[i].key ? found[i].bytes : 0);
    return found.map(({ time, bytes, key }, i) => ({ time, bytes: key ? Math.min(bytes, (around(i - 1) + around(i + 1)) / 2) : bytes })).sort((a, b) => a.time - b.time);
  }

  dispose() {
    this.input.dispose();
  }
}

/**
 * Pictures shown one after the other, each of which can be gone to directly. Smaller or differently shaped ones are
 * fitted into the first one's size.
 *
 * Photos take up some fifty megabytes each once they are decoded, so only the latest is kept.
 */
class Pictures implements MediaFile {
  readonly width: number;
  readonly height: number;
  readonly frameRate: number;
  readonly audio = null;
  private latest: { index: number; image: Promise<ImageBitmap>; users: number } | null = null;

  constructor(
    size: { width: number; height: number },
    /** When each picture begins. */
    private readonly starts: readonly number[],
    readonly duration: number,
    private readonly decode: (index: number) => Promise<ImageBitmap>,
    private readonly release = () => {},
  ) {
    ({ width: this.width, height: this.height } = size);
    this.frameRate = liveliest(starts);
  }

  private indexAt(time: number) {
    let index = 0;
    while (index + 1 < this.starts.length && this.starts[index + 1] <= time + HAIR) index++;
    return index;
  }

  private leave(entry: NonNullable<Pictures['latest']>) {
    if (--entry.users === 0) void entry.image.then((image) => image.close(), () => {});
  }

  private async load(index: number): Promise<Frame> {
    if (this.latest?.index !== index) {
      if (this.latest) this.leave(this.latest);
      this.latest = { index, image: this.decode(index), users: 1 };
    }
    const entry = this.latest;
    entry.users++;
    const image = await entry.image;
    const time = this.starts[index];
    return {
      time,
      duration: (this.starts[index + 1] ?? this.duration) - time,
      draw: (context: Context2D, width: number, height: number) => {
        // See-through parts are shown on white, as most pages do.
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, width, height);
        const scale = Math.min(width / image.width, height / image.height);
        const [w, h] = [image.width * scale, image.height * scale];
        context.drawImage(image, (width - w) / 2, (height - h) / 2, w, h);
      },
      close: () => this.leave(entry),
    };
  }

  async *frames(from = 0, to = Infinity) {
    for (let i = this.indexAt(from); i < this.starts.length && this.starts[i] < to; i++) yield await this.load(i);
  }

  async *framesAt(times: Iterable<number>) {
    for (const time of times) yield await this.load(this.indexAt(time));
  }

  frameAt(time: number) {
    return this.load(this.indexAt(time));
  }

  async entries() {
    return null;
  }

  async efforts() {
    return null;
  }

  dispose() {
    if (this.latest) this.leave(this.latest);
    this.latest = null;
    this.release();
  }
}

async function openGif(blob: Blob): Promise<MediaFile> {
  const gif = new GifDecoder(new Uint8Array(await blob.arrayBuffer()));
  const { width, height, times, duration } = gif;
  const decode = async (index: number) => createImageBitmap(new ImageData(new Uint8ClampedArray(gif.render(index).buffer as ArrayBuffer), width, height));
  // The decoder also lists the end of the last picture.
  return new Pictures({ width, height }, [...times.slice(0, -1)], duration, decode);
}

/** Checks each picture on the way, so that a broken one is noticed now and not halfway through an export. */
async function openPictures(files: readonly Blob[]): Promise<MediaFile> {
  let size: { width: number; height: number } | null = null;
  for (const file of files) {
    const image = await createImageBitmap(file);
    size ??= { width: image.width, height: image.height };
    image.close();
  }
  return new Pictures(size!, files.map((_, i) => i * STILL_SECONDS), files.length * STILL_SECONDS, (index) => createImageBitmap(files[index]));
}

/** Minimal description of ImageDecoder, which TypeScript does not ship yet. */
interface ImageDecoderLike {
  tracks: { ready: Promise<void>; selectedTrack: { animated: boolean; frameCount: number } | null };
  completed: Promise<void>;
  decode(options: { frameIndex: number }): Promise<{ image: VideoFrame }>;
  close(): void;
}
declare const ImageDecoder: { new (init: { data: ReadableStream; type: string }): ImageDecoderLike; isTypeSupported(type: string): Promise<boolean> } | undefined;

/** Animated WebP, PNG and AVIF, where the browser can take them apart. */
async function openAnimation(blob: Blob): Promise<MediaFile | null> {
  if (typeof ImageDecoder === 'undefined' || !(await ImageDecoder.isTypeSupported(blob.type))) return null;
  const decoder = new ImageDecoder({ data: blob.stream(), type: blob.type });
  try {
    await decoder.completed;
    await decoder.tracks.ready;
    const track = decoder.tracks.selectedTrack;
    if (track?.animated && track.frameCount > 1) {
      const starts: number[] = [];
      let size = { width: 0, height: 0 };
      let time = 0;
      // Only a decoded picture tells how long it lasts.
      for (let i = 0; i < track.frameCount; i++) {
        const { image } = await decoder.decode({ frameIndex: i });
        if (i === 0) size = { width: image.displayWidth, height: image.displayHeight };
        starts.push(time);
        time += (image.duration ?? 100_000) / 1e6;
        image.close();
      }
      const decode = async (frameIndex: number) => {
        const { image } = await decoder.decode({ frameIndex });
        try {
          return await createImageBitmap(image);
        } finally {
          image.close();
        }
      };
      return new Pictures(size, starts, time, decode, () => decoder.close());
    }
  } catch {
    // It may still do as a still picture.
  }
  decoder.close();
  return null;
}

const isGif = async (blob: Blob) => new TextDecoder().decode(await blob.slice(0, 4).arrayBuffer()) === 'GIF8';

export async function openMedia(files: readonly Blob[]): Promise<MediaFile> {
  const [first] = files;
  if (!first || first.size === 0) throw new OpenError('empty');
  if (files.length === 1 && (await isGif(first))) {
    try {
      return await openGif(first);
    } catch (cause) {
      throw new OpenError('broken', { cause });
    }
  }
  if (files.every((file) => file.type.startsWith('image/'))) {
    const animation = files.length === 1 ? await openAnimation(first) : null;
    if (animation) return animation;
    try {
      return await openPictures(files);
    } catch (cause) {
      throw new OpenError('broken', { cause });
    }
  }
  try {
    return await VideoFile.open(first);
  } catch (error) {
    throw error instanceof OpenError ? error : new OpenError('broken', { cause: error });
  }
}
