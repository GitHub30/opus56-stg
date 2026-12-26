import { segmentSound } from '../media/sound.ts';
import { running } from '../media/speaker.ts';
import type { MediaFile } from '../media/source.ts';
import type { Segments } from './timeline.ts';

/** How far ahead sound is prepared, in seconds. */
const AHEAD = 1.5;

/** Plays the sound of the edited result during preview. */
export class Sound {
  private context: AudioContext | null = null;
  private nodes = new Set<AudioBufferSourceNode>();
  private run = 0;

  constructor(private readonly audio: NonNullable<MediaFile['audio']>) {}

  /** Starts at a source time. Resolves to a clock that counts output seconds from there. */
  async start(segments: Segments, from: number): Promise<(() => number) | null> {
    const run = ++this.run;
    const [rate, channels] = await Promise.all([this.audio.track.getSampleRate(), this.audio.track.getNumberOfChannels()]);
    // Some devices refuse unusual rates, in which case the browser converts on the way out.
    this.context ??= new AudioContext();
    const { context } = this;
    if (!(await running(context)) || run !== this.run) return null;

    const origin = context.currentTime + 0.08;
    void this.feed(segments, from, origin, Math.min(2, channels), rate, run).catch((error: unknown) => console.warn(error));
    return () => context.currentTime - origin;
  }

  private async feed(segments: Segments, from: number, origin: number, channels: number, rate: number, run: number) {
    const context = this.context!;
    let at = origin;
    for (const segment of segments) {
      if (segment.cut || segment.end <= from) continue;
      for await (const { samples, sampleRate } of segmentSound(this.audio, segment, from, channels, rate)) {
        while (run === this.run && at - context.currentTime > AHEAD) await new Promise((resolve) => setTimeout(resolve, 100));
        if (run !== this.run) return;
        const length = samples[0].length;
        const buffer = context.createBuffer(channels, length, sampleRate);
        samples.forEach((channel, c) => buffer.copyToChannel(channel as Float32Array<ArrayBuffer>, c));
        const node = context.createBufferSource();
        node.buffer = buffer;
        node.connect(context.destination);
        const late = Math.max(0, context.currentTime - at);
        if (late < length / sampleRate) node.start(at + late, late);
        this.nodes.add(node);
        node.onended = () => this.nodes.delete(node);
        at += length / sampleRate;
      }
    }
  }

  stop() {
    this.run++;
    for (const node of this.nodes) node.stop();
    this.nodes.clear();
  }

  dispose() {
    this.stop();
    void this.context?.close();
    this.context = null;
  }
}
