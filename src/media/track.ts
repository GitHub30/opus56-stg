import type { Area, Engine, Grey, Match, Spot } from '../engine/types.ts';

export function crop(image: Grey, x: number, y: number, width: number, height: number): Grey {
  const data = new Uint8Array(width * height);
  for (let row = 0; row < height; row++) data.set(image.data.subarray((y + row) * image.width + x, (y + row) * image.width + x + width), row * width);
  return { width, height, data };
}

/** What something looks like. */
interface Look {
  grey: Grey;
  /** Mean distance of the pixels from their average: how much there is to recognise. */
  detail: number;
}
function look(image: Grey, { x, y, width, height }: Area): Look {
  const grey = crop(image, x, y, width, height);
  const mean = grey.data.reduce((sum, value) => sum + value, 0) / grey.data.length;
  return { grey, detail: grey.data.reduce((sum, value) => sum + Math.abs(value - mean), 0) / grey.data.length };
}

/** Share of its detail by which something may differ and still be the same, right where it has to be, and anywhere. */
const LIKELY = 0.25;
const SURELY = 0.2;
/** Two things that differ by less than this share look alike. Other text of the same size differs by a fifth or more. */
const ALIKE = 0.13;
/** Differences of this size are left by the compression of the video. */
const NOISE = 0.4;
/** With less detail than this, anything blank would do. */
const BLANK = 2;
/** Some part of the picture gets brighter or darker by this much when anything happens. */
const STILL = 0.7;
/** How well the surroundings have to fit to go by them, and to believe that something has come back. */
const ENOUGH = 0.6;
const SAFELY = 0.8;
/** How far from where the surroundings lead it may be, and how far after it was out of sight. */
const NEARBY = 2;
const LONG_GONE = 5;
/** After this many pixels the surroundings are looked at anew. Doing so every time would add up errors. */
const RENEW = 16;
/** Most pixels from one picture to the next with which one row of a table is not mixed up with another. */
const JUMP = 16;
/** How much it counts whether it went along with what moves until now, and that it is no longer where it was. */
const HABIT = 0.3;
const GONE = 0.5;

/** Where something is, and how much of what can be seen of its surroundings is there, 0..1. */
interface Led extends Spot {
  share: number;
}

const between = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

export interface Followed extends Spot {
  /** False while the patch is out of sight. The position is then where it was last expected. */
  seen: boolean;
}

/**
 * Follows a patch of the picture through frames that arrive one by one. Works on small greyscale images.
 *
 * Rows of a table, buttons and labels look so much alike in a small picture that a patch alone does not tell where it
 * went. Its surroundings do. So they lead, and the patch only has a say in whether it is really there.
 */
export class Tracker {
  private readonly original: Look;
  /** What it looked like last. It may change bit by bit, for example while someone types into it. */
  private recent: Look;
  private at: Spot;
  private previous: Grey;
  /** The picture that the surroundings are compared with, and where the patch was in it. */
  private anchor: { image: Grey; at: Spot };
  private readonly home: { image: Grey; at: Spot };
  /** Share of its detail by which it may differ when it turns up anywhere: half of what its closest double does. */
  private readonly sure: number;
  /** The surroundings tell where it is, but something is in front of it, or it is beyond the edge. */
  private hidden = false;
  /** Nothing tells where it is. */
  private lost = false;
  /** It has been lost or beyond the edge since it was last seen. */
  private away = false;
  /** Everything has moved so far at once that this may be on the wrong row since then. */
  private jumped = false;
  /** 1 when it goes along with what moves around it, such as a page, -1 when it stays, and 0 while that is not known. */
  private habit = 0;
  /** What speaks for having gone along in the last picture. */
  private went = 0;

  constructor(private readonly engine: Pick<Engine, 'find' | 'shift' | 'change'>, first: Grey, private readonly box: Area) {
    this.original = this.recent = look(first, box);
    this.at = { x: box.x, y: box.y };
    this.previous = first;
    this.home = this.anchor = { image: first, at: this.at };
    this.sure = Math.min(SURELY, this.double(first) / 2);
  }

  next(image: Grey): Followed {
    if (this.engine.change(this.previous, image) < STILL) return this.answer();
    this.went = 0;
    let led = this.lost ? null : this.led(image);
    if (led && Math.max(Math.abs(led.x - this.at.x), Math.abs(led.y - this.at.y)) > JUMP) this.jumped = true;
    // What comes back into view has to be in the same place as in the beginning, and not just look like it.
    if (!led || this.away || this.jumped) {
      const home = this.back(image, led ?? this.at);
      if (home && home.share > (led?.share ?? 0)) {
        led = home;
        this.anchor = this.home;
      }
      if (home && led?.x === home.x && led.y === home.y) this.jumped = false;
    }

    let found = led && this.near(image, led);
    // It may have stayed in front of what moves, or moved on its own.
    if (!found && !this.hidden && !this.lost) found = this.fit(image, this.original, this.at, 0, this.sure) ?? this.elsewhere(image, led);
    if (!found && (this.hidden || !led)) found = this.anywhere(image);

    if (found) {
      if (Math.abs(this.went) > HABIT) this.habit = Math.sign(this.went);
      this.at = { x: found.x, y: found.y };
      this.hidden = this.lost = this.away = false;
      const { width, height } = this.box;
      if (found.x >= 0 && found.y >= 0 && found.x + width <= image.width && found.y + height <= image.height) this.recent = look(image, { ...this.at, width, height });
    } else if (led) {
      this.at = led;
      this.hidden = true;
      this.lost = false;
      this.away ||= this.gone();
    } else {
      this.at = this.inside(image);
      this.lost = this.away = true;
    }
    this.previous = image;
    if (!this.hidden && Math.max(Math.abs(this.at.x - this.anchor.at.x), Math.abs(this.at.y - this.anchor.at.y)) >= RENEW) this.anchor = { image, at: this.at };
    return this.answer();
  }

