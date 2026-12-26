/**
 * The curtain: how KurokoRec recognises itself in its own footage.
 *
 * While recording, the app fills its whole page with the three stripes of a kabuki curtain (joshiki-maku).
 * Any frame in which a run of those stripes is visible is a frame that shows the app, wherever its window sits,
 * whatever the display scale, and even when another window covers part of it. Page visibility alone cannot tell:
 * a window on a second monitor is "visible" but not in the picture, and one half-covered on the recorded monitor
 * is not focused but still in it.
 */

export const CURTAIN = {
  /** Width of one stripe, in CSS pixels. Six stripes in a row are needed for a match, i.e. 192 px of the page. */
  stripe: 32,
  ink: '#141414',
  persimmon: '#f0642d',
  moss: '#007a55',
} as const;

export const curtainGradient = `repeating-linear-gradient(90deg, ${CURTAIN.ink} 0 ${CURTAIN.stripe}px, ${CURTAIN.persimmon} ${CURTAIN.stripe}px ${CURTAIN.stripe * 2}px, ${CURTAIN.moss} ${CURTAIN.stripe * 2}px ${CURTAIN.stripe * 3}px)`;

/** A rectangle in 0..1 coordinates of the frame. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const NONE = 0;
const INK = 1;
const PERSIMMON = 2;
const MOSS = 3;

/** Stripes that must follow each other in order before a row counts. */
const MIN_STRIPES = 6;
/** Narrowest stripe that is trusted, in analysed pixels. */
const MIN_WIDTH = 3;
/** Blended pixels tolerated between two stripes (scaling, chroma subsampling). */
const MAX_GAP = 4;
/** Rows that must agree. */
const MIN_ROWS = 2;

function classify(r: number, g: number, b: number): number {
  const max = r > g ? (r > b ? r : b) : g > b ? g : b;
  const min = r < g ? (r < b ? r : b) : g < b ? g : b;
  const chroma = max - min;
  if (max < 72 && chroma < 34) return INK;
  if (chroma < 38) return NONE;
  if (max === r) {
    // persimmon sits at 17°
    const hue = ((g - b) / chroma) * 60;
    return hue >= 4 && hue <= 34 && chroma >= 56 ? PERSIMMON : NONE;
  }
  if (max === g) {
    // moss sits at 162°
    const hue = 120 + ((b - r) / chroma) * 60;
    return hue >= 138 && hue <= 180 ? MOSS : NONE;
  }
  return NONE;
}

const nextStripe = (kind: number) => (kind === MOSS ? INK : kind + 1);

/**
 * Looks for the curtain in an RGBA image. The image may be squashed vertically: the stripes are vertical, so rows can
 * be averaged freely, which keeps the read-back small.
 */
export function detectCurtain(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number): Box | null {
  let rows = 0;
  let left = width;
  let right = 0;
  let top = height;
  let bottom = 0;

  for (let y = 0; y < height; y++) {
    let offset = y * width * 4;
    // The run being read, and the previous accepted stripe.
    let kind = NONE;
    let start = 0;
    let chain = 0;
    let chainStart = 0;
    let previousKind = NONE;
    let previousEnd = 0;
    let previousWidth = 0;
    let rowLeft = -1;
    let rowRight = -1;

    for (let x = 0; x <= width; x++) {
      const current = x < width ? classify(rgba[offset], rgba[offset + 1], rgba[offset + 2]) : -1;
      offset += 4;
      if (current === kind) continue;

      const runWidth = x - start;
      if (kind > NONE && runWidth >= MIN_WIDTH) {
        const follows =
          chain > 0 && nextStripe(previousKind) === kind && start - previousEnd <= MAX_GAP;
        // The first and last stripes may be cut off by another window, so a width is only compared once a stripe is
        // known to be enclosed, that is, when the next one arrives.
        const enclosedWidthFits =
          chain < 2 || (previousWidth >= runWidth * 0.55 && previousWidth <= runWidth * 1.8) || x >= width;
        if (follows && enclosedWidthFits) {
          chain++;
        } else {
          chain = 1;
          chainStart = start;
        }
        previousKind = kind;
        previousEnd = x;
        previousWidth = runWidth;
        if (chain >= MIN_STRIPES) {
          if (rowLeft < 0) rowLeft = chainStart;
          rowRight = x;
        }
      } else if (kind === NONE && runWidth > MAX_GAP) {
        chain = 0;
      }
      kind = current;
      start = x;
    }

    if (rowLeft >= 0) {
      rows++;
      if (rowLeft < left) left = rowLeft;
      if (rowRight > right) right = rowRight;
      if (y < top) top = y;
      if (y + 1 > bottom) bottom = y + 1;
    }
  }

  if (rows < MIN_ROWS) return null;
  return { x: left / width, y: top / height, w: (right - left) / width, h: (bottom - top) / height };
}

/** Size of the image the detector reads for a source of the given width. */
export function analysisSize(sourceWidth: number): { width: number; height: number } {
  return { width: Math.round(Math.min(1280, Math.max(640, sourceWidth / 2))), height: 96 };
}
