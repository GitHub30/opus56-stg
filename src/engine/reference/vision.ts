import type { Area, Grey, Match, Shift, Spot } from '../types.ts';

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

const SQUARE = 8;

export function change(a: Grey, b: Grey): number {
  let most = 0;
  for (let y = 0; y + SQUARE <= a.height; y += SQUARE)
    for (let x = 0; x + SQUARE <= a.width; x += SQUARE) {
      let sum = 0;
      for (let row = 0; row < SQUARE; row++) {
        const p = (y + row) * a.width + x;
        for (let i = 0; i < SQUARE; i++) sum += Math.abs(a.data[p + i] - b.data[p + i]);
      }
      if (sum > most) most = sum;
    }
  return most / (SQUARE * SQUARE);
}

/** What is looked for. */
interface Patch {
  width: number;
  height: number;
  /**
   * The darkest and the brightest that each pixel may get when the patch moves by up to half a pixel. Thin lines and small
   * letters look quite different then, more so than one row of a table from the next.
   */
  low: Uint8Array;
  high: Uint8Array;
  /**
   * How much there is to recognise in any part of it: the distance of all pixels above and to the left from the average,
   * one row and one column more than the patch has.
   */
  detail: Uint32Array;
}
function prepare({ width, height, data }: Grey): Patch {
  const [low, high] = [data.slice(), data.slice()];
  // Half a pixel further, each is a mixture with the next one.
  const mix = (i: number, next: number) => {
    const sum = data[i] + data[next];
    low[i] = Math.min(low[i], sum >> 1);
    high[i] = Math.max(high[i], (sum + 1) >> 1);
  };
  for (let y = 0; y < height; y++)
    for (let i = y * width; i < (y + 1) * width; i++) {
      if (i > y * width) {
        mix(i, i - 1);
        mix(i - 1, i);
      }
      if (y > 0) {
        mix(i, i - width);
        mix(i - width, i);
      }
    }
  const count = width * height;
  let sum = 0;
  for (const value of data) sum += value;
  const mean = Math.floor((sum + (count >> 1)) / Math.max(1, count));
  const detail = new Uint32Array((width + 1) * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      row += Math.abs(data[y * width + x] - mean);
      detail[(y + 1) * (width + 1) + x + 1] = detail[y * (width + 1) + x + 1] + row;
    }
  }
  return { width, height, low, high, detail };
}

/**
 * Mean difference from the patch at (x, y), not counting what half a pixel can make. At least half of it must be inside
 * the image. What is outside counts for half of what there is to recognise in it. Otherwise the blank margin of a patch
 * would fit any blank edge.
 */
function difference(image: Grey, { width, height, low, high, detail }: Patch, x: number, y: number, limit: number): number {
  const left = Math.max(0, -x);
  const right = Math.min(width, image.width - x);
  const top = Math.max(0, -y);
  const bottom = Math.min(height, image.height - y);
  const full = width * height;
  if (right <= left || bottom <= top || (right - left) * (bottom - top) * 2 < full) return Infinity;
  const line = width + 1;
  const inside = detail[bottom * line + right] - detail[top * line + right] - detail[bottom * line + left] + detail[top * line + left];
  const outside = (detail[detail.length - 1] - inside) / 2;
  const most = limit * full - outside;
  let sum = 0;
  for (let row = top; row < bottom; row++) {
    let a = (y + row) * image.width + x + left;
    let b = row * width + left;
    for (let column = left; column < right; column++, a++, b++) sum += Math.max(0, low[b] - image.data[a], image.data[a] - high[b]);
    if (sum > most) return Infinity;
  }
  return (sum + outside) / full;
}

/** Candidates kept from the coarse pass. Lines of text look alike until they are compared closely. */
const CANDIDATES = 8;
/** Cost of travelling across the whole picture. Settles ties between identical rows in favour of the nearest one. */
const DISTANCE_COST = 5;

/** The best places, none of them next to another one. */
class Candidates {
  readonly best: Match[] = [];
  constructor(private readonly most: number) {}

  /** What a new one has to stay below. */
  get worst(): number {
    return this.best.length === this.most ? this.best[this.most - 1].error : Infinity;
  }
  add(x: number, y: number, error: number) {
    if (error >= this.worst) return;
    const close = this.best.find((c) => Math.abs(c.x - x) <= 1 && Math.abs(c.y - y) <= 1);
    if (close && error >= close.error) return;
    if (close) Object.assign(close, { x, y, error });
    else this.best.push({ x, y, error });
    this.best.sort((a, b) => a.error - b.error);
    this.best.length = Math.min(this.best.length, this.most);
  }
}