  /** Something that slid over the edge is waited for there. Part of it may still show. */
  private answer(): Followed {
    return { ...(this.gone() ? this.inside(this.previous) : this.at), seen: !this.hidden && !this.lost };
  }
  /** Whether more than half of it is beyond the edge. */
  private gone(): boolean {
    const { x, y } = this.inside(this.previous);
    return Math.abs(this.at.x - x) * 2 > this.box.width || Math.abs(this.at.y - y) * 2 > this.box.height;
  }
  private inside(image: Grey, { x, y } = this.at): Spot {
    return { x: between(x, 0, image.width - this.box.width), y: between(y, 0, image.height - this.box.height) };
  }

  /** Where the surroundings say that it is now. Null when they are gone as well. */
  private led(image: Grey): Led | null {
    const { box, recent, hidden, habit } = this;
    // While it is hidden, what is right beside it says nothing about it.
    const gone = !hidden && !habit && recent.detail >= BLANK && !this.fit(image, recent, this.at, 0, LIKELY);
    const tends = gone ? GONE : hidden ? habit : habit * HABIT;
    for (;;) {
      const { image: then, at } = this.anchor;
      const { width, height } = box;
      const moved = this.engine.shift(image, then, { ...this.inside(then, at), width, height }, { x: this.at.x - at.x, y: this.at.y - at.y }, tends);
      this.went = moved.went;
      if (moved.share >= ENOUGH) return { x: at.x + moved.x, y: at.y + moved.y, share: moved.share };
      if (then === this.previous) return null;
      this.anchor = { image: this.previous, at: this.at };
    }
  }

  /** Where the surroundings that it had in the beginning are now. */
  private back(image: Grey, { x, y }: Spot): Led | null {
    const { image: then, at } = this.home;
    const moved = this.engine.shift(image, then, this.box, { x: x - at.x, y: y - at.y }, Math.max(0, this.habit));
    return moved.share >= SAFELY ? { x: at.x + moved.x, y: at.y + moved.y, share: moved.share } : null;
  }

  /** Where exactly it is, close to where it should be. */
  private near(image: Grey, spot: Spot): Match | null {
    const { original, recent } = this;
    const reach = this.hidden ? LONG_GONE : NEARBY;
    // Something that faded away bit by bit is no longer there.
    return this.fit(image, original, spot, reach, LIKELY) ?? (recent.detail * 2 < original.detail ? null : this.fit(image, recent, spot, reach, LIKELY));
  }

  /**
   * Compares as much of it as can be in the picture. Blank ground proves nothing where it is not expected, and never tells
   * where exactly it is.
   */
  private fit(image: Grey, { grey, detail }: Look, spot: Spot, around: number, share: number): Match | null {
    if (detail < BLANK && share < LIKELY) return null;
    const reach = detail < BLANK ? 0 : around;
    const [left, right] = [Math.max(0, reach - spot.x), Math.min(grey.width, image.width - spot.x - reach)];
    const [top, bottom] = [Math.max(0, reach - spot.y), Math.min(grey.height, image.height - spot.y - reach)];
    const [width, height] = [right - left, bottom - top];
    if (width < 4 || height < 4 || width * height * 2 < grey.width * grey.height) return null;
    const part = width === grey.width && height === grey.height ? grey : crop(grey, left, top, width, height);
    const [x, y] = [spot.x + left - reach, spot.y + top - reach];
    const match = this.engine.find(crop(image, x, y, width + reach * 2, height + reach * 2), part, { x: reach, y: reach });
    return match.error <= Math.max(NOISE, detail * share) ? { x: match.x + x - left, y: match.y + y - top, error: match.error } : null;
  }

  /** Something that was seen until now. What looks the same but was there before is not it. */
  private elsewhere(image: Grey, led: Spot | null): Match | null {
    if (!this.telling) return null;
    const [[match, seen]] = [this.original, this.recent].map((one) => [this.engine.find(image, one.grey, this.at), one] as const).sort(([a], [b]) => a.error - b.error);
    if (seen.detail < BLANK || match.error > seen.detail * this.sure) return null;
    if (!led) return this.double(this.previous) < ALIKE ? null : match;
    const before = { x: match.x - led.x + this.at.x, y: match.y - led.y + this.at.y };
    return this.fit(this.previous, seen, before, NEARBY, LIKELY) ? null : match;
  }

  /** Something that was out of sight, unless it has a double. */
  private anywhere(image: Grey): Match | null {
    const { grey, detail } = this.original;
    if (!this.telling) return null;
    const match = this.engine.find(image, grey, this.inside(image));
    return match.error <= detail * this.sure ? match : null;
  }

  /** Whether its look alone tells it from everything else. */
  private get telling(): boolean {
    return this.sure >= ALIKE / 2 && this.sure * this.original.detail >= NOISE;
  }

  /** The share of its detail by which the most similar other thing in an image differs. Anything blank has doubles. */
  private double(image: Grey): number {
    const { grey, detail } = this.original;
    if (detail < BLANK) return 0;
    const { x, y } = this.inside(image);
    const rest = { ...image, data: image.data.slice() };
    for (let row = y; row < y + grey.height; row++) rest.data.fill(row % 2 ? 255 : 0, row * image.width + x, row * image.width + x + grey.width);
    return this.engine.find(rest, grey, { x, y }).error / detail;
  }
}
