import type { AiResults, Box, ClipFacts, Command } from '../../shared/ai-tasks.ts';
import type { Found, Span } from '../editor/analysis.ts';
import { cropPixels, newId, turnedSize, type HideKind, type Overlay, type Path, type Project, type Rect } from '../editor/project.ts';
import { cutRanges, merge, outputDuration, restoreRange, setSpeed, sourceDuration, toOutput, toSource, type Segments } from '../editor/timeline.ts';
import type { Interval } from '../recorder/autocut.ts';
import type { Cover } from './covers.ts';
import type { Shot } from './shots.ts';

/** Turns answers of a model into edits. Nothing here talks to anyone or knows the page. */

interface Frame {
  width: number;
  height: number;
}

const COVER_COLOR = '#141414';
const MARK_COLOR = '#f0642d';
/** Shortest result that can still be exported. */
const SHORTEST = 0.05;

/** From fractions of the finished picture to fractions of the whole frame. */
function inFrame(project: Project, media: Frame, box: Box): Rect {
  const crop = cropPixels(project, media.width, media.height);
  const { width, height } = turnedSize(project, media.width, media.height);
  return { x: (crop.x + box.x * crop.width) / width, y: (crop.y + box.y * crop.height) / height, w: (box.w * crop.width) / width, h: (box.h * crop.height) / height };
}

/** A stretch of the edited clip, in the source. */
function inSource(segments: Segments, { from, to }: { from: number; to: number }): Interval {
  const total = outputDuration(segments);
  const start = from <= 0.02 ? 0 : toSource(segments, from);
  const end = to >= total - 0.02 ? sourceDuration(segments) : toSource(segments, to);
  return { start, end };
}

/** What a model needs to know about the clip as it is now. */
export function clipFacts(project: Project, idle: readonly Interval[] | null): ClipFacts {
  const { segments } = project;
  const total = outputDuration(segments);
  const round = (value: number) => Math.round(value * 100) / 100;
  const spans = (idle ?? []).map((r): [number, number] => [round(toOutput(segments, r.start)), round(toOutput(segments, r.end))]);
  return {
    duration: round(total),
    idle: spans.filter(([from, to]) => to - from > 0.1).slice(0, 200),
    cuts: segments.filter((s) => s.cut).length,
    cropped: project.crop !== null,
    overlays: project.overlays
      .map((o) => ({ id: o.id, kind: o.kind, ...(o.text && { text: o.text.slice(0, 300) }), from: round(toOutput(segments, o.start)), to: round(toOutput(segments, o.end)) }))
      .filter((o) => o.to > o.from).slice(0, 100),
  };
}

/** An arrow that ends at the border of an area, coming from the side with more room. */
function arrowTo(area: Rect, { width, height }: Frame): Rect {
  const [x, y, w, h] = [area.x * width, area.y * height, area.w * width, area.h * height];
  const [cx, cy] = [x + w / 2, y + h / 2];
  const [dx, dy] = [cx < width / 2 ? Math.SQRT1_2 : -Math.SQRT1_2, cy < height / 2 ? Math.SQRT1_2 : -Math.SQRT1_2];
  const out = Math.min(w, h) * Math.SQRT1_2 + Math.min(width, height) * 0.01;
  const length = Math.min(width, height) * 0.2;
  const [tipX, tipY] = [cx + dx * out, cy + dy * out];
  return { x: (tipX + dx * length) / width, y: (tipY + dy * length) / height, w: (-dx * length) / width, h: (-dy * length) / height };
}

/** The index of the shot that shows best what is on screen in a stretch of the edited clip, or -1 when there are none. */
export function shotIn(shots: readonly Shot[], { from, to }: { from: number; to: number }): number {
  const middle = (from + to) / 2;
  const away = ({ time }: Shot) => Math.abs(time - middle) + (time >= from && time <= to ? 0 : 1e6);
  return shots.reduce((best, s, i) => (best < 0 || away(s) < away(shots[best]) ? i : best), -1);
}

