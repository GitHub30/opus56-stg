import { kept, sourceDuration, type Segments } from '../editor/timeline.ts';

/** A stretch in which the picture stays much the same, and the moment that shows it best. In source seconds. */
export interface Moment {
  from: number;
  to: number;
  at: number;
}

/** Less change than this between two looks is noise. */
const QUIET = 2;
/** More than this is another picture altogether, however much more it is. */
const ANOTHER = 60;
/** Being on screen for longer than this does not make a picture more important. */
const LONG = 3;

interface Piece {
  /** Index of the first and last look that belongs to it. */
  first: number;
  last: number;
  /** How much changed when it began. */
  change: number;
}

/**
 * Picks the few pictures that show best what happens in a clip. It starts with a new piece wherever something changes and
 * joins neighbours until few enough are left, those that are short or differ little first. Each piece is shown by its
 * last moment, when a page has loaded and a sentence is typed to the end.
 */
export function chooseMoments(segments: Segments, activity: { rate: number; values: ArrayLike<number> } | null, most: number): Moment[] {
  const duration = sourceDuration(segments);
  const rate = activity?.rate ?? 10;
  const count = activity?.values.length ?? Math.max(1, Math.floor(duration * rate));
  const looks: { at: number; change: number }[] = [];
  let skipped = 0;
  for (const s of kept(segments))
    for (let i = Math.max(0, Math.ceil(s.start * rate - 1e-6)); i < count && i / rate < s.end - 1e-6; i++) {
      // Without a survey, every second counts as a change.
      const change = activity ? activity.values[i] : i % Math.round(rate) === 0 ? ANOTHER : 0;
      looks.push({ at: i / rate, change: Math.max(change, looks.length > 0 && i !== skipped + 1 ? ANOTHER : 0) });
      skipped = i;
    }
  if (looks.length === 0) {
    const [first] = kept(segments);
    return first ? [{ from: 0, to: duration, at: first.start }] : [];
  }

  const pieces: Piece[] = [];
  looks.forEach(({ change }, i) => {
    if (i === 0 || change > QUIET) pieces.push({ first: i, last: i, change: Math.min(change, ANOTHER) });
    else pieces.at(-1)!.last = i;
  });
  const seconds = ({ first, last }: Piece) => Math.min(LONG, (last - first + 1) / rate);
  while (pieces.length > most) {
    let best = 1;
    let least = Infinity;
    for (let i = 1; i < pieces.length; i++) {
      const [a, b] = [seconds(pieces[i - 1]), seconds(pieces[i])];
      // As in Ward's clustering: equal neighbours join evenly, instead of one of them swallowing the rest.
      const cost = (pieces[i].change * a * b) / (a + b);
      if (cost < least) [best, least] = [i, cost];
    }
    pieces[best - 1] = { ...pieces[best - 1], last: pieces[best].last };
    pieces.splice(best, 1);
  }

  // A change is noticed at the first look after it, so it happened a little earlier.
  const begins = pieces.map(({ first }, i) => (i === 0 ? 0 : Math.max(looks[first - 1].at, looks[first].at - 0.5 / rate)));
  return pieces.map(({ last }, i) => ({ from: begins[i], to: begins[i + 1] ?? duration, at: looks[last].at }));
}
