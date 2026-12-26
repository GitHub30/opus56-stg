import { describe, expect, it } from 'vitest';
import { Arrangement, type Part, type Piece } from '../../src/recorder/sound.ts';

/** A tenth of what is usual, to be done sooner. */
const RATE = 4800;
const SIZE = 102;
const LENGTH = SIZE / RATE;

/**
 * Pieces of a sound that says at any time how late it is: every sample is the second in which it was heard, by the clock
 * of the page.
 */
function* pieces(from: number, to: number, { speed = 1, ahead = 5, late = 0.001 as number | ((at: number) => number), gap = [Infinity, 0] } = {}): Generator<Piece> {
  // `gap`: when the sound stops coming in, and for how long.
  for (let i = 0; ; i++) {
    let start = from + (i * LENGTH) / speed;
    if (start >= gap[0]) start += gap[1];
    const end = start + LENGTH / speed;
    if (end > to) return;
    const data = new Float32Array(SIZE * 2);
    for (let n = 0; n < SIZE; n++) data[n] = data[SIZE + n] = start + n / RATE / speed;
    yield { end: (i + 1) * LENGTH - ahead, data, last: false, arrived: end + (typeof late === 'number' ? late : late(end)) };
  }
}

const furthest = (apart: readonly number[]) => apart.reduce((most, a) => (Number.isNaN(a) ? most : Math.max(most, Math.abs(a))), 0);

/** Runs a recording that begins at second 10 by the clock of the page, and lays its sound out as it is in the file. */
function record(sound: Iterable<Piece>, act: (now: number, arrangement: Arrangement) => void = (now, a) => a.see(now, now - 10)) {
  const arrangement = new Arrangement(RATE);
  const parts: Part[] = [];
  for (const piece of sound) {
    if (piece.arrived >= 10) act(piece.arrived, arrangement);
    parts.push(...arrangement.add(piece));
  }
  parts.push(...arrangement.finish());
  const last = parts.at(-1)!;
  const file = new Float32Array(Math.round(last.at * RATE) + last.last - last.first).fill(Number.NaN);
  let [end, gaps] = [0, 0];
  for (const { at, piece, first, last } of parts) {
    const begin = Math.round(at * RATE);
    // Nothing is ever written twice.
    expect(begin).toBeGreaterThanOrEqual(end);
    if (begin > end) gaps++;
    file.set(piece.data.subarray(first, last), begin);
    end = begin + last - first;
  }
  /** How far the sound at each moment of the file is from its picture, in seconds. */
  const apart = [...file].map((heard, i) => heard - 10 - i / RATE);
  return { file, gaps, parts, apart, worst: furthest(apart) };
}

