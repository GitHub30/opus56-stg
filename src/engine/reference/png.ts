import type { Delta } from '../types.ts';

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
      for (let i = 0; i < stride && sum < least; i++) {
        const left = i >= depth ? now[i - depth] : 0;
        let guess = 0;
        if (type === 1) guess = left;
        else if (type === 2) guess = up[i];
        else if (type === 4) {
          const corner = i >= depth ? up[i - depth] : 0;
          const a = Math.abs(up[i] - corner);
          const b = Math.abs(left - corner);
          const c = Math.abs(left + up[i] - 2 * corner);
          guess = a <= b && a <= c ? left : b <= c ? up[i] : corner;
        }
        const value = (now[i] - guess) & 255;
        row[i] = value;
        sum += value < 128 ? value : 256 - value;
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

/** Twin of kernel/src/png.rs. */
export function pngRows({ colors, mask, width, height }: Delta, step: number): Uint8Array<ArrayBuffer> {
  const pixels = colors.slice();
  const bytes = new Uint8Array(pixels.buffer);
  if (step > 1) {
    const table = Uint8Array.from({ length: 256 }, (_, v) => Math.min(255, Math.floor((2 * v + step) / (2 * step)) * step));
    for (let i = 0; i < bytes.length; i++) if ((i & 3) !== 3) bytes[i] = table[bytes[i]];
  }
  if (mask) for (let i = 0; i < pixels.length; i++) if (mask[i] === 0) pixels[i] = 0;
  return filterRows(bytes, width, height, 4);
}