const alike = (a: Segments, b: Segments) =>
  a.length === b.length && a.every((s, i) => s.start === b[i].start && s.end === b[i].end && s.cut === b[i].cut && s.speed === b[i].speed && s.why === b[i].why);

/** Something on the timeline that belongs to a thing in the picture and has to move along with it. */
export interface Tied {
  /** Of the overlay. */
  id: string;
  cover: Cover;
  /** Where the thing is in each still of the cover, in fractions of the whole frame. */
  places: Rect[];
  /** What the overlay has to be like when the thing is there. */
  shape: (at: Place) => Partial<Overlay>;
}

/** What is known about the footage besides the project. */
export interface Footage extends Frame {
  shots: readonly Shot[];
  /** Seconds between two looks at the footage: a change is only known to have happened between them. */
  slack: number;
}

/**
 * Carries out commands. Null when nothing would be left of the clip. The same project when there is nothing to do.
 * `things` has what the areas of some commands show, and where that is in the other stills.
 */
export function applyCommands(
  project: Project, media: Footage, commands: readonly Command[], idle: readonly Interval[] | null, things: ReadonlyMap<Command, Cover> = new Map(),
): { project: Project; tied: Tied[] } | null {
  const before = project.segments;
  const whole = turnedSize(project, media.width, media.height);
  let { segments, crop } = project;
  let overlays = [...project.overlays];

  if (commands.some((c) => c.do === 'restore-cuts'))
    segments = segments.filter((s) => s.cut && s.why !== 'app').reduce<Segments>((all, s) => restoreRange(all, s), segments);
  // Several parts to keep belong together: only what is in none of them goes.
  const keep = commands.flatMap((c) => (c.do === 'keep' ? [inSource(before, c)] : [])).sort((a, b) => a.start - b.start);
  if (keep.length > 0) {
    const gaps: Interval[] = [];
    let end = 0;
    for (const part of keep) {
      if (part.start > end) gaps.push({ start: end, end: part.start });
      end = Math.max(end, part.end);
    }
    segments = cutRanges(segments, [...gaps, { start: end, end: sourceDuration(segments) }], 'ai');
  }
  const tied: Tied[] = [];
  /** Adds an overlay, tied to what it belongs to if that is known. */
  const add = (command: Extract<Command, { do: 'hide' | 'mark' }>, look: Pick<Overlay, 'kind' | 'color' | 'size' | 'text'>, when: Interval, rect: (area: Rect) => Rect) => {
    const id = newId();
    const cover = things.get(command);
    const hiding = command.do === 'hide';
    if (!cover) {
      overlays.push({ id, by: 'ai', ...look, ...when, ...rect(inFrame(project, media, command.box)) });
      return;
    }
    // A mark is there when it was asked for. A cover stays for as long as the thing can be seen, whatever the model thought.
    const shape = ({ start, end, path, ...area }: Place) => ({
      ...rect(area), path, ...(hiding ? { start: Math.min(when.start, start), end: Math.max(when.end, end) } : when),
    });
    const places = coverPlaces(project, media, cover);
    tied.push({ id, cover, places, shape });
    overlays.push({ id, by: 'ai', ...look, ...shape(placeCover(cover, places, media, sourceDuration(before))) });
  };
  for (const command of commands) {
    if (command.do === 'cut') segments = cutRanges(segments, [inSource(before, command)], 'ai');
    else if (command.do === 'speed') segments = setSpeed(segments, inSource(before, command), command.speed);
    else if (command.do === 'cut-idle') segments = cutRanges(segments, idle ?? [], 'idle');
    else if (command.do === 'crop') crop = inFrame(project, media, command.box);
    else if (command.do === 'reset-crop') crop = null;
    else if (command.do === 'remove') overlays = overlays.filter((o) => o.id !== command.id);
    else if (command.do === 'hide') add(command, { kind: command.kind, color: COVER_COLOR, size: 6 }, inSource(before, command), (area) => area);
    else if (command.do === 'mark') {
      const look = { kind: command.kind, color: MARK_COLOR, size: command.kind === 'text' ? 3 : 5, ...(command.text && { text: command.text }) };
      add(command, look, inSource(before, command), (area) => (command.kind === 'arrow' ? arrowTo(area, whole) : area));
    }
  }
  if (outputDuration(segments) < SHORTEST) return null;
  segments = merge(segments);
  const same = alike(segments, before) && crop === project.crop && overlays.length === project.overlays.length && overlays.every((o, i) => o === project.overlays[i]);
  return { project: same ? project : { ...project, segments, crop, overlays }, tied };
}

