import { AudioSample, type AudioEncodingConfig, AudioSampleSource } from 'mediabunny';
import type { Heard } from './tap.worklet.ts';
import tapUrl from './tap.worklet.ts?worker&url';

/** Seconds that every piece waits. What comes after it tells whether it was late, or only its delivery. */
const PATIENCE = 1;
/** Pieces that wait at most, about a minute. Usually it is a second, but as long as there is no picture, all of them do. */
const MOST = 3000;
/** Seconds that sound and picture may be apart. Bringing them together can be heard, as a gap or a jump. */
const APART = 0.04;

export interface Piece extends Heard {
  /** When the page got it, in seconds by its own clock. */
  arrived: number;
}

/** Samples of a piece, from `first` up to `last`, and the second of the file at which they begin. */
export interface Part {
  at: number;
  piece: Piece;
  first: number;
  last: number;
}

/** What is recorded between two pauses, in seconds by the clock of the page. */
interface Take {
  from: number;
  to: number;
  /** When the file would have begun without any pauses. Null as long as there was no picture. */
  zero: number | null;
}

/**
 * Finds the place of every piece of sound in the file. The pictures go by the clock of the page. The sound has a clock of
 * its own, which may be a little faster or slower, and a busy page gets it late. So it goes on without a gap for as long
 * as it is about where it should be.
 */
export class Arrangement {
  private takes: Take[] = [{ from: -Infinity, to: Infinity, zero: null }];
  private waiting: Piece[] = [];
  /** How far the clock of the page is ahead of that of the sound. */
  private ahead = Infinity;
  /** Samples that are in the file. */
  private written = 0;
  /** The take whose sound was put to its picture. */
  private settled: Take | null = null;

  constructor(private readonly sampleRate: number) {}

  /** A picture has just come in. `timestamp` is its place in the file. */
  see(now: number, timestamp: number) {
    const take = this.takes.at(-1)!;
    // Some come late, none too early.
    take.zero = Math.min(take.zero ?? Infinity, now - timestamp);
  }

  /** Nothing that is heard from now on is wanted. */
  pause(now: number) {
    const take = this.takes.at(-1)!;
    take.to = Math.min(take.to, now);
  }

  resume(now: number) {
    this.takes.push({ from: now, to: Infinity, zero: null });
  }

  /** Takes in a piece, and gives back whatever has waited long enough. */
  add(piece: Piece): Part[] {
    this.waiting.push(piece);
    if (this.waiting.length > MOST) this.waiting.shift();
    return this.release(piece.arrived - PATIENCE);
  }

  /** All that is left. */
  finish(): Part[] {
    return this.release(null);
  }

  /** `until`: when the latest one arrived that is to be given back. */
  private release(until: number | null): Part[] {
    const parts: Part[] = [];
    for (let piece = this.waiting[0]; piece && (until === null || piece.arrived <= until); piece = this.waiting[0]) {
      const ahead = Math.min(...this.waiting.map(({ arrived, end }) => arrived - end));
      // At the end, only few come after it.
      this.ahead = until === null ? Math.min(ahead, this.ahead) : ahead;
      const end = piece.end + this.ahead;
      const start = end - piece.data.length / 2 / this.sampleRate;
      const latest = this.takes.at(-1)!;
      // The first picture takes a while. If there was a pause before it, there will be none.
      if (until !== null && latest.zero === null && latest.from < end) break;
      this.waiting.shift();
      const takes = this.takes.filter(({ from, to }) => from < end && to > start);
      for (const take of takes) parts.push(...this.place(piece, start, end, take));
      while (this.takes.length > 1 && this.takes[0].to <= end) this.takes.shift();
    }
    return parts;
  }

  private place(piece: Piece, start: number, end: number, take: Take): Part[] {
    const { sampleRate } = this;
    if (take.zero === null) return [];
    const from = Math.max(start, take.from);
    let first = Math.round((from - start) * sampleRate);
    const last = Math.round((Math.min(end, take.to) - start) * sampleRate);
    const apart = Math.round((from - take.zero) * sampleRate) - this.written;
    if (take !== this.settled || Math.abs(apart) > APART * sampleRate) {
      // Either there is silence up to here, or the beginning is left out.
      if (apart > 0) this.written += apart;
      else first -= apart;
      this.settled = first < last ? take : null;
    }
    if (first >= last) return [];
    const at = this.written / sampleRate;
    this.written += last - first;
    return [{ at, piece, first, last }];
  }
}

const now = () => performance.now() / 1000;

/** Most seconds to wait for the rest, which comes at once unless the page is very busy. */
const LAST_WAIT = 5;

/** A node that hears whatever is connected to it, for a recording. */
export async function createTap(context: AudioContext): Promise<AudioWorkletNode> {
  await context.audioWorklet.addModule(tapUrl);
  const tap = new AudioWorkletNode(context, 'tap', { channelCount: 2, channelCountMode: 'explicit' });
  // It is silent, but not every browser runs what leads nowhere.
  tap.connect(context.destination);
  return tap;
}

/** The sound of a recording. Libraries drop it when the page is busy, and fill in silence when it is a moment late. */
export class SoundSource {
  readonly track: AudioSampleSource;
  /** Rejects when it cannot be written. */
  readonly errorPromise: Promise<never>;
  private fail!: (error: unknown) => void;
  private complete!: () => void;
  private readonly completed = new Promise<void>((resolve) => (this.complete = resolve));
  private readonly arrangement: Arrangement;

  constructor(
    private readonly tap: AudioWorkletNode, config: AudioEncodingConfig,
    /** Seconds from when something can be seen until it is in the file. Sound takes no time. */
    private readonly lag: number,
  ) {
    this.track = new AudioSampleSource(config);
    this.errorPromise = new Promise((_, reject) => (this.fail = reject));
    this.arrangement = new Arrangement(tap.context.sampleRate);
  }

  start() {
    this.tap.port.onmessage = ({ data }: MessageEvent<Heard>) => {
      void this.write(this.arrangement.add({ ...data, arrived: now() }));
      if (data.last) this.complete();
    };
  }

  /** A picture is on its way into the file. */
  see(timestamp: number) {
    this.arrangement.see(now() - this.lag, timestamp);
  }

  pause() {
    this.arrangement.pause(now());
  }

  resume() {
    this.arrangement.resume(now());
  }

  /** Writes everything that was heard up to now, some of which may still be on its way. */
  async stop() {
    this.pause();
    this.tap.port.postMessage(null);
    // Without sound, there will be no answer.
    const timer = window.setTimeout(this.complete, this.tap.context.state === 'running' ? LAST_WAIT * 1000 : 0);
    await this.completed;
    window.clearTimeout(timer);
    this.tap.port.onmessage = null;
    await this.write(this.arrangement.finish());
  }

  /** Forgets about it. */
  cancel() {
    this.tap.port.onmessage = null;
  }

  private async write(parts: readonly Part[]) {
    try {
      // The library puts them in order.
      await Promise.all(parts.map(async ({ at, piece: { data }, first, last }) => {
        const middle = data.length / 2;
        const planes = [data.subarray(first, last), data.subarray(middle + first, middle + last)];
        const both = new Float32Array((last - first) * 2);
        planes.forEach((plane, i) => both.set(plane, i * plane.length));
        const sample = new AudioSample({ data: both, format: 'f32-planar', numberOfChannels: 2, sampleRate: this.tap.context.sampleRate, timestamp: at });
        try {
          await this.track.add(sample);
        } finally {
          sample.close();
        }
      }));
    } catch (error) {
      this.fail(error);
    }
  }
}
