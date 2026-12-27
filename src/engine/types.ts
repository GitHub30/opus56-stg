/** What both versions of the engine work with and give back. */

/** A rectangle in pixels. */
export interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The part of a picture that differs from what was there before. */
export interface Delta extends Area {
  /** Every pixel of the rectangle, packed as 0xAABBGGRR. */
  colors: Uint32Array<ArrayBuffer>;
  /** 1 where the pixel changed. Null when all of them did. */
  mask: Uint8Array<ArrayBuffer> | null;
  changed: number;
}

/** The same without the pixels that stayed as they were. */
export interface Change extends Area {
  colors: Uint32Array<ArrayBuffer>;
  /** One bit per pixel of the rectangle, lowest first. Null when all of them changed. */
  bits: Uint8Array<ArrayBuffer> | null;
}

/** Bytes that a change takes up. */
export const weigh = (change: Change | null) => (change ? change.colors.byteLength + (change.bits?.byteLength ?? 0) : 0);

/** Edge of the squares in which the graphics card reports changes. */
export const TILE = 16;

/** The parts of a picture that may differ from the one before. */
export interface Tiles {
  /** Which ones, counted from the top left, row by row. */
  places: Uint32Array;
  /** Whole tiles one after the other, also where they reach over the edge. */
  pixels: Uint32Array;
}

/**
 * A picture that is kept from frame to frame and only redrawn where it differs by more than a tolerance.
 *
 * Decoded video is never perfectly still: every key frame nudges flat areas by a level or two. Those pixels are left
 * alone. Each one is compared with the colour it had when it was last drawn, not with the previous frame, so a slow
 * fade still gets through once it adds up, and what is shown is never further off than the tolerance.
 */
export interface Screen {
  /** Takes in a new picture. Null when nothing changes. */
  draw(pixels: Uint32Array): Change | null;
  /** The same for a picture of which only some tiles are given. The first time, all of them are needed. */
  drawTiles(tiles: Tiles): Change | null;
  /** Repeats a change that was found earlier. */
  apply(change: Change): void;
  /** Takes over what another screen shows inside an area. The first time, everything. Null when nothing changes. */
  follow(other: Screen, area: Area): Delta | null;
  /** A copy of what is shown. */
  pixels(): Uint32Array<ArrayBuffer>;
  /** Gives the memory back. */
  free(): void;
}

/** Colours that several frames of a GIF use. One entry stays free for transparency. */
export interface SharedPalette {
  /** RGB triplets. */
  rgb: Uint8Array<ArrayBuffer>;
  /** True when every colour of the picture has its own entry. */
  exact: boolean;
}
export const SHARED_COLORS = 255;

export interface GifSettings {
  /** 2..256, the transparent entry included. */
  colors: number;
  /** 0..1 */
  dither: number;
  /** Accepted per-pixel error in RGB units, 0 for exact. */
  lossy: number;
}

export interface GifFrame {
  /** RGB triplets padded to a power of two, or null when the shared palette is used. */
  palette: Uint8Array<ArrayBuffer> | null;
  /** Transparent index, or -1. */
  transparent: number;
  /** Minimum code size, data blocks and terminator. */
  image: Uint8Array<ArrayBuffer>;
}

export const paletteBits = (entries: number) => Math.max(1, Math.ceil(Math.log2(Math.max(2, entries))));

export function padPalette(rgb: Uint8Array, entries: number): Uint8Array<ArrayBuffer> {
  const padded = new Uint8Array(3 << paletteBits(entries));
  padded.set(rgb);
  return padded;
}

/** A small greyscale image. */
export interface Grey {
  width: number;
  height: number;
  data: Uint8Array<ArrayBuffer>;
}

export interface Spot {
  x: number;
  y: number;
}

export interface Match extends Spot {
  /** Mean difference per pixel, 0 for a perfect match. What a shift by half a pixel does to it does not count. */
  error: number;
}

/** How far something went. */
export interface Shift extends Spot {
  /** How much of what can be seen of it fits, 0..1. 0 when next to nothing can be seen. */
  share: number;
  /** Above 0 when it went along with something that moved, below 0 when it stayed beside it, 0 when nothing else moved. */
  went: number;
}

/** The heavy lifting. There is one in Rust, compiled to WebAssembly, and one in TypeScript that gives the same bytes. */
export interface Engine {
  /** The compiled kernel, which other workers can start from. Null for the TypeScript version. */
  readonly module: WebAssembly.Module | null;
  screen(width: number, height: number, tolerance: number): Screen;
  /** Reduces a whole picture to a palette that the frames after it may share. */
  palette(screen: Screen, colors: number): SharedPalette;
  /** Sets the palette that `gif` may use from here on. */
  share(palette: SharedPalette | null): void;
  gif(delta: Delta, settings: GifSettings): GifFrame;
  /** Rows of a PNG, ready to be compressed. Colours are rounded to multiples of `step`, unchanged pixels are holes. */
  png(delta: Delta, step: number): Uint8Array<ArrayBuffer>;
  grey(rgba: Uint8ClampedArray, width: number, height: number): Grey;
  /** The strongest change in any small tile, as a mean per pixel. An average over everything would miss a cursor. */
  change(a: Grey, b: Grey): number;
  /** Looks for `patch` anywhere in `image`. Near wins over far when both look the same. */
  find(image: Grey, patch: Grey, near: Spot): Match;
  /**
   * How far the surroundings of `box` in the picture `then` have moved in `image`, probably about as far as `near`. Both
   * pictures have the same size, and the box is inside. When something moves right beside it, the box may have gone along
   * or not. `tends` is what is known about that already, from -1 for something that stays to 1.
   */
  shift(image: Grey, then: Grey, box: Area, near: Spot, tends: number): Shift;
}
