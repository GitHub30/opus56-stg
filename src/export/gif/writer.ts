import { type GifFrame, padPalette, paletteBits, SHARED_COLORS } from '../../engine/types.ts';
import { ByteSink } from '../bytes.ts';

/** Longest delay a frame can hold, in centiseconds. */
export const MAX_DELAY = 65535;

export interface Placement {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Centiseconds. */
  delay: number;
}

/** Assembles a GIF89a that loops forever. */
export class GifWriter {
  private readonly sink = new ByteSink(1 << 20);

  constructor(width: number, height: number, globalRgb: Uint8Array | null) {
    const { sink } = this;
    sink.ascii('GIF89a');
    sink.u16(width);
    sink.u16(height);
    if (globalRgb) {
      const table = padPalette(globalRgb, SHARED_COLORS + 1);
      sink.u8(0xf0 | (paletteBits(SHARED_COLORS + 1) - 1));
      sink.u8(0);
      sink.u8(0);
      sink.bytes(table);
    } else {
      sink.u8(0x70);
      sink.u8(0);
      sink.u8(0);
    }
    sink.bytes(Uint8Array.of(0x21, 0xff, 11));
    sink.ascii('NETSCAPE2.0');
    sink.bytes(Uint8Array.of(3, 1, 0, 0, 0));
  }

  get size(): number {
    return this.sink.length + 1;
  }

  add({ x, y, width, height, delay }: Placement, frame: GifFrame): void {
    const { sink } = this;
    // Graphic control: leave the frame in place, the next one draws over it.
    sink.bytes(Uint8Array.of(0x21, 0xf9, 4, 0x04 | (frame.transparent >= 0 ? 1 : 0)));
    sink.u16(Math.min(MAX_DELAY, delay));
    sink.u8(Math.max(0, frame.transparent));
    sink.u8(0);
    sink.u8(0x2c);
    sink.u16(x);
    sink.u16(y);
    sink.u16(width);
    sink.u16(height);
    if (frame.palette) {
      sink.u8(0x80 | (paletteBits(frame.palette.length / 3) - 1));
      sink.bytes(frame.palette);
    } else sink.u8(0);
    sink.bytes(frame.image);
  }

  /** Holds the picture for longer, with a frame that changes nothing. */
  pause(delay: number): void {
    // One transparent pixel: minimum code size 2, then clear, 0, end in three-bit codes.
    this.add({ x: 0, y: 0, width: 1, height: 1, delay }, { palette: null, transparent: 0, image: Uint8Array.of(2, 2, 0x44, 0x01, 0) });
  }

  finish(): Uint8Array<ArrayBuffer> {
    this.sink.u8(0x3b);
    return this.sink.take();
  }
}
