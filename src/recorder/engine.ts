import { signal } from '@preact/signals';
import {
  getFirstEncodableAudioCodec, getFirstEncodableVideoCodec, MediaStreamAudioTrackSource, MediaStreamVideoTrackSource, Mp4OutputFormat, Output,
  Quality, StreamTarget, type VideoSample,
} from 'mediabunny';
import { type Claim, createRecordingFile, type RecordingFile } from '../storage/footage.ts';
import { type AutoCutPlan, planAutoCut, type Sighting } from './autocut.ts';
import { analysisSize, detectCurtain } from './curtain.ts';
import { SoundSource } from './sound.ts';

export interface Recording {
  file: Blob;
  footage: Claim;
  plan: AutoCutPlan;
  /** Why it ended before anybody wanted it to. */
  problem: 'full' | 'broken' | null;
}

export interface RecorderOptions {
  video: MediaStreamVideoTrack;
  /** A track is the second choice, since it does not get through a busy page unharmed. */
  audio: AudioWorkletNode | MediaStreamAudioTrack | null;
  frameRate: number;
  /** Look for the app in the footage. Off for the camera and the whiteboard, which cannot show it. */
  watch: boolean;
}

/** Shortest time between two looks, in seconds. Looking costs a few milliseconds of main-thread time. */
const LOOK_EVERY = 0.045;
/** Seconds that a picture is on its way to this page, compared with sound. */
const WAY = 0.01;
/** Coming back to press Stop takes a few seconds. A longer stay is more likely deliberate. */
const LONGEST_TAIL = 20;
const MOST_PIXELS = 3840 * 2160;

export class Recorder {
  readonly elapsed = signal(0);
  readonly paused = signal(false);
  /** Rejects when recording breaks down on its own. It should be stopped then, which saves what there is. */
  readonly failed: Promise<never>;
  problem: Recording['problem'] = null;
  /** When the page came back into view, in file time. Only set for a surface the page is not part of. */
  private returned: number | null = null;
  private length = 0;

  private constructor(
    readonly file: RecordingFile,
    private readonly output: Output,
    private readonly sources: readonly (MediaStreamVideoTrackSource | MediaStreamAudioTrackSource | SoundSource)[],
    private readonly sound: SoundSource | null,
    private readonly looker: Looker | null,
    private readonly tabOrWindow: boolean,
  ) {
    // The library wants these promises to be handled from the start.
    this.failed = Promise.race([file.failed, ...sources.map((source) => source.errorPromise as Promise<never>)]);
    this.failed.catch(this.note);
    if (looker) document.addEventListener('visibilitychange', this.onVisibility);
  }

  private readonly note = (error: unknown) => {
    console.warn('The recording broke off', error);
    this.problem ??= (error as DOMException).name === 'QuotaExceededError' ? 'full' : 'broken';
  };

  static async start({ video, audio, frameRate, watch }: RecorderOptions): Promise<Recorder> {
    const { width = 1920, height = 1080, displaySurface } = video.getSettings();
    const shrink = Math.min(1, Math.sqrt(MOST_PIXELS / (width * height)));
    const size = { width: Math.round((width * shrink) / 2) * 2, height: Math.round((height * shrink) / 2) * 2 };
    const videoCodec = await getFirstEncodableVideoCodec(['avc', 'vp9', 'vp8', 'av1'], size);
    if (!videoCodec) throw new Error('This browser cannot encode video');
    const audioCodec = audio && (await getFirstEncodableAudioCodec(['aac', 'opus']));

    const file = await createRecordingFile();
    // Written in pieces of a second. Each is complete in itself, so all but the last survives whatever happens.
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'fragmented' }), target: new StreamTarget(file.writable) });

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
    const sources: (MediaStreamVideoTrackSource | MediaStreamAudioTrackSource | SoundSource)[] = [videoSource];
    let sound: SoundSource | null = null;
    if (audio && audioCodec) {
      const config = { codec: audioCodec, quality: new Quality({ bitrate: 160_000 }) };
      if (audio instanceof MediaStreamTrack) {
        const audioSource = new MediaStreamAudioTrackSource(audio, config);
        output.addAudioTrack(audioSource);
        sources.push(audioSource);
      } else {
        // A picture gets into the file with the next frame, which is half a frame away on average.
        sound = new SoundSource(audio, config, WAY + 0.5 / frameRate);
        output.addAudioTrack(sound.track);
        sources.push(sound);
      }
    }

    recorder = new Recorder(file, output, sources, sound, looker, watch && (displaySurface === 'browser' || displaySurface === 'window'));
    try {
      await output.start();
      sound?.start();
    } catch (error) {
      await recorder.cancel();
      throw error;
    }
    return recorder;
  }

  /** Every frame on its way into the file. */
  private see(sample: VideoSample) {
    this.length = sample.timestamp + sample.duration;
    this.sound?.see(sample.timestamp);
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

  /** Null if nothing was recorded. */
  async stop(): Promise<Recording | null> {
    document.removeEventListener('visibilitychange', this.onVisibility);
    for (const source of this.sources) source.pause();
    await this.sound?.stop();
    // If this fails, what has been written so far is still good.
    if (this.length > 0) await this.output.finalize().catch(this.note);
    const file = this.length > 0 ? await this.file.read() : null;
    if (!file) {
      await this.cancel();
      return null;
    }
    return { file, footage: this.file, plan: this.plan(this.length), problem: this.problem };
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
    this.sound?.cancel();
    if (this.output.state !== 'finalized') await this.output.cancel().catch(() => undefined);
    await this.file.discard();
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
