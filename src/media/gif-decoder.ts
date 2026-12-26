/** A GIF reader: parses every frame up front and composites them on demand. */

export class GifError extends Error {}

interface RawFrame {
  x: number;
  y: number;
  width: number;
  height: number;
  interlaced: boolean;
  /** Centiseconds, as browsers show it. */
  delay: number;
  disposal: number;
  transparent: number;
  palette: Uint32Array;
  minCodeSize: number;
  /** Position of the first data block. */
  data: number;
}

const OPAQUE = 0xff000000;
/** Snapshots kept so that seeking backwards does not start from the first frame again. */
const SNAPSHOT_BYTES = 256 * 1024 * 1024;

export class GifDecoder {
  readonly width: number;
  readonly height: number;
  readonly frames: readonly RawFrame[];
  /** Start of each frame in seconds, plus the end of the last. */
  readonly times: Float64Array;

  private readonly canvas: Uint32Array<ArrayBuffer>;
  private restore: Uint32Array | null = null;
  private shown = -1;
  private readonly snapshots = new Map<number, Uint32Array>();
  private readonly snapshotEvery: number;

  constructor(private readonly bytes: Uint8Array) {
    const b = bytes;
    const u16 = (p: number) => b[p] | (b[p + 1] << 8);
    const magic = String.fromCharCode(...b.subarray(0, 6));
    if (magic !== 'GIF89a' && magic !== 'GIF87a') throw new GifError('not a GIF');
    this.width = u16(6);
    this.height = u16(8);
    if (!this.width || !this.height || this.width * this.height > 1 << 28) throw new GifError('bad dimensions');
    let p = 13;
    const table = (at: number, size: number) => {
      if (at + size * 3 > b.length) throw new GifError('truncated');
      const colors = new Uint32Array(256).fill(OPAQUE);
      for (let i = 0; i < size; i++)
        colors[i] = (OPAQUE | (b[at + i * 3 + 2] << 16) | (b[at + i * 3 + 1] << 8) | b[at + i * 3]) >>> 0;
      return colors;
    };
    let globalTable: Uint32Array | null = null;
    if (b[10] & 0x80) {
      const size = 2 << (b[10] & 7);
      globalTable = table(p, size);
      p += size * 3;
    }

    const frames: RawFrame[] = [];
    let delay = 0;
    let disposal = 0;
    let transparent = -1;
    const skipBlocks = () => {
      while (p < b.length && b[p] !== 0) p += b[p] + 1;
      p++;
    };
    while (p < b.length) {
      const kind = b[p++];
      if (kind === 0x3b) break;
      if (kind === 0x21) {
        const label = b[p++];
        if (label === 0xf9 && b[p] === 4) {
          disposal = (b[p + 1] >> 2) & 7;
          transparent = b[p + 1] & 1 ? b[p + 4] : -1;
          delay = u16(p + 2);
        }
        skipBlocks();
      } else if (kind === 0x2c) {
        if (p + 9 >= b.length) break;
        const flags = b[p + 8];
        const frame = { x: u16(p), y: u16(p + 2), width: u16(p + 4), height: u16(p + 6) };
        p += 9;
        let palette = globalTable;
        if (flags & 0x80) {
          const size = 2 << (flags & 7);
          palette = table(p, size);
          p += size * 3;
        }
        const minCodeSize = b[p++];
        const data = p;
        skipBlocks();
        if (frame.width && frame.height && minCodeSize >= 1 && minCodeSize <= 11)
          frames.push({
            ...frame, interlaced: (flags & 0x40) !== 0,
            // Browsers treat 0 and 1 as 10 centiseconds.
            delay: delay < 2 ? 10 : delay,
            disposal, transparent, palette: palette ?? new Uint32Array(256).fill(OPAQUE), minCodeSize, data,
          });
        delay = 0;
        disposal = 0;
        transparent = -1;
      } else if (kind !== 0) break;
    }
    if (!frames.length) throw new GifError('no frames');
    this.frames = frames;
    this.times = new Float64Array(frames.length + 1);
    frames.forEach((f, i) => (this.times[i + 1] = this.times[i] + f.delay / 100));
    this.canvas = new Uint32Array(this.width * this.height);
    const room = Math.max(1, Math.floor(SNAPSHOT_BYTES / this.canvas.byteLength));
    this.snapshotEvery = Math.max(8, Math.ceil(frames.length / room));
  }

  get duration(): number {
    return this.times[this.frames.length];
  }

