import type { AutoCutPlan } from '../recorder/autocut.ts';
import { cutRanges, wholeSource, type Segments } from './timeline.ts';

/** Fractions of the turned frame, 0..1. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type HideKind = 'mosaic' | 'blur' | 'fill';
export type MarkKind = 'text' | 'arrow' | 'frame' | 'spotlight';
export const HIDE_KINDS: readonly HideKind[] = ['mosaic', 'blur', 'fill'];
export const MARK_KINDS: readonly MarkKind[] = ['text', 'arrow', 'frame', 'spotlight'];
export const isHiding = (kind: Overlay['kind']): kind is HideKind => HIDE_KINDS.includes(kind as HideKind);

/** Where an overlay is over time, when it follows something that moves. Offsets from its own position. */
export interface Path {
  /** Source seconds, ascending. */
  t: number[];
  dx: number[];
  dy: number[];
}

/** Something drawn over the picture. An arrow points from (x, y) to (x + w, y + h), so its w and h may be negative. */
export interface Overlay extends Rect {
  id: string;
  kind: HideKind | MarkKind;
  /** Source seconds. */
  start: number;
  end: number;
  color: string;
  /** 1..10. Coarseness of a mosaic or blur, size of text, thickness of lines. */
  size: number;
  text?: string;
  path?: Path;
  by: 'user' | 'app' | 'ai';
}

/** All edits. The recording itself is never touched. */
export interface Project {
  segments: Segments;
  /** Quarter turns, clockwise. */
  turns: 0 | 1 | 2 | 3;
  /** Mirrored left to right, after turning. */
  flip: boolean;
  crop: Rect | null;
  /** Bottom to top. */
  overlays: readonly Overlay[];
}

export const newId = () => crypto.randomUUID().slice(0, 8);

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** Room left around the app when it is covered, so its window frame goes too. */
const COVER_MARGIN = 0.012;

export function newProject(duration: number, plan: AutoCutPlan = { mode: 'none' }): Project {
  const project: Project = { segments: wholeSource(duration), turns: 0, flip: false, crop: null, overlays: [] };
  if (plan.mode === 'cut') return { ...project, segments: cutRanges(project.segments, plan.ranges, 'app') };
  if (plan.mode === 'none') return project;
  const x = Math.max(0, plan.box.x - COVER_MARGIN);
  const y = Math.max(0, plan.box.y - COVER_MARGIN * 6);
  return {
    ...project,
    overlays: [{
      id: newId(), kind: 'fill', by: 'app', color: '#141414', size: 5, start: 0, end: duration,
      x, y, w: Math.min(1, plan.box.x + plan.box.w + COVER_MARGIN) - x, h: Math.min(1, plan.box.y + plan.box.h + COVER_MARGIN) - y,
    }],
  };
}

/** Where a point of the frame ends up after one clockwise quarter turn. */
const turnPoint = (x: number, y: number) => ({ x: 1 - y, y: x });

function turnRect<T extends Rect>(rect: T): T {
  // Works on the two corners, so an arrow keeps pointing from the same thing to the same thing.
  const a = turnPoint(rect.x, rect.y);
  const b = turnPoint(rect.x + rect.w, rect.y + rect.h);
  return { ...rect, x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y };
}
const mirrorRect = <T extends Rect>(rect: T): T => ({ ...rect, x: 1 - rect.x, w: -rect.w });

function upright<T extends Rect>(rect: T): T {
  return { ...rect, x: Math.min(rect.x, rect.x + rect.w), y: Math.min(rect.y, rect.y + rect.h), w: Math.abs(rect.w), h: Math.abs(rect.h) };
}
const settle = (overlay: Overlay): Overlay => (overlay.kind === 'arrow' ? overlay : upright(overlay));

/** Turns the picture clockwise. Crop and overlays stay on what they were placed on. */
export function turnProject(project: Project): Project {
  return {
    ...project,
    // The mirror is applied last, so a mirrored picture turns the other way underneath it.
    turns: ((project.turns + (project.flip ? 3 : 1)) % 4) as Project['turns'],
    crop: project.crop && upright(turnRect(project.crop)),
    overlays: project.overlays.map((o) => settle({
      ...turnRect(o),
      path: o.path && { t: o.path.t, dx: o.path.dy.map((d) => -d), dy: o.path.dx },
    })),
  };
}

