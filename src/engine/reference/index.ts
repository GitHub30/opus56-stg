import type { Engine } from '../types.ts';
import { encodeFrame } from './gif.ts';
import { buildPalette, Palette } from './palette.ts';
import { pngRows } from './png.ts';
import { ReferenceScreen } from './screen.ts';
import { change, find, shift, toGrey } from './vision.ts';

/** The engine in TypeScript. Slower, but it runs everywhere, and the tests hold the kernel to its results. */
export function createReference(): Engine {
  let shared: Palette | null = null;
  return {
    module: null,
    screen: (width, height, tolerance) => new ReferenceScreen(width, height, tolerance),
    palette: (screen, colors) => {
      const { rgb, exact } = buildPalette(screen.pixels(), null, colors);
      return { rgb, exact };
    },
    share: (palette) => {
      shared = palette && new Palette(palette.rgb, palette.exact, true);
    },
    gif: (delta, settings) => encodeFrame(delta, settings, shared),
    png: pngRows,
    grey: toGrey,
    change,
    find,
    shift,
  };
}
