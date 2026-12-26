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
  /** Average frames per second. */
  readonly frameRate: number;
  readonly audio: { track: InputAudioTrack; offset: number } | null;
  /** Frames in order, starting with the one that is on screen at `from`. Each has to be closed. */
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

class VideoFile implements MediaFile {
  readonly audio: MediaFile['audio'];
  private readonly sink: VideoSampleSink;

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
      const [width, height, offset, end, stats] = await Promise.all([
        track.getDisplayWidth(), track.getDisplayHeight(), track.getFirstTimestamp(), track.computeDuration(), track.computePacketStats(200),
      ]);
      const duration = end - offset;
      if (!(duration > 0) || !(width > 0) || !(height > 0)) throw new OpenError('empty');
      return new VideoFile(input, track, audio && (await audio.canDecode()) ? audio : null, offset, width, height, duration, stats.averagePacketRate || 30);
    } catch (error) {
      input.dispose();
      throw error;
    }
  }

  private wrap(sample: VideoSample): Frame {
    return {
      time: Math.max(0, sample.timestamp - this.offset),
      duration: sample.duration,
      draw: (context, width, height) => sample.draw(context, 0, 0, width, height),
      close: () => sample.close(),
    };
  }

  async *frames(from = 0, to = Infinity): AsyncGenerator<Frame, void, unknown> {
    for await (const sample of this.sink.samples(from + this.offset, to + this.offset)) yield this.wrap(sample);
  }

  async *framesAt(times: Iterable<number>): AsyncGenerator<Frame | null, void, unknown> {
    const { offset } = this;
    const shifted = (function* () {
      for (const time of times) yield time + offset;
    })();
    for await (const sample of this.sink.samplesAtTimestamps(shifted)) yield sample && this.wrap(sample);
  }

  async frameAt(time: number): Promise<Frame | null> {
    const sample = await this.sink.getSample(time + this.offset);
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

/** Shared by the sources that can go to any picture directly. */
abstract class PictureSource implements MediaFile {
  abstract readonly width: number;
  abstract readonly height: number;
  abstract readonly duration: number;
  readonly audio = null;
  /** Start of every picture. */
  protected abstract readonly starts: readonly number[];
  protected abstract picture(index: number): Promise<Pick<Frame, 'draw' | 'close'>>;
  abstract dispose(): void;

  get frameRate() {
    return this.starts.length / this.duration;
  }

  private indexAt(time: number) {
    let index = 0;
    while (index + 1 < this.starts.length && this.starts[index + 1] <= time + 1e-4) index++;
    return index;
  }

  private async load(index: number): Promise<Frame> {
    const time = this.starts[index];
    return { time, duration: (this.starts[index + 1] ?? this.duration) - time, ...(await this.picture(index)) };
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
}

class GifFile extends PictureSource {
  readonly width: number;
  readonly height: number;
  readonly duration: number;
  protected readonly starts: readonly number[];
  private readonly surface: OffscreenCanvas;

  constructor(private readonly decoder: GifDecoder) {
    super();
    this.width = decoder.width;
    this.height = decoder.height;
    this.duration = decoder.duration;
    // The decoder also lists the end of the last picture.
    this.starts = [...decoder.times.slice(0, -1)];
    this.surface = new OffscreenCanvas(this.width, this.height);
  }

  protected async picture(index: number) {
    const pixels = this.decoder.render(index);
    const context = this.surface.getContext('2d')!;
    // A GIF without a background is shown on white, as most pages do.
    context.putImageData(new ImageData(new Uint8ClampedArray(pixels.buffer as ArrayBuffer), this.width, this.height), 0, 0);
    context.globalCompositeOperation = 'destination-over';
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, this.width, this.height);
    context.globalCompositeOperation = 'source-over';
    const image = await createImageBitmap(this.surface);
    return { draw: (target: Context2D, width: number, height: number) => target.drawImage(image, 0, 0, width, height), close: () => image.close() };
  }

  dispose() {}
}

/**
 * Pictures shown one after the other. Smaller or differently shaped ones are fitted into the first one's size.
 *
 * Photos take up some fifty megabytes each once they are decoded, so only the latest is kept.
 */
class Pictures extends PictureSource {
  readonly width: number;
  readonly height: number;
  private latest: { index: number; image: Promise<ImageBitmap>; users: number } | null = null;

  constructor(
    size: { width: number; height: number },
    protected readonly starts: readonly number[],
    readonly duration: number,
    private readonly decode: (index: number) => Promise<ImageBitmap>,
    private readonly release = () => {},
  ) {
    super();
    ({ width: this.width, height: this.height } = size);
  }

  private leave(entry: NonNullable<Pictures['latest']>) {
    if (--entry.users === 0) void entry.image.then((image) => image.close(), () => {});
  }

  protected async picture(index: number) {
    if (this.latest?.index !== index) {
      if (this.latest) this.leave(this.latest);
      this.latest = { index, image: this.decode(index), users: 1 };
    }
    const entry = this.latest;
    entry.users++;
    const image = await entry.image;
    return {
      draw: (context: Context2D, width: number, height: number) => {
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, width, height);
        const scale = Math.min(width / image.width, height / image.height);
        const [w, h] = [image.width * scale, image.height * scale];
        context.drawImage(image, (width - w) / 2, (height - h) / 2, w, h);
      },
      close: () => this.leave(entry),
    };
  }

  dispose() {
    if (this.latest) this.leave(this.latest);
    this.latest = null;
    this.release();
  }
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
      return new GifFile(new GifDecoder(new Uint8Array(await first.arrayBuffer())));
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