const coverPlaces = (project: Project, media: Frame, { boxes }: Cover): Rect[] => boxes.map((box) => inFrame(project, media, box));

/** Below this share of the frames, the search was not on to the right thing. */
const SURE = 0.3;
/** Less than this is not movement, in fractions of the picture. */
const STILL = 0.0008;
/** Shorter than any frame. Lets a path jump. */
const INSTANT = 1e-4;

type Place = Pick<Overlay, 'x' | 'y' | 'w' | 'h' | 'start' | 'end' | 'path'>;

/**
 * Where and when a cover has to be. Known from the start is where the thing is in each still, so at first it jumps from
 * one to the next. `found` has, for each still, how the thing was then followed from there. Better a cover that is there
 * a moment too long than something private that flashes up.
 */
export function placeCover({ first }: Cover, places: readonly Rect[], { shots, slack }: Pick<Footage, 'shots' | 'slack'>, duration: number, found: readonly (Found | null | undefined)[] = []): Place {
  const [home] = places;
  const last = first + places.length - 1;
  let start = Math.max(0, shots[first].from - slack);
  let end = Math.min(duration, shots[last].to + slack);
  const [before, after] = [found[0], found[places.length - 1]];
  if (before) start = Math.max(0, Math.min(start, before.first));
  if (after) end = Math.min(duration, Math.max(end, after.last + slack));

  const path: Path = { t: [], dx: [], dy: [] };
  const add = (t: number, dx: number, dy: number) => {
    const n = path.t.length;
    // Three in a row at the same place say no more than two.
    if (n > 1 && path.dx[n - 1] === dx && path.dy[n - 1] === dy && path.dx[n - 2] === dx && path.dy[n - 2] === dy) path.t[n - 1] = t;
    else [path.t[n], path.dx[n], path.dy[n]] = [t, dx, dy];
  };
  places.forEach((place, i) => {
    const [x, y] = [place.x - home.x, place.y - home.y];
    const from = i === 0 ? start : shots[first + i].from;
    const to = i === places.length - 1 ? end : shots[first + i].to;
    const piece = found[i];
    if (piece && piece.seen >= SURE) {
      const { t, dx, dy } = piece.path;
      t.forEach((time, k) => {
        if ((i === 0 || time >= from) && (i === places.length - 1 || time < to)) add(time, x + dx[k], y + dy[k]);
      });
    } else {
      add(from, x, y);
      add(to - INSTANT, x, y);
    }
  });
  const moves = path.dx.some((d) => Math.abs(d) > STILL) || path.dy.some((d) => Math.abs(d) > STILL);
  return { ...home, start, end, path: moves ? path : undefined };
}

/** Covers what was found, each for as long as it can be seen. */
export function applyCovers(project: Project, media: Footage, covers: readonly Cover[], kind: HideKind): { project: Project; tied: Tied[] } {
  const duration = sourceDuration(project.segments);
  const tied = covers.map((cover): Tied => ({ id: newId(), cover, places: coverPlaces(project, media, cover), shape: (place) => place }));
  const added = tied.map(({ id, cover, places }): Overlay => ({ id, by: 'ai', kind, color: COVER_COLOR, size: 6, ...placeCover(cover, places, media, duration) }));
  return { project: { ...project, overlays: [...project.overlays, ...added] }, tied };
}

const STEP = 'step-';

