import type { ByteSink } from '../bytes.ts';

/**
 * GIF's variable-width LZW, exact or lossy.
 *
 * Lossy mode follows the idea behind gifsicle's --lossy: when the dictionary has no exact continuation, accept one
 * whose colour is close enough. Runs get longer, codes get fewer, and the picture picks up a little noise. The error of
 * each substitution is carried into the next pixel, so a flat area cannot drift away from its colour.
 */

const TABLE_BITS = 14;
const TABLE_SIZE = 1 << TABLE_BITS;
const TABLE_MASK = TABLE_SIZE - 1;
const MAX_CODES = 4096;

const keys = new Int32Array(TABLE_SIZE);
const codes = new Uint16Array(TABLE_SIZE);
const firstChild = new Uint16Array(MAX_CODES);
const nextSibling = new Uint16Array(MAX_CODES);
const lastPixel = new Uint8Array(MAX_CODES);
const NO_PALETTE = new Uint8Array(0);
const NO_COLORS = new Uint32Array(0);

export interface Lossy {
  /** Largest accepted difference, as a uniform RGB distance (0 = exact). */
  tolerance: number;
  /** The wanted colour of every pixel, packed as 0xAABBGGRR. */
  wanted: Uint32Array;
  /** RGB triplets. */
  palette: Uint8Array;
  /** Index that lets the previous frame show through, or -1. */
  transparent: number;
}

/** Weighted squared distance. A uniform difference of d scores 9d². */
export const colorCost = (dr: number, dg: number, db: number) => 2 * dr * dr + 4 * dg * dg + 3 * db * db;

export function lzwEncode(sink: ByteSink, pixels: Uint8Array, minCodeSize: number, lossy: Lossy | null = null): void {
  const clear = 1 << minCodeSize;
  const count = pixels.length;
  const limit = lossy ? 9 * lossy.tolerance * lossy.tolerance : 0;
  const palette = lossy ? lossy.palette : NO_PALETTE;
  const wanted = lossy ? lossy.wanted : NO_COLORS;
  const transparent = lossy ? lossy.transparent : -1;

  sink.u8(minCodeSize);
  // Worst case is a little over 12 bits per pixel, plus one length byte per 255.
  let out = sink.reserve(Math.ceil(count * 1.6) + 64);
  let position = sink.length;
  let blockStart = position++;
  let accumulator = 0;
  let bits = 0;
  let size = minCodeSize + 1;
  let next = clear + 2;

  const emit = (code: number) => {
    accumulator |= code << bits;
    bits += size;
    while (bits >= 8) {
      out[position++] = accumulator & 255;
      accumulator >>>= 8;
      bits -= 8;
      if (position - blockStart === 256) {
        out[blockStart] = 255;
        blockStart = position++;
      }
    }
  };
  const reset = () => {
    keys.fill(0);
    if (limit > 0) firstChild.fill(0);
    size = minCodeSize + 1;
    next = clear + 2;
  };

  emit(clear);
  reset();

  // Once the dictionary is full it is kept for as long as it still compresses about as well as it did, and only
  // then cleared. On screen content that saves relearning the same background over and over.
  let windowPixels = 0;
  let windowCodes = 0;
  let bestRate = 0;

  let errorR = 0;
  let errorG = 0;
  let errorB = 0;
  let prefix = pixels[0];
  let runStart = 0;

  for (let i = 1; i < count; i++) {
    const pixel = pixels[i];
    const key = ((prefix << 8) | pixel) + 1;
    let slot = (Math.imul(key, 0x9e3779b1) >>> (32 - TABLE_BITS)) & TABLE_MASK;
    let found = -1;
    for (let k = keys[slot]; k !== 0; k = keys[slot]) {
      if (k === key) {
        found = codes[slot];
        break;
      }
      slot = (slot + 1) & TABLE_MASK;
    }
    if (found >= 0) {
      prefix = found;
      continue;
    }

    if (limit > 0) {
      let child = firstChild[prefix];
      if (child !== 0) {
        const color = wanted[i];
        const r = (color & 255) + errorR;
        const g = ((color >> 8) & 255) + errorG;
        const b = ((color >> 16) & 255) + errorB;
        let best = limit + 1;
        let bestChild = 0;
        while (child !== 0) {
          const candidate = lastPixel[child];
          if (candidate !== transparent) {
            const p = candidate * 3;
            const dr = r - palette[p];
            const dg = g - palette[p + 1];
            const db = b - palette[p + 2];
            const cost = 2 * dr * dr + 4 * dg * dg + 3 * db * db;
            if (cost < best) {
              best = cost;
              bestChild = child;
            }
          }
          child = nextSibling[child];
        }
        if (bestChild !== 0) {
          const p = lastPixel[bestChild] * 3;
          errorR = (r - palette[p]) * 0.6;
          errorG = (g - palette[p + 1]) * 0.6;
          errorB = (b - palette[p + 2]) * 0.6;
          prefix = bestChild;
          continue;
        }
      }
      errorR = errorG = errorB = 0;
    }

    emit(prefix);
    if (next < MAX_CODES) {
      keys[slot] = key;
      codes[slot] = next;
      if (limit > 0) {
        lastPixel[next] = pixel;
        nextSibling[next] = firstChild[prefix];
        firstChild[next] = 0;
        firstChild[prefix] = next;
      }
      if (next === 1 << size) size++;
      next++;
      if (next === MAX_CODES) {
        windowPixels = 0;
        windowCodes = 0;
        bestRate = 0;
      }
    } else {
      windowPixels += i - runStart;
      if (++windowCodes === 256) {
        const rate = windowPixels / 256;
        if (rate > bestRate) bestRate = rate;
        if (rate < bestRate * 0.8 || rate < 3) {
          emit(clear);
          reset();
        }
        windowPixels = 0;
        windowCodes = 0;
      }
    }
    prefix = pixel;
    runStart = i;
  }

  emit(prefix);
  // The decoder has just added the entry for this code, which can widen the next one.
  if (next < MAX_CODES && next === 1 << size) size++;
  emit(clear + 1);
  if (bits > 0) out[position++] = accumulator & 255;
  // Blocks are closed as soon as they are full, so the open one holds 0 to 255 bytes here.
  if (position - blockStart === 1) position = blockStart;
  else out[blockStart] = position - blockStart - 1;
  out[position++] = 0;
  sink.length = position;
}
