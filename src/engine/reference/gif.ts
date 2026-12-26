import { ByteSink } from '../../export/bytes.ts';
import { type Delta, type GifFrame, type GifSettings, padPalette, paletteBits, SHARED_COLORS } from '../types.ts';
import { lzwEncode } from './lzw.ts';
import { buildPalette, type Palette } from './palette.ts';

/** Twin of kernel/src/gif.rs. */
export function encodeFrame(delta: Delta, settings: GifSettings, shared: Palette | null): GifFrame {
  const { colors, mask, width, x, y, changed } = delta;
  const { dither, lossy } = settings;

  // A small change, such as a moving pointer or a typed letter, usually fits the colours that are already there, and a
  // palette of its own would cost more than its pixels.
  const step = changed > 40_000 ? 7 : 1;
  const local = !shared?.fits(colors, mask, step, 0.8 + lossy * 0.1, 8 + lossy * 0.7);
  const palette = local ? buildPalette(colors, mask, Math.min(256, settings.colors) - (mask ? 1 : 0)) : shared!;

  const transparent = mask ? palette.size : -1;
  const entries = local ? palette.size + (mask ? 1 : 0) : SHARED_COLORS + 1;
  const indices = new Uint8Array(colors.length);
  palette.map(colors, width, x, y, dither, mask, transparent, indices);

  const sink = new ByteSink(Math.max(1024, colors.length >> 2));
  lzwEncode(
    sink, indices, Math.max(2, paletteBits(entries)),
    lossy > 0 ? { tolerance: lossy, wanted: colors, palette: palette.rgb, transparent } : null,
  );
  return { palette: local ? padPalette(palette.rgb, entries) : null, transparent, image: sink.take() };
}
