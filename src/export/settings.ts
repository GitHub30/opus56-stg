import { signal } from '@preact/signals';
import { prefs } from '../app/state.ts';
import { cropPixels, type Project } from '../editor/project.ts';
import type { MediaFile } from '../media/source.ts';
import { type FormatId, isVideo, limitFor, MB, service, SERVICES, type ServiceId } from './limits.ts';
import type { Priority } from './search.ts';
import type { ExportSettings } from './types.ts';

export type Target = ServiceId | 'custom' | 'none';
export const FORMATS: readonly FormatId[] = ['gif', 'mp4', 'webm', 'webp', 'apng'];

/** What was chosen in the export dialog, whether it goes together or not. Null stands for a sensible automatic value. */
export interface Choices {
  target: Target;
  format: FormatId;
  /** Megabytes, when the target is `custom`. */
  custom: number;
  priority: Priority;
  width: number | null;
  fps: number | null;
  sound: boolean;
}

export const DEFAULTS: Choices = { target: 'github', format: 'gif', custom: 8, priority: 'balanced', width: null, fps: null, sound: true };
const KEY = 'export';

function stored(): Choices {
  try {
    const saved = JSON.parse(prefs.read(KEY) ?? '{}') as Partial<Choices>;
    const choices = { ...DEFAULTS, ...saved };
    const known = choices.target === 'custom' || choices.target === 'none' || SERVICES.some((s) => s.id === choices.target);
    return known && FORMATS.includes(choices.format) && choices.custom > 0 ? choices : DEFAULTS;
  } catch {
    return DEFAULTS;
  }
}
export const choices = signal<Choices>(stored());

export function choose(change: Partial<Choices>) {
  choices.value = { ...choices.peek(), ...change };
  prefs.write(KEY, JSON.stringify(choices.value));
}

/** Formats that work at a target, best first, as far as this browser can make them. */
export const formatsFor = (target: Target, makeable: ReadonlySet<FormatId>): FormatId[] =>
  (target === 'custom' || target === 'none' ? FORMATS : service(target).formats).filter((f) => makeable.has(f));

/** The one that is chosen, if it works at a target, or else the best that does. None if this browser can make no such format. */
export function formatAt(target: Target, chosen: FormatId, makeable: ReadonlySet<FormatId>): FormatId | undefined {
  const works = formatsFor(target, makeable);
  return works.includes(chosen) ? chosen : works[0];
}

/**
 * The choices, with what works in place of what does not. The choices themselves stay as they are, so that a format is still
 * chosen after a look at a target, or at another browser, that has no use for it.
 */
export function workable(chosen: Choices, makeable: ReadonlySet<FormatId>): Choices {
  // Every browser can make a GIF, but a target for videos only is of no use where none can be made.
  const target = formatsFor(chosen.target, makeable).length ? chosen.target : DEFAULTS.target;
  return { ...chosen, target, format: formatAt(target, chosen.format, makeable) ?? DEFAULTS.format };
}

export function byteLimit({ target, format, custom }: Choices): number | null {
  if (target === 'none') return null;
  return target === 'custom' ? custom * MB : limitFor(service(target), format);
}

const MOST_WIDTH: Record<FormatId, number> = { gif: 1920, webp: 1920, apng: 1920, mp4: 3840, webm: 3840 };
const MOST_FPS: Record<FormatId, number> = { gif: 30, webp: 30, apng: 30, mp4: 60, webm: 60 };

/** Largest size and rate that are tried when nothing is prescribed. */
export function automatic(format: FormatId, project: Project, media: MediaFile): { width: number; fps: number } {
  const box = cropPixels(project, media.width, media.height);
  // The limits are meant for wide pictures. For tall ones they apply to the height.
  const most = MOST_WIDTH[format] * Math.min(1, box.width / box.height);
  return { width: Math.round(Math.min(box.width, most)), fps: Math.min(MOST_FPS[format], Math.round(media.frameRate)) };
}

export function settingsFor(now: Choices, project: Project, media: MediaFile): ExportSettings {
  const auto = automatic(now.format, project, media);
  const box = cropPixels(project, media.width, media.height);
  return {
    format: now.format,
    limit: byteLimit(now),
    priority: now.priority,
    width: Math.min(box.width, now.width ?? auto.width),
    fps: now.fps ?? auto.fps,
    sound: now.sound && isVideo(now.format),
    gif: now.format === 'gif' && now.target !== 'custom' && now.target !== 'none' ? (service(now.target).gif ?? null) : null,
  };
}