  indexAt(t: number): number {
    let lo = 0;
    let hi = this.frames.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.times[mid] <= t + 1e-6) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  /** The composited picture at `index`, as RGBA. Valid until the next call. */
  render(index: number): Uint32Array<ArrayBuffer> {
    const target = Math.max(0, Math.min(this.frames.length - 1, index));
    if (target < this.shown || this.shown < 0) {
      let from = -1;
      for (const at of this.snapshots.keys()) if (at <= target && at > from) from = at;
      if (from >= 0) this.canvas.set(this.snapshots.get(from)!);
      else this.canvas.fill(0);
      this.shown = from;
      this.restore = null;
    }
    while (this.shown < target) this.advance();
    return this.canvas;
  }

  private advance(): void {
    const previous = this.shown >= 0 ? this.frames[this.shown] : null;
    if (previous?.disposal === 2) {
      const right = Math.min(this.width, previous.x + previous.width);
      for (let y = previous.y; y < Math.min(this.height, previous.y + previous.height); y++)
        if (right > previous.x) this.canvas.fill(0, y * this.width + previous.x, y * this.width + right);
    } else if (previous?.disposal === 3 && this.restore) this.canvas.set(this.restore);

    const frame = this.frames[++this.shown];
    this.restore = frame.disposal === 3 ? this.canvas.slice() : null;
    this.draw(frame);
    // Only frames that stay on screen can be resumed from: the others need what was there before them.
    if (this.shown % this.snapshotEvery === 0 && frame.disposal < 2 && !this.snapshots.has(this.shown))
      this.snapshots.set(this.shown, this.canvas.slice());
  }

  private draw(frame: RawFrame): void {
    const { width, height, x, y, palette, transparent, interlaced } = frame;
    const pixels = this.unpack(frame);
    const rowOf = interlaced ? interlacedRows(height) : null;
    for (let row = 0; row < height; row++) {
      const targetY = y + (rowOf ? rowOf[row] : row);
      if (targetY >= this.height) continue;
      const to = targetY * this.width + x;
      const visible = Math.min(width, this.width - x);
      for (let i = 0, from = row * width; i < visible; i++, from++) {
        const index = pixels[from];
        if (index !== transparent) this.canvas[to + i] = palette[index & 255];
      }
    }
  }

  private unpack({ data, minCodeSize, width, height, transparent }: RawFrame): Uint16Array {
    const total = width * height;
    // Pixels a truncated file never delivered stay transparent.
    const out = new Uint16Array(total).fill(transparent >= 0 ? transparent : 0);
    const b = this.bytes;
    const clear = 1 << minCodeSize;
    const prefix = new Uint16Array(4096);
    const suffix = new Uint8Array(4096);
    const length = new Uint16Array(4097);
    for (let i = 0; i < clear; i++) {
      suffix[i] = i;
      length[i] = 1;
    }
    let p = data;
    let block = 0;
    let accumulator = 0;
    let bits = 0;
    let size = minCodeSize + 1;
    let next = clear + 2;
    let previous = -1;
    let at = 0;
    while (at < total) {
      while (bits < size) {
        if (block === 0) {
          block = b[p++] ?? 0;
          if (block === 0) return out;
        }
        accumulator |= (b[p++] ?? 0) << bits;
        bits += 8;
        block--;
      }
      const code = accumulator & ((1 << size) - 1);
      accumulator >>>= size;
      bits -= size;
      if (code === clear) {
        size = minCodeSize + 1;
        next = clear + 2;
        previous = -1;
        continue;
      }
      if (code === clear + 1) return out;
      if (previous < 0) {
        if (code >= clear) return out;
        out[at++] = code;
        previous = code;
        continue;
      }
      if (code > next || (code === next && next >= 4096)) return out;
      const known = code < next;
      const source = known ? code : previous;
      const runLength = length[source] + (known ? 0 : 1);
      let cursor = source;
      let end = at + length[source] - 1;
      let first = 0;
      for (; ; end--) {
        first = suffix[cursor];
        if (end < total) out[end] = first;
        if (cursor < clear) break;
        cursor = prefix[cursor];
      }
      if (!known && at + runLength - 1 < total) out[at + runLength - 1] = first;
      if (next < 4096) {
        prefix[next] = previous;
        suffix[next] = first;
        length[next] = length[previous] + 1;
        next++;
        if (next === 1 << size && size < 12) size++;
      }
      at += runLength;
      previous = code;
    }
    return out;
  }
}

function interlacedRows(height: number): Uint16Array {
  const rows = new Uint16Array(height);
  let i = 0;
  for (const [start, step] of [[0, 8], [4, 8], [2, 4], [1, 2]]) for (let y = start; y < height; y += step) rows[i++] = y;
  return rows;
}
