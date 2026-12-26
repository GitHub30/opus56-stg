/** The part of a frame that differs from what is already on screen. */
export interface Delta {
  x: number;
  y: number;
  width: number;
  height: number;
  /** The rectangle's pixels, packed as 0xAABBGGRR. */
  colors: Uint32Array<ArrayBuffer>;
  /** 1 where the pixel changed. Null when all of them did. */
  mask: Uint8Array<ArrayBuffer> | null;
  changed: number;
}

/**
 * Finds what changed between frames, ignoring differences below a tolerance.
 *
 * Decoded video is never perfectly still: every key frame nudges flat areas by a level or two. Those pixels are left
 * alone. Each pixel is compared with the colour it had when it was last drawn, not with the previous frame, so a slow
 * fade still gets through once it adds up, and the picture on screen is never further off than the tolerance.
 */
export class DeltaTracker {
  private drawn: Uint32Array | null = null;
  private readonly limit: number;

  constructor(
    private readonly width: number,
    private readonly height: number,
    tolerance: number,
  ) {
    this.limit = 9 * tolerance * tolerance;
  }

  next(frame: Uint32Array): Delta | null {
    const { width, height, limit } = this;
    if (this.drawn === null) {
      this.drawn = frame.slice();
      return { x: 0, y: 0, width, height, colors: frame.slice(), mask: null, changed: width * height };
    }
    const drawn = this.drawn;
    const mask = new Uint8Array(width * height);
    let left = width;
    let right = -1;
    let top = -1;
    let bottom = -1;
    let changed = 0;
    for (let y = 0, i = 0; y < height; y++) {
      for (let x = 0; x < width; x++, i++) {
        const now = frame[i];
        const before = drawn[i];
        if (now === before) continue;
        const dr = (now & 255) - (before & 255);
        const dg = ((now >> 8) & 255) - ((before >> 8) & 255);
        const db = ((now >> 16) & 255) - ((before >> 16) & 255);
        if (2 * dr * dr + 4 * dg * dg + 3 * db * db <= limit) continue;
        mask[i] = 1;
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
    const full = changed === w * h;
    const part = full ? null : new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const from = (top + y) * width + left;
      colors.set(frame.subarray(from, from + w), y * w);
      if (part) part.set(mask.subarray(from, from + w), y * w);
    }
    return { x: left, y: top, width: w, height: h, colors, mask: part, changed };
  }
}

/** Rebuilds full frames from deltas. */
export class DeltaReplayer {
  readonly frame: Uint32Array<ArrayBuffer>;

  constructor(private readonly width: number, height: number) {
    this.frame = new Uint32Array(width * height);
  }

  apply({ x, y, width, height, colors, mask }: Delta): void {
    for (let row = 0; row < height; row++) {
      const to = (y + row) * this.width + x;
      const from = row * width;
      if (mask === null) this.frame.set(colors.subarray(from, from + width), to);
      else for (let i = 0; i < width; i++) if (mask[from + i] !== 0) this.frame[to + i] = colors[from + i];
    }
  }
}
