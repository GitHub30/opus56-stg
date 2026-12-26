import type { Box, PrivateKind } from '../../shared/ai-tasks.ts';

/**
 * Makes covers out of what a model found in still pictures. Its boxes are nearly exact most of the time, but now and
 * then one ends in the middle of a word, or something is found in one picture and overlooked in the next. Both can be
 * put right by looking at the pixels.
 */

/** The brightness of a still picture. */
export interface Look {
  width: number;
  height: number;
  grey: Uint8Array;
}

export function toLook(pixels: Uint8ClampedArray, width: number, height: number): Look {
  const grey = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < grey.length; i++, p += 4) grey[i] = (pixels[p] * 77 + pixels[p + 1] * 150 + pixels[p + 2] * 29) >> 8;
  return { width, height, grey };
}

/** Letters stand out from what is behind them by at least this much. */
const INK = 36;
/** A gap wider than this share of the height ends a word. Letters stand closer, spaces are wider. */
const GAP = 0.24;
/** How far an edge is moved at most, in heights of the box. */
const REACH = 6;

/** Grows a box sideways until it no longer ends in the middle of a word, and leaves some room around it. */
export function coverWords({ width, height, grey }: Look, box: Box): Box {
  const tall = Math.max(1, box.h * height);
  // A little higher than the letters. Otherwise an upright stroke fills its column and looks like a gap.
  const top = Math.max(0, Math.floor(box.y * height - tall * 0.1 - 1));
  const bottom = Math.min(height, Math.ceil((box.y + box.h) * height + tall * 0.1 + 1));
  let left = Math.round(box.x * width);
  let right = Math.round((box.x + box.w) * width);
  // Faces and whole panels have no words to complete.
  const isLine = tall < height * 0.09 && right - left > tall * 0.5;
  if (isLine) {
    const inked = (x: number) => {
      let low = 255;
      let high = 0;
      for (let y = top; y < bottom; y++) {
        const value = grey[y * width + x];
        if (value < low) low = value;
        if (value > high) high = value;
      }
      return high - low >= INK;
    };
    const widest = Math.max(2, Math.round(tall * GAP));
    const grow = (edge: number, step: 1 | -1) => {
      let found = edge;
      const last = Math.min(width - 1, Math.max(0, edge + step * Math.round(tall * REACH)));
      for (let x = Math.min(width - 1, Math.max(0, edge)); x !== last + step && Math.abs(x - found) <= widest; x += step) if (inked(x)) found = x;
      return found;
    };
    left = grow(left, -1);
    right = grow(right, 1);
  }
  const [aside, above] = isLine ? [tall * 0.3 + 1, tall * 0.22 + 1] : [width * 0.006, height * 0.006];
  const x = Math.max(0, (left - aside) / width);
  const y = Math.max(0, box.y - above / height);
  return { x, y, w: Math.min(1, (right + aside) / width) - x, h: Math.min(1, box.y + box.h + above / height) - y };
}

/** Part of a picture, in pixels. The right and lower edges do not belong to it. */
interface Area {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
interface Shift {
  dx: number;
  dy: number;
}
const shifted = (a: Area, { dx, dy }: Shift): Area => ({ left: a.left + dx, top: a.top + dy, right: a.right + dx, bottom: a.bottom + dy });
const around = (a: Area, b: Area): Area => ({ left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) });
const between = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** Mean difference between an area and the same one in another picture, or infinity as soon as it is above the limit. */
function difference(a: Look, b: Look, { left, top, right, bottom }: Area, { dx, dy }: Shift, limit: number, step = 1): number {
  const rows = bottom - top;
  const count = Math.ceil((right - left) / step) * rows;
  let sum = 0;
  for (let i = 0; i < rows; i++) {
    // Starts in the middle, where the letters are. The edges are blank and fit almost anywhere.
    const y = top + ((i + (rows >> 1)) % rows);
    let p = y * a.width + left;
    let q = (y + dy) * b.width + left + dx;
    for (let x = left; x < right; x += step, p += step, q += step) sum += Math.abs(a.grey[p] - b.grey[q]);
    if (sum > limit * count) return Infinity;
  }
  return sum / count;
}