/**
 * Finds a patch in an image. Pages scroll by any distance between two frames, so in principle the whole picture is
 * searched, first at half size and then around the best candidates. How well it fits where it was limits how far it is
 * worth looking, which ends the search at once when nothing has moved. Twin of kernel/src/vision.rs.
 */
export function find(image: Grey, grey: Grey, near: Spot): Match {
  const patch = prepare(grey);
  const start = { x: near.x, y: near.y, error: difference(image, patch, near.x, near.y, Infinity) };
  return start.error === 0 ? start : search(image, halve(image), patch, prepare(halve(grey)), start);
}

function search(image: Grey, small: Grey, patch: Patch, smallPatch: Patch, near: Match): Match {
  let best = near;
  let bestCost = near.error;
  const diagonal = Math.sqrt(image.width * image.width + image.height * image.height);
  const travel = (x: number, y: number) => {
    const [dx, dy] = [x - near.x, y - near.y];
    return (Math.sqrt(dx * dx + dy * dy) / diagonal) * DISTANCE_COST;
  };
  const reach = bestCost < DISTANCE_COST ? Math.floor((bestCost / DISTANCE_COST) * diagonal) + 1 : image.width + image.height;
  const span = (at: number, size: number, part: number) => [Math.max((at - reach) >> 1, -(part >> 1)), Math.min((at + reach) >> 1, size - (part >> 1))];
  const [x0, x1] = span(near.x, small.width, smallPatch.width);
  const [y0, y1] = span(near.y, small.height, smallPatch.height);

  const candidates = new Candidates(CANDIDATES);
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) {
      const cost = travel(x * 2, y * 2);
      const { worst } = candidates;
      if (cost < worst) candidates.add(x, y, difference(small, smallPatch, x, y, worst - cost) + cost);
    }
  for (const place of candidates.best)
    for (let y = place.y * 2 - 2; y <= place.y * 2 + 2; y++)
      for (let x = place.x * 2 - 2; x <= place.x * 2 + 2; x++) {
        const error = difference(image, patch, x, y, bestCost);
        const cost = error + travel(x, y);
        if (cost < bestCost) {
          bestCost = cost;
          best = { x, y, error };
        }
      }
  return best;
}

/** A part of the surroundings. */
interface Tile {
  left: number;
  top: number;
  right: number;
  bottom: number;
  /** Mean difference up to which it is the same, and from which on it is something else. */
  same: number;
  other: number;
  /** Share of all weights. The second one counts little but what is right next to the middle. */
  weight: number;
  close: number;
}

/** How far around something its surroundings reach, and about how large the parts are in which they are compared. */
const AROUND = { x: 240, y: 72 };
const TILE = { x: 56, y: 30 };
/**
 * Pixels along the edges of the picture that do not count. Many recordings have a dark line there, which stays when
 * everything else moves. Has to be even.
 */
const EDGE = 2;
/** Distances at which a part weighs half as much, and a quarter as much where only what is close counts. */
const FAR = 90;
const CLOSE = 10;
/**
 * Share of the detail by which something differs from itself after a fraction of a pixel, and by which one row of a table
 * differs from another.
 */
const SAME = 0.07;
const OTHER = 0.2;
/** Differences of this size are left by the compression of the video. */
const NOISE = 0.5;
/** What something counts that cannot be seen. */
const UNKNOWN = 0.3;
/** Cost of a movement, half of it for one of 15 pixels. Between rows that all look the same, the nearest is right. */
const SHIFT_COST = 0.1;
/** Cost of a movement that nothing else in the picture makes. */
const ALONE_COST = 0.2;
/** Share that does not fit up to which no other directions are looked at, and from which on every place is. */
const GOOD = 0.15;
const POOR = 0.35;
/** Movements that are looked at more closely, unless one is better than another by this much in the small picture. */
const FEW = 6;
const DOUBT = 0.1;
/** Share of the surroundings that has to be seen to say anything. */
const ENOUGH = 0.15;

