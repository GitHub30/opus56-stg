import { describe, expect, it } from 'vitest';
import { Stretcher } from '~/media/stretch.ts';

const RATE = 48000;
const tone = (frequency: number, seconds: number) =>
  Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => 0.6 * Math.sin((2 * Math.PI * frequency * i) / RATE));
const join = (parts: Float32Array[]) => {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};
const frequencyOf = (samples: Float32Array) => {
  let crossings = 0;
  for (let i = 1; i < samples.length; i++) if (samples[i - 1] < 0 && samples[i] >= 0) crossings++;
  return crossings / (samples.length / RATE);
};
function stretch(input: Float32Array, speed: number, chunk: number) {
  const stretcher = new Stretcher(1, RATE, speed);
  const parts: Float32Array[] = [];
  for (let i = 0; i < input.length; i += chunk) parts.push(stretcher.push([input.subarray(i, i + chunk)])[0]);
  parts.push(stretcher.finish()[0]);
  return join(parts);
}

describe('stretching sound', () => {
  for (const speed of [0.5, 0.8, 1.25, 2, 2.5])
    it(`keeps the pitch and hits the length at ${speed}×`, () => {
      const out = stretch(tone(440, 2), speed, 1024);
      expect(out.length).toBe(Math.round((2 * RATE) / speed));
      // The very end fades into silence, so it is left out of the measurement.
      const middle = out.subarray(2000, out.length - 4000);
      expect(Math.abs(frequencyOf(middle) - 440)).toBeLessThan(6);
      const loudness = Math.sqrt(middle.reduce((sum, v) => sum + v * v, 0) / middle.length);
      expect(loudness).toBeGreaterThan(0.38);
      expect(loudness).toBeLessThan(0.46);
    });

  it('does not depend on how the input is sliced', () => {
    const input = tone(300, 0.7);
    expect(stretch(input, 1.5, 333)).toEqual(stretch(input, 1.5, 9000));
  });

  it('survives inputs shorter than one window', () => {
    for (const length of [0, 1, 100, 1000]) {
      const out = stretch(tone(440, length / RATE), 2, 64);
      expect(out.length).toBe(Math.round(length / 2));
      expect(out.every(Number.isFinite)).toBe(true);
    }
  });
});
