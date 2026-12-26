import { app } from '../i18n/app.ts';
import { toast } from '../ui/toast.tsx';
import {
  chosen, edit, endGroup, hideKind, markKind, project, range, target, type Tool,
} from './store.ts';
import { HIDE_KINDS, isHiding, MARK_KINDS, newId, removeOverlay, type Overlay, type Project, type Rect } from './project.ts';
import { cutRanges, outputDuration, restoreRange, setSpeed, splitAt, trimTo, type CutReason, type Segments } from './timeline.ts';
import type { Interval } from '../recorder/autocut.ts';

/** Shortest result that can still be exported. */
const SHORTEST = 0.05;

/** Changes the timeline, unless nothing would be left of it. */
export function editSegments(change: (segments: Segments) => Segments): boolean {
  const next = change(project.peek().segments);
  if (outputDuration(next) < SHORTEST) {
    toast(app.value.editor.nothingLeft);
    return false;
  }
  edit((p) => (next === p.segments ? p : { ...p, segments: next }));
  return true;
}

export function cutTarget(time: number) {
  if (editSegments((s) => cutRanges(s, [target(time)], 'manual'))) range.value = null;
}
export function keepOnly({ start, end }: Interval) {
  if (editSegments((s) => trimTo(s, { start, end }))) range.value = null;
}
export const trimStart = (time: number) => editSegments((s) => cutRanges(s, [{ start: 0, end: time }], 'manual'));
export const trimEnd = (time: number, duration: number) => editSegments((s) => cutRanges(s, [{ start: time, end: duration }], 'manual'));
export const split = (time: number) => editSegments((s) => splitAt(s, time, true));
export const restore = (interval: Interval) => editSegments((s) => restoreRange(s, interval));
export const cutAll = (ranges: readonly Interval[], why: CutReason) => editSegments((s) => cutRanges(s, ranges, why));
export const speedUp = (ranges: readonly Interval[], speed: number) => editSegments((s) => ranges.reduce((all, r) => setSpeed(all, r, speed), s));

/** Sets where the selection begins or ends, and keeps it the right way round. */
export function markRange(side: 'start' | 'end', time: number, duration: number) {
  const now = range.peek() ?? { start: 0, end: duration };
  const next = { ...now, [side]: time };
  if (next.end - next.start < 0.01) range.value = side === 'start' ? { start: time, end: duration } : { start: 0, end: time };
  else range.value = next;
}

/** Marks stay for this long unless told otherwise. */
const MARK_SECONDS = 3;
const MARK_COLOR = '#f0642d';
const HIDE_COLOR = '#141414';

/** Something new over the picture. What hides covers the whole clip, so that nothing slips through by accident. */
export function addOverlay(tool: Extract<Tool, 'hide' | 'mark'>, rect: Rect, time: number, duration: number): string {
  const id = newId();
  const kind = tool === 'hide' ? hideKind.peek() : markKind.peek();
  const span = range.peek() ?? (tool === 'hide' ? { start: 0, end: duration } : { start: time, end: Math.min(duration, time + MARK_SECONDS) });
  const overlay: Overlay = {
    id, kind, ...rect, ...span, by: 'user', size: 5, color: tool === 'hide' ? HIDE_COLOR : MARK_COLOR,
    ...(kind === 'text' && { text: app.value.editor.mark.sample }),
  };
  edit((p) => ({ ...p, overlays: [...p.overlays, overlay] }));
  chosen.value = id;
  return id;
}

export function removeChosen(): boolean {
  const id = chosen.peek();
  if (!id) return false;
  edit((p) => removeOverlay(p, id));
  chosen.value = null;
  return true;
}

export const change = (id: string, part: Partial<Overlay>, group?: string) =>
  edit((p: Project) => ({ ...p, overlays: p.overlays.map((o) => (o.id === id ? { ...o, ...part } : o)) }), group && `${group}:${id}`);

/** Which overlays a tool works on. */
export const belongsTo = (tool: Tool, { kind }: Overlay) =>
  (tool === 'hide' && isHiding(kind)) || (tool === 'mark' && !isHiding(kind));
export const kindsOf = (tool: Tool): readonly string[] => (tool === 'hide' ? HIDE_KINDS : tool === 'mark' ? MARK_KINDS : []);
export { endGroup };