/** Splits a picture without its edges into tiles. What is close to `middle` weighs more, and something dark no more than small print. */
function split({ width: line, height: lines, data }: Grey, edge: number, middle: Area, size: Spot): Tile[] {
  const [width, height] = [line - edge * 2, lines - edge * 2];
  const columns = Math.max(1, Math.floor((width + (size.x >> 1)) / size.x));
  const rows = Math.max(1, Math.floor((height + (size.y >> 1)) / size.y));
  const tiles: Tile[] = [];
  let [total, near] = [0, 0];
  for (let row = 0; row < rows; row++)
    for (let column = 0; column < columns; column++) {
      const [left, right] = [edge + Math.floor((width * column) / columns), edge + Math.floor((width * (column + 1)) / columns)];
      const [top, bottom] = [edge + Math.floor((height * row) / rows), edge + Math.floor((height * (row + 1)) / rows)];
      const count = Math.max(1, (right - left) * (bottom - top));
      const pixels = Array.from({ length: bottom - top }, (_, y) => data.subarray((top + y) * line + left, (top + y) * line + right));
      const mean = pixels.reduce((sum, part) => sum + part.reduce((a, value) => a + value, 0), 0) / count;
      const detail = pixels.reduce((sum, part) => sum + part.reduce((a, value) => a + Math.abs(value - mean), 0), 0) / count;
      const distance = Math.max(0, left - middle.x - middle.width, middle.x - right) + Math.max(0, top - middle.y - middle.height, middle.y - bottom);
      const matters = Math.min(20, Math.max(1, detail)) * count;
      const weight = matters / (1 + distance / FAR);
      const close = matters / ((1 + distance / CLOSE) * (1 + distance / CLOSE));
      total += weight;
      near += close;
      tiles.push({ left, top, right, bottom, same: detail * SAME + NOISE, other: detail * OTHER + NOISE * 2, weight, close });
    }
  // Those that matter most come first, so that a wrong place is noticed early.
  return tiles.map((tile) => ({ ...tile, weight: tile.weight / total, close: tile.close / near })).sort((a, b) => b.weight - a.weight);
}

/** How much each pixel has changed, where small differences count as none and larger ones as much. */
const changes = (image: Grey, then: Grey) => image.data.map((value, i) => Math.min(255, Math.max(0, Math.abs(value - then.data[i]) - 3) * 8));

/** Something made of tiles that is looked for in a picture. */
class Puzzle {
  constructor(
    private readonly image: Grey, private readonly changed: Uint8Array, private readonly patch: Patch, readonly tiles: readonly Tile[],
    /** Pixels along the edges of the picture that do not count. */
    private readonly edge: number,
  ) {}

  /**
   * How much of a tile is not there when the whole is at (x, y), from 0 to 1. What cannot be seen counts for `covered` when
   * something that has not moved is there instead, and for `beyond` when it is beyond the edge.
   */
  unfit(tile: Tile, x: number, y: number, covered: number, beyond: number): number {
    const { image, changed, patch: { width, low, high }, edge } = this;
    const [left, right] = [Math.max(tile.left, edge - x), Math.min(tile.right, image.width - edge - x)];
    const [top, bottom] = [Math.max(tile.top, edge - y), Math.min(tile.bottom, image.height - edge - y)];
    if (right <= left || bottom <= top) return beyond;
    let [everything, uncovered] = [0, 0];
    for (let row = top; row < bottom; row++) {
      let a = (y + row) * image.width + x + left;
      let b = row * width + left;
      for (let column = left; column < right; column++, a++, b++) {
        const d = Math.max(0, low[b] - image.data[a], image.data[a] - high[b]);
        everything += d;
        uncovered += Math.min(d, changed[a]);
      }
    }
    const count = (right - left) * (bottom - top);
    const inside = count / ((tile.right - tile.left) * (tile.bottom - tile.top));
    const [all, open] = [everything, uncovered].map((d) => Math.min(1, Math.max(0, (d / count - tile.same) / (tile.other - tile.same))));
    return (open + (all - open) * covered) * inside + beyond * (1 - inside);
  }

  /** Share of all tiles that is not there. Infinite once it is above the limit. */
  misfit(x: number, y: number, limit = Infinity): number {
    let sum = 0;
    for (const tile of this.tiles) {
      sum += this.unfit(tile, x, y, UNKNOWN, UNKNOWN) * tile.weight;
      if (sum > limit) return Infinity;
    }
    return sum;
  }
}

/**
 * Where the surroundings of a rectangle in `then` went. Part of them may have stayed, such as the bar at the top of a
 * page, or be hidden, so what counts is how many small parts fit. Twin of kernel/src/vision.rs.
 */
