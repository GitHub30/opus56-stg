import { type Area, type Change, type Delta, type Screen, TILE, type Tiles } from '../types.ts';

/** Twin of kernel/src/screen.rs. */
export class ReferenceScreen implements Screen {
  private drawn: Uint32Array<ArrayBuffer> | null = null;
  /** The current picture, where it arrives in tiles. */
  private tiled: Uint32Array<ArrayBuffer> | null = null;
  /** Largest cost that is not worth redrawing. */
  private readonly limit: number;

  constructor(
    readonly width: number,
    readonly height: number,
    tolerance: number,
  ) {
    this.limit = Math.floor(9 * tolerance * tolerance);
  }

  private next(frame: Uint32Array, area: Area): Delta | null {
    const { width, height, limit, drawn } = this;
    if (drawn === null) {
      this.drawn = Uint32Array.from(frame);
      return { x: 0, y: 0, width, height, colors: this.drawn.slice(), mask: null, changed: width * height };
    }
    const mask = new Uint8Array(area.width * area.height);
    let left = Infinity;
    let right = -1;
    let top = -1;
    let bottom = -1;
    let changed = 0;
    for (let y = 0, m = 0; y < area.height; y++) {
      for (let x = 0, i = (area.y + y) * width + area.x; x < area.width; x++, i++, m++) {
        const now = frame[i];
        const before = drawn[i];
        if (now === before) continue;
        const dr = (now & 255) - (before & 255);
        const dg = ((now >> 8) & 255) - ((before >> 8) & 255);
        const db = ((now >> 16) & 255) - ((before >> 16) & 255);
        if (2 * dr * dr + 4 * dg * dg + 3 * db * db <= limit) continue;
        mask[m] = 1;
        drawn[i] = now;
        changed++;
        if (x < left) left = x;
        if (x > right) right = x;
        if (top < 0) top = y;
        bottom = y;
      }
    }
    if (changed === 0) return null;

    const w = right - left + 1;
    const h = bottom - top + 1;
    const colors = new Uint32Array(w * h);
    const part = changed === w * h ? null : new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const from = (area.y + top + y) * width + area.x + left;
      colors.set(frame.subarray(from, from + w), y * w);
      part?.set(mask.subarray((top + y) * area.width + left, (top + y) * area.width + left + w), y * w);
    }
    return { x: area.x + left, y: area.y + top, width: w, height: h, colors, mask: part, changed };
  }

  draw(pixels: Uint32Array): Change | null {
    return this.pack(this.next(pixels, { x: 0, y: 0, width: this.width, height: this.height }));
  }

  drawTiles({ places, pixels }: Tiles): Change | null {
    const { width, height } = this;
    if (places.length === 0) return null;
    this.tiled ??= new Uint32Array(width * height);
    const columns = Math.ceil(width / TILE);
    let [left, right, top, bottom] = [width, 0, height, 0];
    places.forEach((place, i) => {
      const x = (place % columns) * TILE;
      const y = Math.floor(place / columns) * TILE;
      const w = Math.min(TILE, width - x);
      const h = Math.min(TILE, height - y);
      for (let row = 0; row < h; row++) {
        const from = (i * TILE + row) * TILE;
        this.tiled!.set(pixels.subarray(from, from + w), (y + row) * width + x);
      }
      left = Math.min(left, x);
      right = Math.max(right, x + w);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y + h);
    });
    return this.pack(this.next(this.tiled, { x: left, y: top, width: right - left, height: bottom - top }));
  }

  private pack(delta: Delta | null): Change | null {
    if (!delta) return null;
    const { x, y, width, height, colors, mask, changed } = delta;
    if (!mask) return { x, y, width, height, colors, bits: null };
    const packed = new Uint32Array(changed);
    const bits = new Uint8Array((mask.length + 7) >> 3);
    let next = 0;
    for (let i = 0; i < mask.length; i++)
      if (mask[i]) {
        bits[i >> 3] |= 1 << (i & 7);
        packed[next++] = colors[i];
      }
    return { x, y, width, height, colors: packed, bits };
  }

  apply({ x, y, width, height, colors, bits }: Change): void {
    if (this.drawn === null) {
      this.drawn = colors.slice();
      return;
    }
    let next = 0;
    for (let row = 0, bit = 0; row < height; row++)
      for (let column = 0, i = (y + row) * this.width + x; column < width; column++, i++, bit++)
        if (bits === null || bits[bit >> 3] & (1 << (bit & 7))) this.drawn[i] = colors[next++];
  }

  follow(other: ReferenceScreen, area: Area): Delta | null {
    return this.next(other.drawn!, area);
  }

  pixels(): Uint32Array<ArrayBuffer> {
    return this.drawn!.slice();
  }

  free(): void {
    this.drawn = null;
  }
}
