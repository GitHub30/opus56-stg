import { LIMITS } from '../../shared/ai-tasks.ts';
import { cropPixels, type Project } from '../editor/project.ts';
import { renderFrame } from '../editor/render.ts';
import { toOutput } from '../editor/timeline.ts';
import type { MediaFile } from '../media/source.ts';
import { toLook, type Look } from './covers.ts';
import type { Moment } from './moments.ts';

/** A still picture of the edited clip: cropped, and with everything on it that covers something. */
export interface Shot extends Moment {
  /** Seconds of the edited clip. */
  time: number;
  /** A JPEG in base64, exactly what would be sent. */
  image: string;
  look: Look;
}

const toBase64 = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve((reader.result as string).replace(/^[^,]*,/, ''));
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

/** Draws these moments, `side` pixels long at most. `together` is how many of them share the room in one request. */
export async function takeShots(media: MediaFile, project: Project, moments: readonly Moment[], side: number, together: number, signal: AbortSignal): Promise<Shot[]> {
  const crop = cropPixels(project, media.width, media.height);
  const scale = Math.min(1, side / Math.max(crop.width, crop.height));
  const [width, height] = [Math.max(1, Math.round(crop.width * scale)), Math.max(1, Math.round(crop.height * scale))];
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d', { alpha: false, willReadFrequently: true })!;
  const most = Math.min(LIMITS.still, LIMITS.all / Math.min(together, moments.length));
  const shots: Shot[] = [];
  for (const moment of moments) {
    const frame = await media.frameAt(moment.at);
    signal.throwIfAborted();
    if (!frame) continue;
    renderFrame(context, frame, project, media, { time: moment.at });
    frame.close();
    let image = '';
    for (const quality of [0.8, 0.6, 0.4, 0.2]) {
      image = await toBase64(await canvas.convertToBlob({ type: 'image/jpeg', quality }));
      if (image.length <= most) break;
    }
    signal.throwIfAborted();
    shots.push({ ...moment, time: toOutput(project.segments, moment.at), image, look: toLook(context.getImageData(0, 0, width, height).data, width, height) });
  }
  return shots;
}
