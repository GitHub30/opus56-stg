import { AudioSampleSink } from 'mediabunny';
import { hearable, Stretcher } from './stretch.ts';
import type { Segment } from '../editor/timeline.ts';
import type { MediaFile } from './source.ts';

export interface Pcm {
  /** One array per channel. */
  samples: Float32Array[];
  sampleRate: number;
}

/** Fades this long hide the click of a waveform that starts or stops abruptly at a cut. */
const FADE = 0.004;

/** Up to here, sound is left as it is. */
const KNEE = 0.8;
/** Several channels may add up to more than there is room for. The loudest moments are bent, so that they need not be cut off. */
const bend = (value: number) => {
  const over = Math.abs(value) - KNEE;
  return over > 0 ? Math.sign(value) * (KNEE + (1 - KNEE) * Math.tanh(over / (1 - KNEE))) : value;
};

/**
 * Surround sound for two speakers, as loud as browsers play it. Decoders hand over the front ones first, then the centre,
 * where voices come from, the bass, and those at the sides and behind.
 */
export function toStereo([left, right, ...others]: Float32Array[]): Float32Array[] {
  const out = [left.slice(), right.slice()];
  const add = (plane: Float32Array, side: number) => {
    for (let i = 0; i < plane.length; i++) out[side][i] += plane[i] * Math.SQRT1_2;
  };
  // Four are two pairs. The bass of more than five is meant for a speaker of its own.
  const centre = others.length === 2 ? undefined : others.shift();
  if (others.length > 2) others.shift();
  if (centre) for (const side of [0, 1]) add(centre, side);
  others.forEach((plane, i) => add(plane, i % 2));
  return out.map((plane) => plane.map(bend));
}

/**
 * The sound of one kept segment as it is heard in the result: from the right place, at the right speed, and exactly as
 * long as the picture, whatever gaps the source has.
 */
export async function* segmentSound(
  audio: NonNullable<MediaFile['audio']>, segment: Segment, from: number, channels: number, sampleRate: number,
): AsyncGenerator<Pcm, void, unknown> {
  const begin = Math.max(segment.start, from);
  const wanted = Math.round((segment.end - begin) * sampleRate);
  const result = Math.round(((segment.end - begin) / segment.speed) * sampleRate);
  if (wanted <= 0) return;
  let sent = 0;

  function* emit(samples: Float32Array[]): Generator<Pcm> {
    const length = Math.min(samples[0].length, result - sent);
    if (length <= 0) return;
    const fade = Math.min(Math.round(FADE * sampleRate), result >> 1);
    const out = samples.map((channel) => {
      const part = channel.slice(0, length);
      for (let i = 0; i < length && sent + i < fade; i++) part[i] *= (sent + i) / fade;
      for (let i = Math.max(0, result - fade - sent); i < length; i++) part[i] *= Math.max(0, (result - 1 - sent - i) / fade);
      return part;
    });
    sent += length;
    yield { samples: out, sampleRate };
  }
  function* silence(length: number) {
    while (length > 0) {
      const part = Math.min(length, sampleRate);
      yield* emit(Array.from({ length: channels }, () => new Float32Array(part)));
      length -= part;
    }
  }

  if (!hearable(segment.speed)) {
    yield* silence(result);
    return;
  }

  const stretcher = segment.speed === 1 ? null : new Stretcher(channels, sampleRate, segment.speed);
  /** Position in the segment, in source samples. */
  let position = 0;
  const feed = function* (samples: Float32Array[]) {
    if (stretcher) yield* emit(stretcher.push(samples));
    else yield* emit(samples);
  };
  const sink = new AudioSampleSink(audio.track);
  for await (const sample of sink.samples(begin + audio.offset, segment.end + audio.offset)) {
    try {
      const at = Math.round((sample.timestamp - audio.offset - begin) * sampleRate);
      const all = Array.from({ length: sample.numberOfChannels }, (_, plane) => {
        const data = new Float32Array(sample.numberOfFrames);
        sample.copyTo(data, { planeIndex: plane, format: 'f32-planar' });
        return data;
      });
      const planes = all.length > 2 && channels === 2 ? toStereo(all) : all;
      // Skip what lies before the segment, and fill holes, so sound and picture stay together. Differences below
      // a few milliseconds are rounding.
      let skip = Math.max(0, position - at);
      if (Math.abs(position - at) < sampleRate * 0.005) skip = 0;
      else if (at > position) {
        const gap = Math.min(at, wanted) - position;
        for (let left = gap; left > 0; left -= sampleRate) yield* feed(Array.from({ length: channels }, () => new Float32Array(Math.min(left, sampleRate))));
        position += gap;
      }
      const length = Math.min(sample.numberOfFrames - skip, wanted - position);
      if (length <= 0) continue;
      position += length;
      yield* feed(Array.from({ length: channels }, (_, c) => (planes[c] ?? planes[0]).subarray(skip, skip + length)));
    } finally {
      sample.close();
    }
  }
  if (stretcher) yield* emit(stretcher.finish());
  yield* silence(result - sent);
}
