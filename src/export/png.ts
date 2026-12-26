import { ByteSink } from './bytes.ts';

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});

function crc(...parts: Uint8Array[]): number {
  let c = 0xffffffff;
  for (const part of parts) for (let i = 0; i < part.length; i++) c = CRC[(c ^ part[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function u32be(sink: ByteSink, value: number) {
  sink.bytes(Uint8Array.of(value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255));
}
function chunk(sink: ByteSink, name: string, ...data: Uint8Array[]) {
  const tag = new TextEncoder().encode(name);
  u32be(sink, data.reduce((sum, part) => sum + part.length, 0));
  sink.bytes(tag);
  for (const part of data) sink.bytes(part);
  u32be(sink, crc(tag, ...data));
}
const words = (...values: number[]) => {
  const sink = new ByteSink(values.length * 4);
  for (const value of values) u32be(sink, value);
  return sink.take();
};
const halves = (...values: number[]) => Uint8Array.from(values.flatMap((v) => [v >> 8, v & 255]));

/** Prediction that costs least according to PNG's usual rule of thumb: the smallest sum of absolute differences. */
export function filterRows(pixels: Uint8Array, width: number, height: number, depth: number): Uint8Array<ArrayBuffer> {
  const stride = width * depth;
  const out = new Uint8Array((stride + 1) * height);
  const zero = new Uint8Array(stride);
  const tries = [0, 1, 2, 4].map((type) => ({ type, row: new Uint8Array(stride) }));
  for (let y = 0; y < height; y++) {
    const now = pixels.subarray(y * stride, (y + 1) * stride);
    const up = y > 0 ? pixels.subarray((y - 1) * stride, y * stride) : zero;
    let best = tries[0];
    let least = Infinity;
    for (const attempt of tries) {
      const { type, row } = attempt;
      let sum = 0;
      for (let i = 0; i < stride; i++) {
        const left = i >= depth ? now[i - depth] : 0;
        let guess = 0;
        if (type === 1) guess = left;
        else if (type === 2) guess = up[i];
        else if (type === 4) {
          const corner = i >= depth ? up[i - depth] : 0;
          const p = left + up[i] - corner;
          const [a, b, c] = [Math.abs(p - left), Math.abs(p - up[i]), Math.abs(p - corner)];
          guess = a <= b && a <= c ? left : b <= c ? up[i] : corner;
        }
        const value = (now[i] - guess) & 255;
        row[i] = value;
        sum += value < 128 ? value : 256 - value;
        if (sum >= least) break;
      }
      if (sum < least) {
        least = sum;
        best = attempt;
      }
    }
    out[y * (stride + 1)] = best.type;
    out.set(best.row, y * (stride + 1) + 1);
  }
  return out;
}

export async function deflate(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([data]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export interface PngFrame {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Milliseconds. */
  duration: number;
  blend: boolean;
  /** Filtered rows, compressed. */
  data: Uint8Array<ArrayBuffer>;
}

/** Assembles an animated PNG with full colour and transparency. */
export class ApngWriter {
  private readonly sink = new ByteSink(1 << 20);
  private frames = 0;
  private sequence = 0;
  private readonly countAt: number;

  constructor(private readonly width: number, private readonly height: number) {
    const { sink } = this;
    sink.bytes(Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a));
    // Eight bits per channel, colour with alpha.
    chunk(sink, 'IHDR', words(width, height), Uint8Array.of(8, 6, 0, 0, 0));
    this.countAt = sink.length;
    // Rewritten once the number of frames is known. Zero plays: forever.
    chunk(sink, 'acTL', words(0, 0));
  }

  get size(): number {
    return this.sink.length + 12;
  }

  add({ x, y, width, height, duration, blend, data }: PngFrame): void {
    if (this.frames === 0 && (x || y || width !== this.width || height !== this.height)) throw new Error('The first frame fills the picture');
    chunk(this.sink, 'fcTL', words(this.sequence++, width, height, x, y), halves(Math.min(65535, Math.max(1, Math.round(duration))), 1000), Uint8Array.of(0, blend ? 1 : 0));
    if (this.frames++ === 0) chunk(this.sink, 'IDAT', data);
    else chunk(this.sink, 'fdAT', words(this.sequence++), data);
  }

  finish(): Blob {
    chunk(this.sink, 'IEND');
    const file = this.sink.take();
    const count = new ByteSink(20);
    chunk(count, 'acTL', words(this.frames, 0));
    file.set(count.take(), this.countAt);
    return new Blob([file], { type: 'image/png' });
  }
}
