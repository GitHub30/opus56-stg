import { describe, expect, it } from 'vitest';
import { analysisSize, CURTAIN, detectCurtain } from '~/recorder/curtain.ts';

type Rgb = [number, number, number];
const hex = (value: string): Rgb => [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16)) as Rgb;
const STRIPES: Rgb[] = [hex(CURTAIN.ink), hex(CURTAIN.persimmon), hex(CURTAIN.moss)];

class Picture {
  readonly data: Uint8ClampedArray;
  constructor(readonly width: number, readonly height: number, fill: Rgb = [240, 240, 240]) {
    this.data = new Uint8ClampedArray(width * height * 4);
    this.rect(0, 0, width, height, () => fill);
  }
  rect(x0: number, y0: number, w: number, h: number, color: (x: number, y: number) => Rgb) {
    for (let y = Math.max(0, y0); y < Math.min(this.height, y0 + h); y++)
      for (let x = Math.max(0, x0); x < Math.min(this.width, x0 + w); x++) {
        const [r, g, b] = color(x - x0, y - y0);
        this.data.set([r, g, b, 255], (y * this.width + x) * 4);
      }
    return this;
  }
  curtain(x: number, y: number, w: number, h: number, stripe: number) {
    return this.rect(x, y, w, h, (dx) => STRIPES[Math.floor(dx / stripe) % 3]);
  }
  /** Box blur along x, which is what scaling and 4:2:0 chroma do to a vertical edge. */
  soften(radius: number) {
    const source = this.data.slice();
    for (let y = 0; y < this.height; y++)
      for (let x = 0; x < this.width; x++)
        for (let c = 0; c < 3; c++) {
          let sum = 0;
          let n = 0;
          for (let k = -radius; k <= radius; k++) {
            const px = x + k;
            if (px < 0 || px >= this.width) continue;
            sum += source[(y * this.width + px) * 4 + c];
            n++;
          }
          this.data[(y * this.width + x) * 4 + c] = sum / n;
        }
    return this;
  }
  noise(amount: number, seed = 7) {
    let s = seed;
    for (let i = 0; i < this.data.length; i++) {
      if (i % 4 === 3) continue;
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      this.data[i] += ((s / 0x7fffffff) * 2 - 1) * amount;
    }
    return this;
  }
  scale(gain: number, lift = 0) {
    for (let i = 0; i < this.data.length; i++) if (i % 4 !== 3) this.data[i] = this.data[i] * gain + lift;
    return this;
  }
  detect() {
    return detectCurtain(this.data, this.width, this.height);
  }
}

describe('detectCurtain', () => {
  it('finds a full-page curtain and reports where it is', () => {
    const box = new Picture(960, 96).curtain(200, 20, 500, 60, 16).detect()!;
    expect(box).not.toBeNull();
    expect(box.x).toBeCloseTo(200 / 960, 1);
    expect(box.x + box.w).toBeCloseTo(700 / 960, 1);
    expect(box.y).toBeCloseTo(20 / 96, 1);
    expect(box.h).toBeCloseTo(60 / 96, 1);
  });

  it.each([5, 7, 8, 11, 16, 24, 32, 48, 64])('works with stripes of %d analysed pixels', (stripe) => {
    expect(new Picture(960, 96).curtain(0, 0, 960, 96, stripe).soften(1).noise(8).detect()).not.toBeNull();
  });

  it('survives blur, noise and the washed-out tones of an HDR desktop', () => {
    expect(new Picture(960, 96).curtain(0, 0, 960, 96, 14).soften(2).noise(14).detect()).not.toBeNull();
    expect(new Picture(960, 96).curtain(0, 0, 960, 96, 14).scale(0.72, 18).soften(1).detect()).not.toBeNull();
  });

  it('finds a narrow strip that another window left uncovered', () => {
    const picture = new Picture(960, 96).curtain(0, 0, 960, 96, 16);
    picture.rect(0, 0, 640, 96, () => [30, 90, 200]).rect(760, 0, 200, 96, () => [255, 255, 255]);
    expect(picture.detect()).not.toBeNull();
  });

  it('finds the curtain when a panel covers the middle of the page', () => {
    const picture = new Picture(960, 96).curtain(0, 0, 960, 96, 16);
    picture.rect(300, 10, 360, 76, () => [255, 255, 255]);
    const box = picture.detect()!;
    expect(box.w).toBeGreaterThan(0.95);
  });

  it('ignores ordinary screens', () => {
    expect(new Picture(960, 96).detect()).toBeNull();
    expect(new Picture(960, 96, [0, 0, 0]).detect()).toBeNull();
    // random saturated blocks, like a photo grid or a syntax-highlighted editor
    let s = 1;
    const random = () => (s = (s * 48271) % 2147483647) / 2147483647;
    for (let run = 0; run < 200; run++) {
      const picture = new Picture(960, 24, [20, 20, 24]);
      let x = 0;
      while (x < 960) {
        const w = 2 + Math.floor(random() * 40);
        const color: Rgb = [random() * 255, random() * 255, random() * 255];
        picture.rect(x, 0, w, 24, () => color);
        x += w;
      }
      expect(picture.detect()).toBeNull();
    }
  });

  it('ignores tricolours, wrong orders and uneven stripes of the same colours', () => {
    const [ink, persimmon, moss] = STRIPES;
    const paint = (order: Rgb[], widths: number[]) => {
      const picture = new Picture(960, 96);
      let x = 40;
      for (let i = 0; i < 12; i++) {
        const w = widths[i % widths.length];
        picture.rect(x, 0, w, 96, () => order[i % order.length]);
        x += w;
      }
      return picture.detect();
    };
    expect(paint([ink, moss, persimmon], [16])).toBeNull();
    expect(paint([ink, persimmon], [16])).toBeNull();
    expect(paint([ink, persimmon, moss], [6, 40, 14])).toBeNull();
    expect(new Picture(960, 96).curtain(100, 0, 48, 96, 16).detect()).toBeNull();
  });

  it('reads a sensible number of pixels', () => {
    expect(analysisSize(1920)).toEqual({ width: 960, height: 96 });
    expect(analysisSize(800).width).toBe(640);
    expect(analysisSize(5120).width).toBe(1280);
  });
});
