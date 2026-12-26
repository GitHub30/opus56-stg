/** Follows a patch of the picture from frame to frame. Works on small greyscale images. */
export interface Grey {
  width: number;
  height: number;
  data: Uint8Array;
}

export interface Spot {
  x: number;
  y: number;
}

export interface Match extends Spot {
  /** Mean difference per pixel, 0 for a perfect match. */
  error: number;
}

export function toGrey(rgba: Uint8ClampedArray, width: number, height: number): Grey {
  const data = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < data.length; i++, p += 4) data[i] = (rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8;
  return { width, height, data };
}

export function halve({ width, height, data }: Grey): Grey {
  const w = width >> 1;
  const h = height >> 1;
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const p = y * 2 * width + x * 2;
      out[y * w + x] = (data[p] + data[p + 1] + data[p + width] + data[p + width + 1] + 2) >> 2;
    }
  return { width: w, height: h, data: out };
}

export function crop(image: Grey, x: number, y: number, width: number, height: number): Grey {
  const data = new Uint8Array(width * height);
  for (let row = 0; row < height; row++) data.set(image.data.subarray((y + row) * image.width + x, (y + row) * image.width + x + width), row * width);
  return { width, height, data };
}

/** Mean absolute difference with the patch at (x, y). Parts outside the image are skipped; at least half must be inside. */
function difference(image: Grey, patch: Grey, x: number, y: number, limit: number): number {
  const left = Math.max(0, -x);
  const right = Math.min(patch.width, image.width - x);
  const top = Math.max(0, -y);
  const bottom = Math.min(patch.height, image.height - y);
  const area = (right - left) * (bottom - top);
  if (right <= left || bottom <= top || area * 2 < patch.width * patch.height) return Infinity;
  const most = limit * area;
  let sum = 0;
  for (let row = top; row < bottom; row++) {
    let a = (y + row) * image.width + x + left;
    let b = row * patch.width + left;
    for (let column = left; column < right; column++) {
      const d = image.data[a++] - patch.data[b++];
      sum += d < 0 ? -d : d;
    }
    if (sum > most) return Infinity;
  }
  return sum / area;
}

/** Candidates kept from the coarse pass. Lines of text look alike until they are compared closely. */
const CANDIDATES = 8;
/** Cost of travelling across the whole picture. Settles ties between identical rows in favour of the nearest one. */
const DISTANCE_COST = 5;

/**
 * Finds `patch` in `image`. Pages scroll by any distance between two frames, so the whole picture is searched, first
 * at half size and then around the best candidates.
 */
export function find(image: Grey, patch: Grey, near: Spot): Match {
  const small = halve(image);
  const smallPatch = halve(patch);
  const diagonal = Math.hypot(image.width, image.height);
  const travel = (x: number, y: number) => (Math.hypot(x - near.x, y - near.y) / diagonal) * DISTANCE_COST;

  const candidates: Match[] = [];
  let worst = Infinity;
  for (let y = -(smallPatch.height >> 1); y <= small.height - (smallPatch.height >> 1); y++)
    for (let x = -(smallPatch.width >> 1); x <= small.width - (smallPatch.width >> 1); x++) {
      const cost = travel(x * 2, y * 2);
      if (cost >= worst) continue;
      const error = difference(small, smallPatch, x, y, worst - cost) + cost;
      if (error >= worst) continue;
      const close = candidates.find((c) => Math.abs(c.x - x) <= 1 && Math.abs(c.y - y) <= 1);
      if (close) {
        if (error < close.error) Object.assign(close, { x, y, error });
        else continue;
      } else candidates.push({ x, y, error });
      candidates.sort((a, b) => a.error - b.error);
      candidates.length = Math.min(candidates.length, CANDIDATES);
      if (candidates.length === CANDIDATES) worst = candidates[CANDIDATES - 1].error;
    }

  let best: Match = { ...near, error: Infinity };
  let bestCost = Infinity;
  for (const candidate of candidates)
    for (let y = candidate.y * 2 - 2; y <= candidate.y * 2 + 2; y++)
      for (let x = candidate.x * 2 - 2; x <= candidate.x * 2 + 2; x++) {
        const error = difference(image, patch, x, y, bestCost);
        const cost = error + travel(x, y);
        if (cost < bestCost) {
          bestCost = cost;
          best = { x, y, error };
        }
      }
  return best;
}

/** Mean distance of the pixels from their average: how much there is to recognise. */
function contrast({ data }: Grey): number {
  const mean = data.reduce((sum, value) => sum + value, 0) / data.length;
  return data.reduce((sum, value) => sum + Math.abs(value - mean), 0) / data.length;
}

// Any two pieces of text differ by about a third of their contrast. The same piece differs from itself by less, even
// after scrolling by a fraction of a pixel. Something that was lost has to match better still to be taken for it again.
const LOST = 0.3;
const FOUND_AGAIN = 0.2;
const between = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

export interface Followed extends Spot {
  /** False while the patch is out of sight. The position is then where it was last expected. */
  seen: boolean;
}

/** Follows a patch through frames that arrive one by one. */
export class Tracker {
  private readonly original: Grey;
  private recent: Grey;
  private at: Spot;
  private moved: Spot = { x: 0, y: 0 };
  private lost = false;
  /** Largest error at which it is still the same thing. */
  private readonly limit: number;
  private readonly strictLimit: number;

  constructor(first: Grey, private readonly box: { x: number; y: number; width: number; height: number }) {
    this.original = crop(first, box.x, box.y, box.width, box.height);
    this.recent = this.original;
    this.at = { x: box.x, y: box.y };
    const detail = contrast(this.original);
    this.limit = between(detail * LOST, 5, 22);
    this.strictLimit = between(detail * FOUND_AGAIN, 4, 12);
  }

  next(image: Grey): Followed {
    let match = find(image, this.original, this.at);
    // What is being followed may change bit by bit, for example while someone types into it.
    if (match.error > this.limit / 2 && !this.lost) {
      const again = find(image, this.recent, this.at);
      if (again.error < match.error) match = again;
    }
    if (match.error > (this.lost ? this.strictLimit : this.limit)) {
      if (!this.lost) this.at = this.leave(image);
      this.lost = true;
      return { ...this.at, seen: false };
    }
    this.lost = false;
    this.moved = { x: match.x - this.at.x, y: match.y - this.at.y };
    this.at = { x: match.x, y: match.y };
    const { width, height } = this.box;
    if (match.x >= 0 && match.y >= 0 && match.x + width <= image.width && match.y + height <= image.height)
      this.recent = crop(image, match.x, match.y, width, height);
    return { ...this.at, seen: true };
  }

  /**
   * Where to wait for something that has gone. It usually slid over the edge it was heading for, and part of it may
   * still show there.
   */
  private leave(image: Grey): Spot {
    const { width, height } = this.box;
    const towards = (at: number, step: number, size: number, room: number) =>
      step < 0 && at < size * 2 - step * 2 ? 0 : step > 0 && at + size > room - size * 2 - step * 2 ? room - size : Math.min(room - size, Math.max(0, at));
    return { x: towards(this.at.x, this.moved.x, width, image.width), y: towards(this.at.y, this.moved.y, height, image.height) };
  }
}
