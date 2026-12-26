import { describe, expect, it } from 'vitest';
import {
  cropPixels, cropToRatio, flipProject, newProject, overlaysOn, placeAt, turnedSize, turnProject, type Overlay, type Project,
} from '~/editor/project.ts';
import { wrapText } from '~/editor/render.ts';
import { outputDuration, outputFrames, setSpeed, wholeSource } from '~/editor/timeline.ts';
import { randomizer } from './helpers.ts';

const overlay = (change: Partial<Overlay>): Overlay => ({
  id: 'a', kind: 'mosaic', x: 0.1, y: 0.2, w: 0.3, h: 0.1, start: 0, end: 5, color: '#000000', size: 5, by: 'user', ...change,
});
const close = (a: object, b: object) => {
  for (const key of ['x', 'y', 'w', 'h'] as const) expect((a as never)[key], key).toBeCloseTo((b as never)[key], 10);
};
const twice = (project: Project, times: number, change: (p: Project) => Project) => Array.from({ length: times }).reduce<Project>((p) => change(p), project);

describe('project', () => {
  const base: Project = {
    ...newProject(5), crop: { x: 0.1, y: 0.2, w: 0.5, h: 0.6 },
    overlays: [overlay({ path: { t: [0, 1], dx: [0, 0.1], dy: [0, 0.2] } }), overlay({ id: 'b', kind: 'arrow', w: -0.05, h: 0.3 })],
  };

  it('comes back to itself after four turns, two flips, or a flip that is turned around', () => {
    for (const result of [
      twice(base, 4, turnProject), twice(base, 2, flipProject),
      flipProject(turnProject(flipProject(turnProject(base)))),
    ]) {
      expect(result.turns).toBe(0);
      expect(result.flip).toBe(false);
      close(result.crop!, base.crop!);
      result.overlays.forEach((o, i) => {
        close(o, base.overlays[i]);
        close(placeAt(o, 0.5), placeAt(base.overlays[i], 0.5));
      });
    }
  });

  it('turns clockwise', () => {
    const turned = turnProject({ ...newProject(5), overlays: [overlay({ x: 0, y: 0, w: 0.2, h: 0.1 })] });
    // The top left corner of the picture is now at the top right.
    close(turned.overlays[0], { x: 0.9, y: 0, w: 0.1, h: 0.2 });
    expect(turned.turns).toBe(1);
    expect(turnedSize(turned, 1920, 1080)).toEqual({ width: 1080, height: 1920 });
  });

  it('keeps an arrow pointing at the same thing', () => {
    const arrow = { ...newProject(5), overlays: [overlay({ kind: 'arrow', x: 0.2, y: 0.2, w: 0.3, h: 0 })] };
    const { x, y, w, h } = turnProject(arrow).overlays[0];
    close({ x, y, w, h }, { x: 0.8, y: 0.2, w: 0, h: 0.3 });
    const flipped = flipProject(arrow).overlays[0];
    close(flipped, { x: 0.8, y: 0.2, w: -0.3, h: 0 });
  });

  it('hides in every export what was hidden in the player at any moment', () => {
    const random = randomizer(11);
    const least = 1.1e-3;
    for (const rate of [12, 24, 25, 30, 60])
      for (const fps of [10, 15, 25, 30, 60])
        for (const speed of [0.25, 1, 1.5, 4]) {
          // Many files round when their pictures begin.
          const starts = Array.from({ length: 5 * rate + 1 }, (_, i) => Math.round((i / rate) * 1000) / 1000);
          const cover = { start: 1 + random(), end: 3 + random() };
          const now = { ...newProject(5), overlays: [overlay(cover)] };
          for (const { time, source } of outputFrames(setSpeed(wholeSource(5), { start: 0, end: 5 }, speed), fps, rate)) {
            const picture = starts.findLastIndex((start) => start <= source + 1e-3);
            const [begun, next] = [starts[picture], starts[picture + 1] ?? 5];
            const isHidden = overlaysOn(now, begun, time, rate).length > 0;
            const what = `${rate} → ${fps} fps, ${speed}×, ${cover.start}–${cover.end}, picture of ${begun}`;
            if (cover.start < next - least && cover.end > begun + least) expect(isHidden, what).toBe(true);
            // And not much more than that.
            if (cover.start > next + least || cover.end < begun - least) expect(isHidden, what).toBe(false);
          }
        }
  });

  it('never puts two captions on top of each other that follow each other', () => {
    const captions = [0, 1, 2].map((i) => overlay({ id: String(i), kind: 'text', start: i * 1.017, end: (i + 1) * 1.017 }));
    const now = { ...newProject(3), overlays: captions };
    for (const rate of [10, 25, 30])
      for (const { time, source } of outputFrames(wholeSource(3), 30, rate))
        expect(overlaysOn(now, Math.floor(source * rate) / rate, time, rate), `${rate} fps at ${time}`).toEqual([captions[Math.floor(time / 1.017)]]);
  });

  it('comes and goes in time while nothing moves', () => {
    const now = { ...newProject(60), overlays: [overlay({ start: 20.01, end: 30.02 })] };
    // One picture stays from the tenth second to the end.
    const shown = (time: number) => overlaysOn(now, 10, time, 30).length > 0;
    expect([10, 20, 20.02, 30, 30.03].map(shown)).toEqual([false, false, true, true, false]);
  });

  it('crops to whole pixels inside the frame', () => {
    for (let i = 0; i < 200; i++) {
      const [x, y] = [Math.random(), Math.random()];
      const crop = { x, y, w: Math.random() * (1 - x), h: Math.random() * (1 - y) };
      const box = cropPixels({ ...newProject(1), crop }, 1279, 801);
      expect(box.width).toBeGreaterThan(0);
      expect(box.height).toBeGreaterThan(0);
      expect(box.x + box.width).toBeLessThanOrEqual(1279);
      expect(box.y + box.height).toBeLessThanOrEqual(801);
    }
    const square = cropToRatio(1, 1600, 900);
    expect(cropPixels({ ...newProject(1), crop: square }, 1600, 900)).toEqual({ x: 350, y: 0, width: 900, height: 900 });
  });

  it('starts from the automatic cut', () => {
    const cut = newProject(10, { mode: 'cut', ranges: [{ start: 0, end: 2 }, { start: 9, end: 10 }] });
    expect(outputDuration(cut.segments)).toBeCloseTo(7);
    const masked = newProject(10, { mode: 'mask', ranges: [{ start: 0, end: 10 }], box: { x: 0.6, y: 0.5, w: 0.4, h: 0.5 } });
    expect(outputDuration(masked.segments)).toBe(10);
    const [cover] = masked.overlays;
    expect(cover).toMatchObject({ kind: 'fill', by: 'app', start: 0, end: 10 });
    expect(cover.x).toBeLessThan(0.6);
    expect(cover.y).toBeLessThan(0.5);
    expect(cover.x + cover.w).toBe(1);
  });

  it('moves an overlay along its path and stops at the ends', () => {
    const moving = overlay({ path: { t: [1, 2, 4], dx: [0, 0.1, 0.1], dy: [0, 0, -0.2] } });
    expect(placeAt(moving, 0).x).toBeCloseTo(0.1);
    expect(placeAt(moving, 1.5).x).toBeCloseTo(0.15);
    expect(placeAt(moving, 3).y).toBeCloseTo(0.1);
    expect(placeAt(moving, 9).y).toBeCloseTo(0);
  });

  it('wraps text with and without spaces', () => {
    const measure = (text: string) => [...text].length;
    expect(wrapText('one two three', 7, measure, 'en')).toEqual(['one two', 'three']);
    expect(wrapText('設定を開いて保存します。', 6, measure, 'ja').every((line) => measure(line) <= 7)).toBe(true);
    expect(wrapText('設定を開いて保存します。', 6, measure, 'ja').join('')).toBe('設定を開いて保存します。');
    expect(wrapText('abcdefghij', 4, measure, 'en')).toEqual(['abcd', 'efgh', 'ij']);
    expect(wrapText('a\n\nb', 4, measure, 'en')).toEqual(['a', '', 'b']);
  });
});
