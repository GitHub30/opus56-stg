import type { Grey, Match, Spot } from '../types.ts';

export function toGrey(rgba: Uint8ClampedArray, width: number, height: number): Grey {
  const data = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < data.length; i++, p += 4) data[i] = (rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8;
  return { width, height, data };
}

function halve({ width, height, data }: Grey): Grey {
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

const TILE = 8;

export function change(a: Grey, b: Grey): number {
  let most = 0;
  for (let y = 0; y + TILE <= a.height; y += TILE)
    for (let x = 0; x + TILE <= a.width; x += TILE) {
      let sum = 0;
      for (let row = 0; row < TILE; row++) {
        const p = (y + row) * a.width + x;
        for (let i = 0; i < TILE; i++) sum += Math.abs(a.data[p + i] - b.data[p + i]);
      }
      if (sum > most) most = sum;
    }
  return most / (TILE * TILE);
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
 * Finds `patch` in `image`. Pages scroll by any distance between two frames, so in principle the whole picture is
 * searched, first at half size and then around the best candidates. How well it fits where it was limits how far it is
 * worth looking, which ends the search at once when nothing has moved. Twin of kernel/src/vision.rs.
 */
export function find(image: Grey, patch: Grey, near: Spot): Match {
  const diagonal = Math.sqrt(image.width * image.width + image.height * image.height);
  const travel = (x: number, y: number) => {
    const dx = x - near.x;
    const dy = y - near.y;
    return (Math.sqrt(dx * dx + dy * dy) / diagonal) * DISTANCE_COST;
  };
  let best: Match = { x: near.x, y: near.y, error: difference(image, patch, near.x, near.y, Infinity) };
  let bestCost = best.error;
  if (bestCost === 0) return best;

  const small = halve(image);
  const smallPatch = halve(patch);
  const reach = bestCost < DISTANCE_COST ? Math.floor((bestCost / DISTANCE_COST) * diagonal) + 1 : image.width + image.height;
  const span = (at: number, size: number, part: number) => [Math.max((at - reach) >> 1, -(part >> 1)), Math.min((at + reach) >> 1, size - (part >> 1))];
  const [x0, x1] = span(near.x, small.width, smallPatch.width);
  const [y0, y1] = span(near.y, small.height, smallPatch.height);

  const candidates: Match[] = [];
  let worst = Infinity;
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) {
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
