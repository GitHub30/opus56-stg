import type { GifSettings } from '../../engine/types.ts';

export interface Rung extends GifSettings {
  /** Differences up to this are left as they were. */
  tolerance: number;
}

/** From smallest to best looking, evenly spaced. Values in between are blended. */
const LADDER: readonly Rung[] = [
  { colors: 48, dither: 0, lossy: 48, tolerance: 13 },
  { colors: 128, dither: 0.25, lossy: 26, tolerance: 8 },
  { colors: 200, dither: 0.5, lossy: 14, tolerance: 5 },
  { colors: 256, dither: 0.8, lossy: 6, tolerance: 3 },
  { colors: 256, dither: 1, lossy: 0, tolerance: 2 },
];

/** Encoder settings for a quality from 0 to 1. */
export function rung(quality: number): Rung {
  const at = Math.min(1, Math.max(0, quality)) * (LADDER.length - 1);
  const low = Math.min(LADDER.length - 2, Math.floor(at));
  const share = at - low;
  const blend = (key: keyof Rung) => LADDER[low][key] + (LADDER[low + 1][key] - LADDER[low][key]) * share;
  return { colors: Math.round(blend('colors')), dither: blend('dither'), lossy: blend('lossy'), tolerance: blend('tolerance') };
}