describe('the sound of a recording', () => {
  it('begins with the first picture and has no gaps', () => {
    const { file, gaps, worst } = record(pieces(9.7, 15));
    expect(gaps).toBe(0);
    expect(file.length / RATE).toBeGreaterThan(4.95);
    // It comes a thousandth of a second late, as everything does.
    expect(worst).toBeLessThan(0.002);
  });

  it('is not torn apart when it arrives late', () => {
    let seed = 1;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const { gaps, worst } = record(pieces(9.7, 20, { late: () => random() * 0.06 }));
    expect(gaps).toBe(0);
    expect(worst).toBeLessThan(0.01);
  });

  it('does not lose anything while the page is busy for seconds', () => {
    // Everything between second 12 and 15 arrives at once.
    const { file, gaps, worst } = record(pieces(9.7, 20, { late: (t) => (t > 12 && t < 15 ? 15 - t : 0.001) }));
    expect(gaps).toBe(0);
    expect(worst).toBeLessThan(0.002);
    expect(file.length / RATE).toBeGreaterThan(9.95);
  });

  it('is silent for as long as nothing came in', () => {
    const { apart, gaps, worst } = record(pieces(9.7, 20, { gap: [14, 0.3] }));
    expect(gaps).toBe(1);
    expect(worst).toBeLessThan(0.03);
    const silent = apart.map((a, i) => (Number.isNaN(a) ? i / RATE : 0)).filter(Boolean);
    expect(silent[0]).toBeCloseTo(4, 1);
    expect(silent.at(-1)! - silent[0]).toBeCloseTo(0.3, 2);
  });

  it('stays with the picture although its clock is slower or faster, without being touched often', () => {
    // A thousandth is ten times as much as is usual.
    for (const speed of [0.999, 1.001]) {
      const { parts, worst } = record(pieces(9.7, 130, { speed }));
      expect(worst, `${speed}`).toBeLessThan(0.045);
      const touched = parts.filter(({ at, first, last }, i) => i > 0 && (first > 0 || Math.round((at - parts[i - 1].at) * RATE) > parts[i - 1].last - parts[i - 1].first) && last > first);
      expect(touched.length, `${speed}`).toBeLessThanOrEqual(3);
      expect(touched.length, `${speed}`).toBeGreaterThanOrEqual(2);
    }
  });

  it('leaves out what was heard during a pause, and goes on with the picture', () => {
    // Pictures come 30 times a second. The recorder takes out the pause to the nearest picture.
    const paused = [12.345, 14.567];
    const zero = 10 + Math.round((paused[1] - paused[0]) * 30) / 30;
    const did = [false, false];
    const { file, apart } = record(pieces(9.7, 18), (now, arrangement) => {
      if (now >= paused[0] && !did[0]) arrangement.pause(paused[0]), (did[0] = true);
      if (now >= paused[1] && !did[1]) arrangement.resume(paused[1]), (did[1] = true);
      if (now < paused[0]) arrangement.see(now, now - 10);
      else if (now >= paused[1]) arrangement.see(now, now - zero);
    });
    expect([...file].some((heard) => heard > paused[0] + 0.002 && heard < paused[1] - 0.002)).toBe(false);
    expect(file.length / RATE).toBeCloseTo(18 - zero, 1);
    const [before, after] = [apart.slice(0, 2 * RATE), apart.slice(3 * RATE)];
    expect(furthest(before)).toBeLessThan(0.002);
    expect(furthest(after.map((a) => a - (zero - 10)))).toBeLessThan(0.002);
  });

  it('waits for the first picture, and keeps nothing if there is none', () => {
    const arrangement = new Arrangement(RATE);
    for (const piece of pieces(9.7, 13)) expect(arrangement.add(piece)).toEqual([]);
    expect(arrangement.finish()).toEqual([]);
  });

  it('has everything from the beginning when the first picture takes longer than usual', () => {
    // It was taken at second 10, but the encoder was not ready before second 13.
    const { gaps, worst, parts } = record(pieces(9.7, 16), (now, arrangement) => now > 13 && arrangement.see(now, now - 10));
    expect(gaps).toBe(0);
    expect(parts[0].at).toBeLessThan(0.002);
    expect(worst).toBeLessThan(0.002);
  });

  it('does not wait for a picture that can no longer come', () => {
    const arrangement = new Arrangement(RATE);
    arrangement.pause(10.1);
    arrangement.resume(11);
    let ready = 0;
    for (const piece of pieces(9.7, 16)) {
      if (piece.arrived > 11) arrangement.see(piece.arrived, piece.arrived - 11);
      ready += arrangement.add(piece).length;
    }
    // All but the last second.
    expect(ready * LENGTH).toBeCloseTo(4, 1);
  });

  it('does not pile up forever when there are no pictures', () => {
    const arrangement = new Arrangement(RATE);
    for (const piece of pieces(10, 100)) arrangement.add(piece);
    arrangement.see(100, 90);
    const seconds = arrangement.finish().length * LENGTH;
    expect(seconds).toBeGreaterThan(60);
    expect(seconds).toBeLessThan(65);
  });
});
