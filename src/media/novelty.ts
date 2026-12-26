import type { Engine, Grey } from '../engine/types.ts';

/** More change than this at once needs no second look. The cursor of a terminal, which is a whole block, stays below. */
const PLAIN = 30;
/** Less than this is the noise of a video codec. */
const NOISE = 0.15;
/** Seconds back within which a caret has blinked: about one second for all systems, half of it on and half off. */
const LAG = { from: 0.8, to: 1.4 };

/**
 * Judges how much happens, from one look at the footage to the next.
 *
 * On a large screen, one typed letter changes the picture no more than a blinking caret does. But the caret returns to
 * how it looked a second ago, while letters add up. So small changes are compared with the last second as well: what
 * has just been there is nothing new, and what is new counts for as much as has come together since.
 */
export class Novelty {
  private recent: Grey[] = [];
  private readonly from: number;
  private readonly to: number;

  constructor(private readonly change: Engine['change'], rate: number) {
    this.from = Math.max(1, Math.round(LAG.from * rate));
    this.to = Math.max(this.from, Math.ceil(LAG.to * rate));
  }

  next(now: Grey): number {
    const { recent, from, to } = this;
    const before = recent.at(-1);
    if (!before) {
      recent.push(now);
      return 0;
    }
    const direct = this.change(before, now);
    if (direct > PLAIN) {
      // Another picture. Nothing from before it can be compared any more.
      this.recent = [now];
      return direct;
    }
    let fresh = direct;
    let gathered = Infinity;
    if (direct > NOISE)
      for (let lag = 2; lag <= Math.min(to, recent.length); lag++) {
        const change = this.change(recent[recent.length - lag], now);
        fresh = Math.min(fresh, change);
        if (lag >= from) gathered = Math.min(gathered, change);
      }
    recent.push(now);
    if (recent.length > to) recent.shift();
    return fresh > NOISE && gathered < Infinity ? Math.max(fresh, gathered) : fresh;
  }
}
