import { signal } from '@preact/signals';
import {
  BufferTarget, getFirstEncodableAudioCodec, getFirstEncodableVideoCodec, MediaStreamAudioTrackSource, MediaStreamVideoTrackSource,
  Mp4OutputFormat, Output, Quality, StreamTarget, WebMOutputFormat, type VideoSample,
} from 'mediabunny';
import { createRecordingFile } from '../storage/recordings.ts';
import { type AutoCutPlan, planAutoCut, type Sighting } from './autocut.ts';
import { analysisSize, detectCurtain } from './curtain.ts';

export interface Recording {
  file: Blob;
  /** Name in private storage, or null when the recording is only in memory. */
  stored: string | null;
  plan: AutoCutPlan;
  duration: number;
}

export interface RecorderOptions {
  video: MediaStreamVideoTrack;
  audio: MediaStreamAudioTrack | null;
  frameRate: number;
  /** Look for the app in the footage. Off for the camera and the whiteboard, which cannot show it. */
  watch: boolean;
}

/** Shortest time between two looks, in seconds. Looking costs a few milliseconds of main-thread time. */
const LOOK_EVERY = 0.045;
/** Coming back to press Stop takes a few seconds. A longer stay is more likely deliberate. */
const LONGEST_TAIL = 20;
const MOST_PIXELS = 3840 * 2160;

export class Recorder {
  readonly elapsed = signal(0);
  readonly paused = signal(false);
  /** Rejects when recording breaks down on its own. */
  readonly failed: Promise<never>;

  private readonly output: Output;
  private readonly sources: (MediaStreamVideoTrackSource | MediaStreamAudioTrackSource)[];
  private readonly finishFile: () => Promise<{ file: Blob; stored: string | null }>;
  private readonly discardFile: () => Promise<unknown>;
  private readonly looker: Looker | null;
  /** When the page came back into view, in file time. Only set for a surface the page is not part of. */
  private returned: number | null = null;
  private readonly tabOrWindow: boolean;
  private length = 0;

  private constructor(parts: {
    output: Output;
    sources: Recorder['sources'];
    finishFile: Recorder['finishFile'];
    discardFile: Recorder['discardFile'];
    looker: Looker | null;
    tabOrWindow: boolean;
  }) {
    this.output = parts.output;
    this.sources = parts.sources;
    this.finishFile = parts.finishFile;
    this.discardFile = parts.discardFile;
    this.looker = parts.looker;
    this.tabOrWindow = parts.tabOrWindow;
    // The library wants these promises to be handled from the start.
    this.failed = Promise.race(this.sources.map((source) => source.errorPromise)) as Promise<never>;
    this.failed.catch(() => undefined);
    if (this.looker) document.addEventListener('visibilitychange', this.onVisibility);
  }

  static async start({ video, audio, frameRate, watch }: RecorderOptions): Promise<Recorder> {
    const { width = 1920, height = 1080, displaySurface } = video.getSettings();
    const shrink = Math.min(1, Math.sqrt(MOST_PIXELS / (width * height)));
    const size = { width: Math.round((width * shrink) / 2) * 2, height: Math.round((height * shrink) / 2) * 2 };
    const videoCodec = await getFirstEncodableVideoCodec(['avc', 'vp9', 'vp8', 'av1'], size);
    if (!videoCodec) throw new Error('This browser cannot encode video');
    const mp4 = videoCodec === 'avc';
    const audioCodec = audio && (await getFirstEncodableAudioCodec(mp4 ? ['aac', 'opus'] : ['opus']));

    const stored = await createRecordingFile(mp4 ? 'mp4' : 'webm');
    const memory = stored ? null : new BufferTarget();
    const target = stored ? new StreamTarget(stored.writable, { chunked: true, chunkSize: 4 * 1024 * 1024 }) : memory!;
    const format = mp4 ? new Mp4OutputFormat({ fastStart: false }) : new WebMOutputFormat();
    const output = new Output({ format, target });
    const type = mp4 ? 'video/mp4' : 'video/webm';

    // Assigned below. Frames only arrive after start(), when it is there.
    let recorder!: Recorder;
    const looker = watch ? new Looker(width, height) : null;
    const videoSource = new MediaStreamVideoTrackSource(
      video,
      {
        codec: videoCodec,
        // The recording is the master copy, so it gets far more data than any export will need.
        quality: new Quality({ bitrate: Math.round(Math.max(4_000_000, size.width * size.height * Math.min(frameRate, 60) * 0.22)) }),
        keyFrameInterval: 1,
        latencyMode: 'realtime',
        contentHint: 'text',
        // A window can be resized while it is recorded.
        sizeChangeBehavior: 'contain',
        transform: size,
        onEncodedSample: (sample) => recorder.see(sample),
      },
      { frameRate },
    );
    output.addVideoTrack(videoSource, { frameRate });
    const sources: Recorder['sources'] = [videoSource];
    if (audio && audioCodec) {
      const audioSource = new MediaStreamAudioTrackSource(audio, { codec: audioCodec, quality: new Quality({ bitrate: 160_000 }) });
      output.addAudioTrack(audioSource);
      sources.push(audioSource);
    }

    recorder = new Recorder({
      output, sources, looker,
      tabOrWindow: watch && (displaySurface === 'browser' || displaySurface === 'window'),
      finishFile: async () => stored
        ? { file: (await stored.read()).slice(0, undefined, type), stored: stored.name }
        : { file: new Blob([memory!.buffer!], { type }), stored: null },
      discardFile: async () => stored?.writable.abort(),
    });
    await output.start();
    return recorder;
  }

