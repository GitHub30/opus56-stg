/** A growing little-endian byte buffer. */
export class ByteSink {
  private buffer: Uint8Array<ArrayBuffer>;
  length = 0;

  constructor(capacity = 1 << 16) {
    this.buffer = new Uint8Array(capacity);
  }

  reserve(extra: number): Uint8Array<ArrayBuffer> {
    const needed = this.length + extra;
    if (needed > this.buffer.length) {
      const grown = new Uint8Array(Math.max(needed, this.buffer.length * 2));
      grown.set(this.buffer.subarray(0, this.length));
      this.buffer = grown;
    }
    return this.buffer;
  }

  u8(value: number) {
    this.reserve(1)[this.length++] = value;
  }

  u16(value: number) {
    const b = this.reserve(2);
    b[this.length++] = value & 255;
    b[this.length++] = (value >> 8) & 255;
  }

  u24(value: number) {
    this.u16(value & 0xffff);
    this.u8((value >> 16) & 255);
  }

  u32(value: number) {
    this.u16(value & 0xffff);
    this.u16(value >>> 16);
  }

  ascii(text: string) {
    for (let i = 0; i < text.length; i++) this.u8(text.charCodeAt(i));
  }

  bytes(data: Uint8Array) {
    this.reserve(data.length).set(data, this.length);
    this.length += data.length;
  }

  /** A copy of what was written. */
  take(): Uint8Array<ArrayBuffer> {
    return this.buffer.slice(0, this.length);
  }
}