/** How much there is to recognise: the mean distance from the average. */
function detailOf({ width, grey }: Look, { left, top, right, bottom }: Area): number {
  const count = (right - left) * (bottom - top);
  let sum = 0;
  for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) sum += grey[y * width + x];
  const mean = sum / count;
  let away = 0;
  for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) away += Math.abs(grey[y * width + x] - mean);
  return away / count;
}

/** With less detail than this, an area is as good as blank, and there is blank space everywhere. */
const FAINT = 3;

/**
 * Where the content of an area went in another picture. Pages scroll, so it is looked for above and below, and then to
 * the sides. Of several that look the same, the nearest counts.
 */
export function whereIs(from: Look, to: Look, area: Area): Shift | null {
  if (from.width !== to.width || from.height !== to.height || area.right <= area.left || area.bottom <= area.top) return null;
  const detail = detailOf(from, area);
  if (detail < FAINT) return null;
  const here = { dx: 0, dy: 0 };
  if (difference(from, to, area, here, between(detail * 0.3, 2, 4)) < Infinity) return here;
  let least = between(detail * 0.2, 1.5, 8);
  let best: Shift | null = null;
  const attempt = (shift: Shift) => {
    // Every third column is enough to rule out nearly all places.
    if (difference(from, to, area, shift, least * 1.5, 3) === Infinity) return;
    const error = difference(from, to, area, shift, least);
    if (error < least) [least, best] = [error, shift];
  };
  for (let d = 1; d < from.height; d++) {
    if (area.top - d >= 0) attempt({ dx: 0, dy: -d });
    if (area.bottom + d <= from.height) attempt({ dx: 0, dy: d });
  }
  if (!best)
    for (let d = 1; d < from.width; d++) {
      if (area.left - d >= 0) attempt({ dx: -d, dy: 0 });
      if (area.right + d <= from.width) attempt({ dx: d, dy: 0 });
    }
  return best;
}

/** Something to cover, for a run of stills in which it can be seen. */
export interface Cover {
  kinds: PrivateKind[];
  /** The still with which the run begins. */
  first: number;
  /** Where it is in that still and in those after it. All of the same size. */
  boxes: Box[];
  /** The same number for the same thing, also when it comes back later. */
  thing: number;
}

interface Thing {
  kinds: Set<PrivateKind>;
  /** In the still where it was found first. */
  area: Area;
  /** How far from there it is in each still. Null where it cannot be seen. */
  moved: (Shift | null)[];
  /** The stills in which the model saw it. */
  told: Set<number>;
}

const size = ({ left, top, right, bottom }: Area) => (right - left) * (bottom - top);

/** Whether two areas are the same thing, or follow each other on one line, as a name and an address often do. */
function together(a: Area, b: Area): boolean {
  const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  if (h <= 0) return false;
  if (w > 0 && (w * h) / Math.min(size(a), size(b)) >= 0.6) return true;
  const [low, high] = [a.bottom - a.top, b.bottom - b.top].sort((x, y) => x - y);
  return high < low * 1.8 && h >= low * 0.6 && w > -low * 0.5;
}

/** Joins two things that are together in a still. Null when they go different ways in another one. */
function join(a: Thing, b: Thing, still: number): Thing | null {
  const [mine, theirs] = [a.moved[still]!, b.moved[still]!];
  const offset = { dx: theirs.dx - mine.dx, dy: theirs.dy - mine.dy };
  const moved = a.moved.map((shift, k) => {
    const other = b.moved[k] && { dx: b.moved[k].dx - offset.dx, dy: b.moved[k].dy - offset.dy };
    if (shift && other && Math.max(Math.abs(shift.dx - other.dx), Math.abs(shift.dy - other.dy)) > 2) return undefined;
    return shift ?? other;
  });
  if (moved.includes(undefined)) return null;
  return { kinds: new Set([...a.kinds, ...b.kinds]), area: around(a.area, shifted(b.area, offset)), moved: moved as Thing['moved'], told: new Set([...a.told, ...b.told]) };
}

