import { describe, expect, it } from 'vitest';
import { guessRhythm, Outlook, type Rhythm } from '~/export/outlook.ts';

describe('outlook', () => {
  const watch = (sizes: (i: number) => number, rhythm: Rhythm | null = null, limit = 1000) => {
    const outlook = new Outlook({ limit, rhythm });
    let bytes = 0;
    for (let i = 0; i < 100; i++) {
      bytes += sizes(i);
      outlook.add(bytes, (i + 1) / 100);
      if (outlook.lost) return { outlook, bytes, after: i + 1 };
    }
    return { outlook, bytes, after: null };
  };
  /** Most of what happens is over after a fifth of the time, as in many recordings. */
  const busyStart = (scale: number) => (i: number) => scale * (i ? (i < 20 ? 20 : 2) : 100);

  it('gives up early only when even a quiet rest would not save the file', () => {
    const { after, outlook } = watch(() => 40);
    expect(after).toBeLessThan(20);
    expect(outlook.total()).toBeCloseTo(4000, -1);
    expect(watch(() => 9).after).toBeNull();
    expect(watch(busyStart(1)).after).toBeNull();
    expect(watch((i) => (i ? 2 : 1100)).after).toBe(1);
    // Just over the limit: it must not look as if the same settings might do after all.
    expect(watch((i) => (i ? 0.01 : 1000)).outlook.total()).toBe(1030);
  });

  it('guesses from the recording itself where the clip is busy', () => {
    // Ten seconds with ten frames each. Something happens in the third and in the last one.
    const efforts = Array.from({ length: 100 }, (_, i) => ({ time: i / 10, bytes: i === 0 ? 50_000 : (i >= 20 && i < 30) || i >= 90 ? 4000 : 10 }));
    const whole = [{ start: 0, end: 10, cut: false, speed: 1 }] as Parameters<typeof guessRhythm>[1];
    const guess = guessRhythm(efforts, whole)!;
    expect(guess(0.2)).toBeLessThan(0.05);
    expect(guess(0.3)).toBeCloseTo(0.48, 1);
    expect(guess(0.9)).toBeCloseTo(0.54, 1);
    expect(guess(1)).toBe(1);
    for (let i = 1; i <= 50; i++) expect(guess(i / 50)).toBeGreaterThanOrEqual(guess((i - 1) / 50));
    // Without the last second, everything happens in the third one.
    const shorter = guessRhythm(efforts, [{ ...whole[0], end: 9 }, { ...whole[0], start: 9, cut: true }] as typeof whole)!;
    expect(shorter(0.21)).toBeLessThan(0.05);
    expect(shorter(0.34)).toBeGreaterThan(0.9);
    // Fast-forwarded, the quiet second between two busy ones takes no time.
    const faster = guessRhythm(efforts, [{ ...whole[0], end: 3 }, { ...whole[0], start: 3, end: 9, speed: 6 }, { ...whole[0], start: 9 }] as typeof whole)!;
    expect(faster(0.75)).toBeCloseTo(0.5, 0);
    expect(guessRhythm([{ time: 0, bytes: 100 }], whole)).toBeNull();
  });

  it('does not take a quiet start for a small file when more is to come', () => {
    // Nearly everything is in the second half, as the recording tells beforehand.
    const late = (i: number) => (i === 0 ? 100 : i < 50 ? 2 : 38);
    const guess: Rhythm = (done) => (done < 0.5 ? done * 0.1 : 0.05 + (done - 0.5) * 1.9);
    const early = new Outlook({ limit: 1000, guess });
    let bytes = 0;
    for (let i = 0; i < 40; i++) early.add((bytes += late(i)), (i + 1) / 100);
    expect(early.total()).toBeGreaterThan(1500);
    expect(early.total(null)).toBeLessThan(300);
    // But a guess may be wrong, so nothing is given up because of it alone.
    expect(early.lost).toBe(false);
  });

  it('knows that an encoder keeps to its bitrate', () => {
    const early = new Outlook({ limit: 1000, pace: 1000 });
    let bytes = 0;
    for (let i = 0; i < 10; i++) early.add((bytes += 25), (i + 1) / 100);
    expect(early.total()).toBeCloseTo(250 + 900, 0);
  });

  it('is slower to give up when it was told that forecasts are often off', () => {
    /** Goes on for as long as it takes to lose hope, at a pace that would lead to `total`. */
    const after = (total: number, leeway?: number) => {
      const outlook = new Outlook({ limit: 1000, rhythm: (done) => done, leeway });
      for (let i = 1; i <= 100; i++) {
        outlook.add((total * i) / 100, i / 100);
        if (outlook.lost) return i;
      }
      return null;
    };
    expect(after(1200)).toBeLessThan(25);
    // Only the limit itself counts then.
    expect(after(1200, 0.25)).toBe(84);
    expect(after(1500, 0.25)).toBeLessThan(25);
    expect(after(900, 0.25)).toBeNull();
  });

  it('knows better once a file of the clip has been finished', () => {
    const rhythm = watch(busyStart(1)).outlook.learn();
    expect([rhythm(0.01), rhythm(0.2), rhythm(0.6), rhythm(1)].map((v) => Math.round(v * 540))).toEqual([0, 380, 460, 540]);
    // 640 bytes in all, of which a naive forecast would have made 2000 after a fifth of the time.
    const early = new Outlook({ limit: 1000, rhythm });
    let bytes = 0;
    for (let i = 0; i < 20; i++) early.add((bytes += busyStart(1)(i)), (i + 1) / 100);
    expect(early.lost).toBe(false);
    expect(early.total()).toBeCloseTo(640, 0);
    expect(early.total(null)).toBeGreaterThan(1900);
    // Twice as much does not fit, and that shows long before the limit has been reached.
    const { after, outlook } = watch(busyStart(2), rhythm);
    expect(after).toBeLessThan(25);
    expect(outlook.total()).toBeCloseTo(1280, 0);
    expect(watch(busyStart(1.5), rhythm).after).toBeNull();
  });
});
