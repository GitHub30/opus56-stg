import { ByteSink } from './bytes.ts';

/** Assembles an animated WebP out of still ones. */
export interface WebpFrame {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Milliseconds. */
  duration: number;
  /** Whether the frame has see-through parts that let the previous picture show. */
  blend: boolean;
  /** A complete still WebP file. */
  file: Uint8Array;
}

/** The chunks of a still file that describe its picture: ALPH and VP8, or VP8L. */
function pictureChunks(file: Uint8Array): { chunks: Uint8Array[]; alpha: boolean } {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const tag = (at: number) => String.fromCharCode(...file.subarray(at, at + 4));
  if (tag(0) !== 'RIFF' || tag(8) !== 'WEBP') throw new Error('Not a WebP file');
  const chunks: Uint8Array[] = [];
  let alpha = false;
  for (let at = 12; at + 8 <= file.length;) {
    const name = tag(at);
    const size = view.getUint32(at + 4, true);
    const end = at + 8 + size + (size & 1);
    if (name === 'ALPH' || name === 'VP8 ' || name === 'VP8L') {
      chunks.push(file.subarray(at, Math.min(end, file.length)));
      // The fifth byte of a lossless picture's header says whether it has an alpha channel.
      if (name === 'ALPH' || (name === 'VP8L' && (file[at + 12] & 0x10) !== 0)) alpha = true;
    }
    at = end;
  }
  if (chunks.length === 0) throw new Error('The WebP file has no picture');
  return { chunks, alpha };
}

export class WebpWriter {
  private readonly frames: Uint8Array[] = [];
  private bytes = 12 + 18 + 14;

  constructor(private readonly width: number, private readonly height: number) {}

  get size(): number {
    return this.bytes;
  }

  add({ x, y, width, height, duration, blend, file }: WebpFrame): void {
    if (x & 1 || y & 1) throw new Error('WebP frames start at even positions');
    const { chunks } = pictureChunks(file);
    const size = 16 + chunks.reduce((sum, chunk) => sum + chunk.length + (chunk.length & 1), 0);
    const sink = new ByteSink(size + 8);
    sink.ascii('ANMF');
    sink.u32(size);
    sink.u24(x >> 1);
    sink.u24(y >> 1);
    sink.u24(width - 1);
    sink.u24(height - 1);
    sink.u24(Math.min(0xffffff, Math.max(1, Math.round(duration))));
    // Bit 1 set: replace what is there. Bit 0 clear: leave the frame in place afterwards.
    sink.u8(blend ? 0 : 2);
    for (const chunk of chunks) {
      sink.bytes(chunk);
      if (chunk.length & 1) sink.u8(0);
    }
    const frame = sink.take();
    this.frames.push(frame);
    this.bytes += frame.length;
  }

  finish(): Blob {
    const head = new ByteSink(64);
    head.ascii('RIFF');
    head.u32(this.bytes - 8);
    head.ascii('WEBP');
    head.ascii('VP8X');
    head.u32(10);
    // Animation and alpha flags.
    head.u32(0x12);
    head.u24(this.width - 1);
    head.u24(this.height - 1);
    head.ascii('ANIM');
    head.u32(6);
    // White background, endless loop.
    head.u32(0xffffffff);
    head.u16(0);
    return new Blob([head.take(), ...(this.frames as Uint8Array<ArrayBuffer>[])], { type: 'image/webp' });
  }
}