  /** Every frame on its way into the file. */
  private see(sample: VideoSample) {
    this.length = sample.timestamp + sample.duration;
    const whole = Math.floor(sample.timestamp);
    if (whole !== this.elapsed.peek()) this.elapsed.value = whole;
    this.looker?.look(sample);
  }

  private readonly onVisibility = () => {
    this.returned = document.visibilityState === 'visible' ? this.length : null;
  };

  pause() {
    for (const source of this.sources) source.pause();
    this.paused.value = true;
  }

  resume() {
    for (const source of this.sources) source.resume();
    this.paused.value = false;
  }

  async stop(): Promise<Recording> {
    document.removeEventListener('visibilitychange', this.onVisibility);
    if (this.length === 0) {
      await this.cancel();
      throw new Error('Nothing was recorded');
    }
    await this.output.finalize();
    const { file, stored } = await this.finishFile();
    const duration = this.length;
    return { file, stored, duration, plan: this.plan(duration) };
  }

  private plan(duration: number): AutoCutPlan {
    if (!this.looker) return { mode: 'none' };
    const plan = planAutoCut(this.looker.sightings, duration);
    const back = this.returned;
    // The app is not in the picture of a tab or another window, but the seconds spent on the way to the Stop button are.
    if (plan.mode !== 'none' || !this.tabOrWindow || back === null || back < 0.7 || duration - back > LONGEST_TAIL) return plan;
    return { mode: 'cut', ranges: [{ start: back, end: duration }], why: 'wait' };
  }

  async cancel(): Promise<void> {
    document.removeEventListener('visibilitychange', this.onVisibility);
    await this.output.cancel().catch(() => undefined);
    await this.discardFile().catch(() => undefined);
  }
}

/** Looks for the curtain in recorded frames, while there is any chance of it being on screen. */
class Looker {
  readonly sightings: Sighting[] = [];
  private readonly canvas: OffscreenCanvas;
  private readonly context: OffscreenCanvasRenderingContext2D;
  private last = -Infinity;

  constructor(width: number, height: number) {
    const size = analysisSize(width);
    this.canvas = new OffscreenCanvas(size.width, Math.min(size.height, height));
    this.context = this.canvas.getContext('2d', { willReadFrequently: true, alpha: false })!;
    this.context.imageSmoothingQuality = 'medium';
  }

  look(sample: VideoSample) {
    const t = sample.timestamp;
    const previous = this.sightings.at(-1);
    // A page in the background is not painted, so it cannot be in the picture.
    if (document.visibilityState === 'hidden') {
      if (previous?.box) this.sightings.push({ t, box: null });
      return;
    }
    if (t - this.last < LOOK_EVERY) return;
    this.last = t;
    const { width, height } = this.canvas;
    sample.draw(this.context, 0, 0, width, height);
    const box = detectCurtain(this.context.getImageData(0, 0, width, height).data, width, height);
    if (box || previous?.box) this.sightings.push({ t, box });
  }
}
