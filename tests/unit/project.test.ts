import { describe, expect, it } from 'vitest';
import {
  cropPixels, cropToRatio, flipProject, newProject, placeAt, turnedSize, turnProject, type Overlay, type Project,
} from '~/editor/project.ts';
import { wrapText } from '~/editor/render.ts';
import { outputDuration } from '~/editor/timeline.ts';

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