export function shift(image: Grey, then: Grey, box: Area, near: Spot, tends: number): Shift {
  const { width, height } = image;
  const edge = Math.min(width, height) < EDGE * 8 ? 0 : EDGE;
  // When these are even, halving it puts the same pixels together as halving the whole picture does.
  const [left, top] = [Math.max(edge, box.x - AROUND.x) & ~1, Math.max(edge, box.y - AROUND.y) & ~1];
  const [right, bottom] = [Math.min(width - edge, box.x + box.width + AROUND.x), Math.min(height - edge, box.y + box.height + AROUND.y)];
  const around: Grey = { width: right - left, height: bottom - top, data: new Uint8Array((right - left) * (bottom - top)) };
  for (let y = top; y < bottom; y++) around.data.set(then.data.subarray(y * width + left, y * width + right), (y - top) * around.width);
  const patch = prepare(around);
  const tiles = split(around, 0, { ...box, x: box.x - left, y: box.y - top }, TILE);
  const whole = new Puzzle(image, changes(image, then), patch, tiles, edge);
  const start = { x: left + near.x, y: top + near.y };
  const distance = (x: number, y: number) => {
    const [dx, dy] = [x - start.x, y - start.y];
    const way = Math.sqrt(dx * dx + dy * dy);
    return (way / (way + 15)) * SHIFT_COST;
  };

  let best: Match = { ...start, error: whole.misfit(start.x, start.y) };
  if (best.error > 0) {
    const [small, before, smallAround] = [halve(image), halve(then), halve(around)];
    const smallChanged = changes(small, before);
    const smallPatch = prepare(smallAround);
    const half = tiles.map((t) => ({ ...t, left: t.left >> 1, top: t.top >> 1, right: t.right >> 1, bottom: t.bottom >> 1 }));
    const part = new Puzzle(small, smallChanged, smallPatch, half, edge >> 1);

    // Pages scroll up and down or sideways. Anything else moves by a little from one picture to the next.
    const candidates = new Candidates(FEW);
    const [x0, y0] = [start.x >> 1, start.y >> 1];
    const consider = (x: number, y: number) => {
      const cost = distance(x * 2, y * 2);
      const { worst } = candidates;
      if (cost < worst) candidates.add(x, y, part.misfit(x, y, worst - cost) + cost);
    };
    consider(x0, y0);
    for (let i = 0; i < 81; i++) consider(x0 + (i % 9) - 4, y0 + Math.floor(i / 9) - 4);
    const [w, h] = [smallAround.width >> 1, smallAround.height >> 1];
    for (let y = -h; y <= small.height - h; y++) if (Math.abs(y - y0) > 4) consider(x0, y);
    if (candidates.best[0].error > GOOD) for (let x = -w; x <= small.width - w; x++) if (Math.abs(x - x0) > 4) consider(x, y0);

    // What moves like the rest of the picture is more likely than what only looks alike.
    const everywhere = prepare(before);
    const all = split(before, edge >> 1, { x: 0, y: 0, width: small.width, height: small.height }, { x: TILE.x >> 1, y: TILE.y >> 1 });
    const still = new Puzzle(small, smallChanged, everywhere, all, edge >> 1);
    const moving = still.tiles.map((tile) => ({ ...tile, weight: tile.weight * still.unfit(tile, 0, 0, 1, 1) }));
    const total = moving.reduce((sum, tile) => sum + tile.weight, 0);
    const rest = new Puzzle(small, smallChanged, everywhere, moving, edge >> 1);
    const alone = (x: number, y: number) => (total > 0 ? (rest.misfit(x - (left >> 1), y - (top >> 1)) / total) * ALONE_COST : 0);

    let bestCost = best.error + alone(x0, y0);
    const refine = (x0: number, y0: number, extra: number) => {
      for (let y = y0 - 2; y <= y0 + 2; y++)
        for (let x = x0 - 2; x <= x0 + 2; x++) {
          const error = whole.misfit(x, y, bestCost);
          const cost = error + distance(x, y) + extra;
          if (cost < bestCost) {
            bestCost = cost;
            best = { x, y, error };
          }
        }
    };
    const few = candidates.best.map((place) => ({ ...place, extra: alone(place.x, place.y) }));
    const least = Math.min(...few.map(({ error, extra }) => error + extra));
    for (const { x, y, error, extra } of few) if (error + extra < least + DOUBT) refine(x * 2, y * 2, extra);
    if (best.error > POOR) {
      const other = search(image, small, patch, smallPatch, { ...start, error: difference(image, patch, start.x, start.y, Infinity) });
      refine(other.x, other.y, alone(other.x >> 1, other.y >> 1));
    }
  }

  // Things that stay could be in front of anything that moves. So whether this moved at all is decided without that
  // excuse, and by what is right next to it: it stays when something else is scrolled or dragged beside it.
  const close = ({ x, y }: Spot) => tiles.reduce((sum, tile) => sum + whole.unfit(tile, x, y, 1, UNKNOWN) * tile.close, 0);
  const moved = best.x !== start.x || best.y !== start.y;
  const went = moved ? close(start) - close(best) - distance(best.x, best.y) : 0;
  const at: Spot = moved && went + tends > 0 ? best : start;
  const sum = (unknown: number) => tiles.reduce((all, tile) => all + whole.unfit(tile, at.x, at.y, unknown, unknown) * tile.weight, 0);
  const [fits, differs] = [1 - sum(1), sum(0)];
  return { x: at.x - left, y: at.y - top, share: fits < ENOUGH ? 0 : fits / (fits + differs), went };
}