/** Writes a caption at the lower edge for each step. Captions from an earlier time are replaced. */
export function applySteps(project: Project, media: Frame, steps: AiResults['steps']['steps'], shots: readonly Shot[]): Project {
  const place = inFrame(project, media, { x: 0.04, y: 0.82, w: 0.92, h: 0.14 });
  const duration = sourceDuration(project.segments);
  const captions = steps.map(({ still, text }, i): Overlay => ({
    id: STEP + newId(), by: 'ai', kind: 'text', color: COVER_COLOR, size: 2, text, ...place,
    start: i === 0 ? 0 : shots[still].from, end: steps[i + 1] ? shots[steps[i + 1].still].from : duration,
  }));
  return { ...project, overlays: [...project.overlays.filter((o) => !o.id.startsWith(STEP)), ...captions] };
}

type Activity = { rate: number; values: ArrayLike<number>; complete: boolean } | null;

/** Whether anything moves within a shot. Where nobody has looked yet, it may. */
function moves(activity: Activity, shot: Shot | undefined, slack: number): boolean {
  if (!shot) return false;
  if (!activity) return true;
  const { rate, values, complete } = activity;
  // Each value tells what has changed since the look before. The first one of a shot is what the shot began with.
  const [first, last] = [Math.floor((shot.from + slack) * rate + 0.01) + 1, Math.round(shot.at * rate)];
  if (last >= values.length && !complete) return true;
  for (let i = first; i <= Math.min(values.length - 1, last); i++) if (values[i] > 2) return true;
  return false;
}

export interface Round {
  /** The shot in which the areas are where they are known to be. */
  number: number;
  inside: Tied[];
  /** Stretches to follow them through. */
  spans: Span[];
}

/**
 * Where something has to be followed, and what. In the middle of a shot in which nothing moves, everything stays where it
 * is. But whatever comes, goes or moves between two shots does so in the few frames between two looks, and those are
 * always looked at.
 */
export function toFollow(tied: readonly Tied[], { shots, slack }: Pick<Footage, 'shots' | 'slack'>, activity: Activity): Round[] {
  return shots.flatMap((shot, number): Round[] => {
    const inside = tied.filter(({ cover, places }) => number >= cover.first && number < cover.first + places.length);
    if (inside.length === 0) return [];
    const changes = (step: 1 | -1) => shots[number + step] !== undefined && inside.some(({ cover, places }) => {
      const [here, there] = [places[number - cover.first], places[number - cover.first + step]];
      return !there || Math.abs(here.x - there.x) > STILL || Math.abs(here.y - there.y) > STILL;
    });
    const [arrives, leaves] = [changes(-1), changes(1)];
    // A shot joins several looks, of which only the last is known. What is gone in the next one may still be there when
    // that begins, and the other way round.
    const [previous, next] = [shots[number - 1], shots[number + 1]];
    const from = Math.max(0, shot.from - slack);
    const to = shot.to + slack;
    const before = arrives && moves(activity, previous, slack) ? previous.from : from;
    const after = leaves && moves(activity, next, slack) ? next.to : to;
    if (moves(activity, shot, slack)) return [{ number, inside, spans: [{ time: shot.at, from, to, before, after }] }];
    const first = Math.min(shot.at, number === 0 ? 0 : shot.from + slack);
    const spans = [
      ...(arrives ? [{ time: first, from, to: first, before, after: first }] : []),
      ...(leaves ? [{ time: shot.at, from: shot.at, to, before: shot.at, after }] : []),
    ];
    return spans.length > 0 ? [{ number, inside, spans }] : [];
  });
}

/** What was found on both ends of a shot, as one. */
export function joinFound(parts: readonly Found[]): Found {
  const path: Path = { t: [], dx: [], dy: [] };
  for (const part of parts) for (const key of ['t', 'dx', 'dy'] as const) path[key].push(...part.path[key]);
  return { path, seen: Math.min(...parts.map((p) => p.seen)), first: Math.min(...parts.map((p) => p.first)), last: Math.max(...parts.map((p) => p.last)) };
}
