import { effect, signal, type ReadonlySignal } from '@preact/signals';
import type { Frame, MediaFile } from '../media/source.ts';
import type { Project } from './project.ts';
import { renderFrame } from './render.ts';
import { Sound } from './sound.ts';
import { nextKept, outputDuration, toOutput } from './timeline.ts';

/** Behind by more than this, and the clock is set back instead of rushing through frames. */
const SLIP = 0.3;

/** Shows the edited result on a canvas, at any moment or in motion. */
export class Player {
  /** Source seconds. */
  readonly time = signal(0);
  readonly playing = signal(false);
  readonly muted = signal(false);

  private canvas: HTMLCanvasElement | null = null;
  private frame: Frame | null = null;
  /** Bumped to stop whatever is running. */
  private run = 0;
  private wanted: number | null = null;
  private loading = false;
  private closed = false;
  private readonly sound: Sound | null;
  private readonly stopWatching: () => void;

  constructor(
    readonly media: MediaFile,
    private readonly project: ReadonlySignal<Project>,
    /** Whether the crop is applied. Off while it is being adjusted. */
    private readonly cropped: ReadonlySignal<boolean>,
  ) {
    this.sound = media.audio ? new Sound(media.audio) : null;
    this.stopWatching = effect(() => {
      void this.project.value;
      void this.cropped.value;
      this.paint();
    });
  }

  /** When the picture at the playhead came up, in source seconds. On the way back, the one on screen may still be a later one. */
  get since(): number {
    return Math.min(this.time.peek(), this.frame?.time ?? Infinity);
  }

  attach(canvas: HTMLCanvasElement | null) {
    this.canvas = canvas;
    this.paint();
  }

  /** A small picture of what is shown. */
  async poster(width = 160, height = 100): Promise<Blob | null> {
    if (!this.canvas || !this.frame) return null;
    const small = new OffscreenCanvas(width, height);
    const context = small.getContext('2d', { alpha: false })!;
    const scale = Math.max(width / this.canvas.width, height / this.canvas.height);
    const [w, h] = [this.canvas.width * scale, this.canvas.height * scale];
    context.imageSmoothingQuality = 'high';
    context.drawImage(this.canvas, (width - w) / 2, 0, w, h);
    return small.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
  }

  /** Draws the frame at hand again, with the project as it is now. */
  paint() {
    if (!this.canvas || !this.frame) return;
    const context = this.canvas.getContext('2d', { alpha: false })!;
    // In motion, being on time counts for more than fine lines.
    renderFrame(context, this.frame, this.project.peek(), this.media, { cropped: this.cropped.peek(), time: this.time.peek(), quick: this.playing.peek() });
  }

  private show(frame: Frame, time: number) {
    if (this.frame !== frame) this.frame?.close();
    this.frame = frame;
    this.time.value = time;
    this.paint();
  }

  seek(time: number) {
    this.pause();
    // The very end has no picture of its own.
    const clamped = Math.max(0, Math.min(time, this.media.duration - 0.001));
    this.time.value = clamped;
    this.paint();
    this.wanted = clamped;
    if (!this.loading) void this.load();
  }

  /** Decodes the latest wanted moment. While dragging, moments that were already left behind are skipped. */
  private async load() {
    this.loading = true;
    while (this.wanted !== null && !this.closed) {
      const time = this.wanted;
      this.wanted = null;
      const frame = await this.media.frameAt(time).catch((error: unknown) => {
        // The file is closed together with the player, whatever is still being read from it.
        if (!this.closed) console.warn(error);
      });
      if (!frame) continue;
      if (this.closed || this.playing.peek()) frame.close();
      else this.show(frame, this.wanted ?? time);
    }
    this.loading = false;
  }

  toggle() {
    if (this.playing.peek()) this.pause();
    else void this.play();
  }

  /** Takes effect at once, also while playing. */
  mute(on: boolean) {
    this.muted.value = on;
    if (!this.playing.peek()) return;
    this.pause();
    void this.play();
  }

  pause() {
    this.run++;
    this.sound?.stop();
    if (!this.playing.peek()) return;
    this.playing.value = false;
    this.paint();
  }

  /** One frame back or forth, skipping what is cut. */
  step(direction: 1 | -1) {
    const frame = 1 / Math.min(60, this.media.frameRate);
    const { segments } = this.project.peek();
    let time = this.time.peek() + direction * frame;
    if (direction > 0) time = nextKept(segments, time) ?? this.time.peek();
    else {
      const segment = segments.find((s) => time >= s.start && time < s.end);
      if (segment?.cut) time = Math.max(0, segment.start - frame / 2);
    }
    this.seek(time);
  }

  async play() {
    const { segments } = this.project.peek();
    const run = ++this.run;
    const total = outputDuration(segments);
    if (total <= 0) return;
    let start = nextKept(segments, this.time.peek());
    if (start === null || toOutput(segments, start) >= total - 0.02) start = nextKept(segments, 0)!;
    this.playing.value = true;

    const from = toOutput(segments, start);
    const audio = this.sound && !this.muted.peek() ? await this.sound.start(segments, start).catch((error: unknown) => (console.warn(error), null)) : null;
    if (run !== this.run) return;
    let origin = performance.now();
    // With sound the audio clock leads: ears notice gaps, eyes forgive a late frame.
    const elapsed = () => (audio ? audio() : (performance.now() - origin) / 1000);
    const stopped = () => run !== this.run;
    let drawnAt = -1;

    try {
      for (const segment of segments) {
        if (segment.cut || segment.end <= start) continue;
        const begin = Math.max(segment.start, start);
        // What begins this shortly before the end was meant to be cut out. The last one would even stay on screen.
        for await (const frame of this.media.frames(begin, segment.end - 0.002)) {
          const time = Math.max(frame.time, begin);
          const due = toOutput(segments, time) - from;
          while (!stopped() && elapsed() < due - 0.004) await new Promise(requestAnimationFrame);
          if (stopped()) return void frame.close();
          const late = elapsed() - due;
          if (!audio && late > SLIP) origin += late * 1000;
          // Too late to matter, and something was drawn recently: catch up.
          if (late > 0.05 && elapsed() - drawnAt < 0.12) frame.close();
          else {
            this.show(frame, time);
            drawnAt = elapsed();
          }
        }
      }
      while (!stopped() && elapsed() < total - from) await new Promise(requestAnimationFrame);
    } catch (error) {
      if (!stopped()) console.warn(error);
    }
    if (!stopped()) this.pause();
  }

  dispose() {
    this.closed = true;
    this.pause();
    this.stopWatching();
    this.frame?.close();
    this.frame = null;
    this.sound?.dispose();
  }
}
