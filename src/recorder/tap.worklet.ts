/** Hears everything that is played to it, and hands it to the page in pieces. Runs beside the page, which may be busy. */

// TypeScript does not know what there is inside of an audio worklet.
declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;
declare const currentTime: number;
declare const sampleRate: number;

export interface Heard {
  /** When it ended, in seconds by the clock of the sound. */
  end: number;
  /** The left channel, and then the right one. */
  data: Float32Array;
  /** Whether nothing comes after it, as was asked for. */
  last: boolean;
}

/** Samples per channel. */
const PIECE = 1024;

class Tap extends AudioWorkletProcessor {
  private data = new Float32Array(PIECE * 2);
  private filled = 0;
  private last = false;

  constructor() {
    super();
    this.port.onmessage = () => (this.last = true);
  }

  process([input]: Float32Array[][], [output]: Float32Array[][]): boolean {
    const { length } = output[0];
    for (const side of [0, 1]) {
      // There is none at all while nothing plays.
      const channel = input[side] ?? input[0];
      if (channel) this.data.set(channel, side * PIECE + this.filled);
    }
    this.filled += length;
    const { data, filled, last } = this;
    if (filled >= PIECE || last) {
      data.copyWithin(filled, PIECE, PIECE + filled);
      this.port.postMessage({ end: currentTime + length / sampleRate, data: data.subarray(0, filled * 2), last } satisfies Heard, [data.buffer]);
      this.data = new Float32Array(PIECE * 2);
      this.filled = 0;
    }
    return !last;
  }
}
registerProcessor('tap', Tap);
