import { ByteSink } from '../bytes.ts';
import type { Delta } from './delta.ts';
import { lzwEncode } from './lzw.ts';
import { buildPalette, type Palette } from './palette.ts';

export interface FrameSettings {
  /** 2..256, the transparent entry included. */
  colors: number;
  /** 0..1 */
  dither: number;
  /** Accepted per-pixel error in RGB units, 0 for exact. */
  lossy: number;
}

export interface FrameData {
  /** RGB triplets padded to a power of two, or null when the global palette is used. */
  palette: Uint8Array | null;
  /** Transparent index, or -1. */
  transparent: number;
  /** Minimum code size, data blocks and terminator. */
  image: Uint8Array;
}

export const paletteBits = (entries: number) => Math.max(1, Math.ceil(Math.log2(Math.max(2, entries))));

export function padPalette(rgb: Uint8Array, entries: number): Uint8Array<ArrayBuffer> {
  const padded = new Uint8Array(3 << paletteBits(entries));
  padded.set(rgb);
  return padded;
}

/** The global palette keeps one entry free for transparency. */
export const GLOBAL_COLORS = 255;

export function encodeFrame(delta: Delta, settings: FrameSettings, global: Palette | null): FrameData {
  const { colors, mask, width, x, y, changed } = delta;
  const { dither, lossy } = settings;

  // A small change, such as a moving pointer or a typed letter, usually fits the colours that are already there, and a
  // palette of its own would cost more than its pixels.
  let palette = global;
  let local = false;
  if (global) {
    const fit = global.fit(colors, mask, changed > 40_000 ? 7 : 1);
    if (fit.mean > 0.8 + lossy * 0.1 || fit.worst > 8 + lossy * 0.7) palette = null;
  }
  if (!palette) {
    palette = buildPalette(colors, mask, Math.min(256, settings.colors) - (mask ? 1 : 0));
    local = true;
  }

  const transparent = mask ? palette.size : -1;
  const entries = local ? palette.size + (mask ? 1 : 0) : GLOBAL_COLORS + 1;
  const indices = new Uint8Array(colors.length);
  palette.map(colors, width, x, y, dither, mask, transparent, indices);

  const sink = new ByteSink(Math.max(1024, colors.length >> 2));
  lzwEncode(
    sink, indices, Math.max(2, paletteBits(entries)),
    lossy > 0 ? { tolerance: lossy, wanted: colors, palette: palette.rgb, transparent } : null,
  );
  return { palette: local ? padPalette(palette.rgb, entries) : null, transparent, image: sink.take() };
}
