import type { Engine, Grey, Match, Spot } from '../engine/types.ts';

export function crop(image: Grey, x: number, y: number, width: number, height: number): Grey {
  const data = new Uint8Array(width * height);
  for (let row = 0; row < height; row++) data.set(image.data.subarray((y + row) * image.width + x, (y + row) * image.width + x + width), row * width);
  return { width, height, data };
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
const BLANK = 0.5;
const between = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
/** Largest error at which it is still the same thing. Never so large that a blank area would do. */
function limits(patch: Grey) {
  const detail = contrast(patch);
  // Blank areas are everywhere.
  if (detail < BLANK) return { limit: -1, strict: -1 };
  return { limit: Math.min(detail * 0.6, between(detail * LOST, 5, 22)), strict: Math.min(detail * 0.4, between(detail * FOUND_AGAIN, 4, 12)) };
}

/** How far around the box its surroundings are compared, and how far from where they lead the box is then looked for. */
const AROUND = { x: 120, y: 48 };
const NEARBY = 3;
/** So much better must something else fit to be believed against the surroundings. */
const CLEARLY = 0.5;

export interface Followed extends Spot {
  /** False while the patch is out of sight. The position is then where it was last expected. */
  seen: boolean;
}

/** Follows a patch of the picture through frames that arrive one by one. Works on small greyscale images. */
export class Tracker {
  private readonly original: Grey;
  private recent: Grey;
  private at: Spot;
  private moved: Spot = { x: 0, y: 0 };
  private lost = false;
  private previous: Grey;
  private readonly limits: { limit: number; strict: number };
  private recentLimits: { limit: number; strict: number };

  constructor(private readonly engine: Pick<Engine, 'find'>, first: Grey, private readonly box: { x: number; y: number; width: number; height: number }) {
    this.original = crop(first, box.x, box.y, box.width, box.height);
    this.recent = this.original;
    this.at = { x: box.x, y: box.y };
    this.previous = first;
    this.limits = this.recentLimits = limits(this.original);
  }

  next(image: Grey): Followed {
    let match = this.engine.find(image, this.original, this.at);
    let { limit } = this.limits;
    // What is being followed may change bit by bit, for example while someone types into it.
    if (match.error > limit / 2 && !this.lost) {
      const again = this.engine.find(image, this.recent, this.at);
      if (again.error < match.error) [match, limit] = [again, this.recentLimits.limit];
    }
    const guided = this.lost || match.error === 0 ? null : this.withSurroundings(image);
    this.previous = image;
    if (guided && match.error > guided.match.error * CLEARLY) ({ match, limit } = guided);
    if (match.error > (this.lost ? this.limits.strict : limit)) {
      if (!this.lost) this.at = this.leave(image);
      this.lost = true;
      return { ...this.at, seen: false };
    }
    this.lost = false;
    this.moved = { x: match.x - this.at.x, y: match.y - this.at.y };
    this.at = { x: match.x, y: match.y };
    const { width, height } = this.box;
    if (match.x >= 0 && match.y >= 0 && match.x + width <= image.width && match.y + height <= image.height) {
      this.recent = crop(image, match.x, match.y, width, height);
      this.recentLimits = limits(this.recent);
    }
    return { ...this.at, seen: true };
  }

  /**
   * Rows of a table look so much alike in a small picture that a neighbour may fit better than the row itself while the
   * page scrolls. What is around it moves along and is far less ambiguous, so it says where to look first.
   */
  private withSurroundings(image: Grey): { match: Match; limit: number } | null {
    const { width, height } = this.box;
    const left = between(this.at.x - AROUND.x, 0, image.width);
    const top = between(this.at.y - AROUND.y, 0, image.height);
    const right = between(this.at.x + width + AROUND.x, 0, image.width);
    const bottom = between(this.at.y + height + AROUND.y, 0, image.height);
    if (right - left < 4 || bottom - top < 4) return null;
    const scene = crop(this.previous, left, top, right - left, bottom - top);
    const there = this.engine.find(image, scene, { x: left, y: top });
    if (there.error > limits(scene).limit) return null;

    const expected = { x: this.at.x + there.x - left, y: this.at.y + there.y - top };
    const x = between(expected.x - NEARBY, 0, image.width);
    const y = between(expected.y - NEARBY, 0, image.height);
    const part = crop(image, x, y, between(expected.x + width + NEARBY, 0, image.width) - x, between(expected.y + height + NEARBY, 0, image.height) - y);
    if (part.width < 4 || part.height < 4) return null;
    for (const [patch, { limit }] of [[this.original, this.limits], [this.recent, this.recentLimits]] as const) {
      const found = this.engine.find(part, patch, { x: expected.x - x, y: expected.y - y });
      if (found.error <= limit) return { match: { x: found.x + x, y: found.y + y, error: found.error }, limit };
    }
    return null;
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