/** How many pictures away a place may have been copied from. */
const COPIED = 3;

/**
 * Between pictures that look much alike, a model sometimes repeats the place from the one before although the page has
 * scrolled on. Such a place holds something else. It is given away by the thing itself, which can be seen in that
 * picture somewhere else and was not reported there.
 */
function isCopy(thing: Thing, things: readonly Thing[]): boolean {
  return [...thing.told].every((still) => {
    const place = shifted(thing.area, thing.moved[still]!);
    return things.some((other) => {
      if (other === thing || other.told.size <= thing.told.size || other.told.has(still) || !other.moved[still]) return false;
      return [...other.told].some((k) => {
        if (Math.abs(k - still) > COPIED) return false;
        const there = shifted(other.area, other.moved[k]!);
        const w = Math.min(place.right, there.right) - Math.max(place.left, there.left);
        const h = Math.min(place.bottom, there.bottom) - Math.max(place.top, there.top);
        return w > 0 && h > 0 && (w * h) / size(place) > 0.7;
      });
    });
  });
}

/**
 * Completes what was found: whole words, one cover for each thing, and every still in which it can be seen, also where it
 * was overlooked. Takes a pause now and then, so that the page stays responsive.
 */
export async function toCovers(findings: readonly { still: number; kind: PrivateKind; box: Box }[], looks: readonly Look[]): Promise<Cover[]> {
  const things: Thing[] = [];
  let paused = performance.now();
  for (const { still, kind, box: rough } of findings) {
    const look = looks[still];
    const { width, height } = look;
    const box = coverWords(look, rough);
    const area = {
      left: Math.floor(box.x * width + 1e-6), top: Math.floor(box.y * height + 1e-6),
      right: Math.min(width, Math.ceil((box.x + box.w) * width - 1e-6)), bottom: Math.min(height, Math.ceil((box.y + box.h) * height - 1e-6)),
    };
    // What is known to be here already needs no search of its own.
    const known = things.find((t) => {
      const shift = t.moved[still];
      const there = shift && shifted(t.area, shift);
      return there && there.left <= area.left + 2 && there.top <= area.top + 2 && there.right >= area.right - 2 && there.bottom >= area.bottom - 2;
    });
    if (known) {
      known.kinds.add(kind);
      known.told.add(still);
      continue;
    }
    if (performance.now() - paused > 40) {
      await new Promise((resolve) => setTimeout(resolve));
      paused = performance.now();
    }
    let thing: Thing = { kinds: new Set([kind]), area, moved: looks.map((other, k) => (k === still ? { dx: 0, dy: 0 } : whereIs(look, other, area))), told: new Set([still]) };
    // Joining can make a thing large enough to meet another one, so this goes on until nothing fits any more.
    for (let i = 0; i < things.length; i++) {
      const other = things[i];
      const meeting = thing.moved.findIndex((shift, k) => shift && other.moved[k] && together(shifted(thing.area, shift), shifted(other.area, other.moved[k])));
      const joined = meeting >= 0 && join(other, thing, meeting);
      if (!joined) continue;
      thing = joined;
      things.splice(i, 1);
      i = -1;
    }
    things.push(thing);
  }

  return things.filter((thing) => !isCopy(thing, things)).flatMap(({ kinds, area, moved }, thing) => {
    const covers: Cover[] = [];
    moved.forEach((shift, k) => {
      if (!shift) return;
      const { width, height } = looks[k];
      const there = shifted(area, shift);
      const box = { x: there.left / width, y: there.top / height, w: (area.right - area.left) / width, h: (area.bottom - area.top) / height };
      if (k > 0 && moved[k - 1]) covers.at(-1)!.boxes.push(box);
      else covers.push({ kinds: [...kinds], first: k, boxes: [box], thing });
    });
    return covers;
  });
}