export function flipProject(project: Project): Project {
  return {
    ...project,
    flip: !project.flip,
    crop: project.crop && upright(mirrorRect(project.crop)),
    overlays: project.overlays.map((o) => settle({
      ...mirrorRect(o),
      path: o.path && { ...o.path, dx: o.path.dx.map((d) => -d) },
    })),
  };
}

/** Size of the whole frame after turning, in source pixels. */
export const turnedSize = (project: Project, width: number, height: number) =>
  project.turns % 2 ? { width: height, height: width } : { width, height };

/** The part of the turned frame that is kept, in whole source pixels. */
export function cropPixels(project: Project, width: number, height: number) {
  const turned = turnedSize(project, width, height);
  const { x, y, w, h } = project.crop ?? { x: 0, y: 0, w: 1, h: 1 };
  const left = clamp(Math.round(x * turned.width), 0, turned.width - 1);
  const top = clamp(Math.round(y * turned.height), 0, turned.height - 1);
  return {
    x: left, y: top,
    width: clamp(Math.round(w * turned.width), 1, turned.width - left),
    height: clamp(Math.round(h * turned.height), 1, turned.height - top),
  };
}

/** Position of an overlay at a moment. Between two known places it moves in a straight line. */
export function placeAt(overlay: Overlay, time: number): Rect {
  const { path, x, y, w, h } = overlay;
  if (!path || path.t.length === 0) return { x, y, w, h };
  const { t, dx, dy } = path;
  let low = 0;
  let high = t.length - 1;
  if (time <= t[0]) high = 0;
  else if (time >= t[high]) low = high;
  else
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (t[middle] <= time) low = middle;
      else high = middle;
    }
  const share = high > low ? (time - t[low]) / (t[high] - t[low]) : 0;
  return { x: x + dx[low] + (dx[high] - dx[low]) * share, y: y + dy[low] + (dy[high] - dy[low]) * share, w, h };
}

export const isShown = (overlay: Overlay, time: number) => time >= overlay.start && time < overlay.end;

/** Files round when their pictures begin, many to a thousandth of a second. */
const HAIR = 1e-3;

/**
 * What lies on a picture that began at `begun`, when it is looked at at `time`. A cover that comes or goes halfway through
 * a picture is there for all of it: the player and an export look at the same one at different moments, and what is hidden
 * at one of them must not show at the other.
 *
 * @param rate pictures per second where something moves. Where nothing does, one may stay for minutes, and only its first
 *   moment is taken as a whole.
 */
export function overlaysOn({ overlays }: Project, begun: number, time: number, rate: number): Overlay[] {
  const until = begun + 1 / rate;
  // Captions follow each other without a gap, and must not lie on top of each other.
  return overlays.filter((overlay) =>
    time < until && isHiding(overlay.kind) ? overlay.start < until - HAIR && overlay.end > begun + HAIR : isShown(overlay, time));
}

/** Whether two versions of an overlay cover the same thing at the same time. */
export const inPlace = (a: Overlay, b: Overlay) =>
  a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h && a.start === b.start && a.end === b.end && a.path === b.path;

export function updateOverlay(project: Project, id: string, change: Partial<Overlay>): Project {
  return { ...project, overlays: project.overlays.map((o) => (o.id === id ? { ...o, ...change } : o)) };
}
export const removeOverlay = (project: Project, id: string): Project => ({ ...project, overlays: project.overlays.filter((o) => o.id !== id) });

export const RATIOS = ['16:9', '4:3', '1:1', '3:4', '9:16'] as const;
export type Ratio = (typeof RATIOS)[number];

/** The largest centred crop of a given shape. Within `inside`, so repeated choices do not creep outwards. */
export function cropToRatio(ratio: number, width: number, height: number, centre: { x: number; y: number } = { x: 0.5, y: 0.5 }): Rect {
  const frame = width / height;
  const w = ratio >= frame ? 1 : ratio / frame;
  const h = ratio >= frame ? frame / ratio : 1;
  return { w, h, x: clamp(centre.x - w / 2, 0, 1 - w), y: clamp(centre.y - h / 2, 0, 1 - h) };
}
