import { cropPixels, overlaysOn, type Overlay, type Project } from '../editor/project.ts';
import { renderFrame } from '../editor/render.ts';
import { outputFrames } from '../editor/timeline.ts';
import type { MediaFile } from '../media/source.ts';
import type { Stretch } from './stretches.ts';

export interface Size {
  width: number;
  height: number;
}

/** Size of the result for a given largest width. Never larger than the source. */
export function resultSize(project: Project, media: Size, maxWidth: number, scale: number, even: boolean): Size {
  const crop = cropPixels(project, media.width, media.height);
  const factor = Math.min(1, maxWidth / crop.width) * scale;
  if (!even) return { width: Math.max(1, Math.round(crop.width * factor)), height: Math.max(1, Math.round(crop.height * factor)) };
  return { width: Math.max(2, Math.round((crop.width * factor) / 2) * 2), height: Math.max(2, Math.round((crop.height * factor) / 2) * 2) };
}

/**
 * Draws frames of the result in order, all of them or a stretch. `visit` is told whether the picture is the same as the
 * one before, in which case nothing was drawn. Returning false stops.
 */
export async function drawFrames(
  media: MediaFile, project: Project, fps: number, context: OffscreenCanvasRenderingContext2D,
  visit: (frame: { index: number; count: number; at: number; duration: number; same: boolean }) => Promise<boolean> | boolean,
  stretch?: Stretch,
): Promise<void> {
  const all = outputFrames(project.segments, fps, media.frameRate);
  const { from, to } = stretch ?? { from: 0, to: all.length };
  let index = from;
  let shown = Number.NaN;
  let lying: Overlay[] = [];
  for await (const picture of media.framesAt(all.slice(from, to).map((f) => f.source))) {
    const { time, at, duration } = all[index];
    const begun = picture?.time ?? shown;
    // On one and the same picture, nothing moves.
    const overlays = overlaysOn(project, begun, time, media.frameRate);
    const same = begun === shown && overlays.length === lying.length && overlays.every((o, i) => o === lying[i]);
    if (picture) {
      if (!same) renderFrame(context, picture, project, media, { time });
      picture.close();
    }
    shown = begun;
    lying = overlays;
    if (!(await visit({ index, count: all.length, at, duration, same }))) return;
    index++;
  }
}
