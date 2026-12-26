import type { Project } from '../editor/project.ts';
import type { FormatId } from './limits.ts';
import type { Priority } from './search.ts';

export interface ExportSettings {
  format: FormatId;
  /** Bytes, or null for the best quality at any size. */
  limit: number | null;
  priority: Priority;
  /** Largest width of the result, in pixels. */
  width: number;
  fps: number;
  sound: boolean;
  /** Extra rules some services have for GIFs. */
  gif: { frames: number; pixels: number } | null;
}

export interface Attempt {
  number: number;
  bytes: number;
  fits: boolean;
  width: number;
  height: number;
  fps: number;
  /** 0..1 */
  quality: number;
}

export type ExportProblem =
  /** Not even the smallest version fits. */
  | 'too-big'
  /** This browser cannot make this format. */
  | 'encoder'
  | 'broken';

/** Whether frames are drawn and compared by the processor or by the graphics card. */
export type Drawing = 'auto' | 'cpu' | 'gpu';

export interface ExportRequest {
  type: 'start';
  files: Blob[];
  project: Project;
  settings: ExportSettings;
  /** Bytes that frames may take up between attempts. */
  memory: number;
  /** How many workers compress frames, and how many draw them. */
  workers: number;
  drawers: number;
  drawing: Drawing;
}

export type ExportReply =
  /** How far the current attempt is, 0..1. */
  | { type: 'progress'; number: number; done: number }
  | { type: 'attempt'; attempt: Attempt }
  | { type: 'done'; blob: Blob; result: Attempt; frames: number; duration: number; note: 'opus-in-mp4' | null }
  | { type: 'failed'; problem: ExportProblem; detail: string };

export class ExportError extends Error {
  constructor(readonly problem: ExportProblem, detail = '', options?: ErrorOptions) {
    super(detail || problem, options);
  }
}

export const MIME: Record<FormatId, string> = {
  gif: 'image/gif', mp4: 'video/mp4', webm: 'video/webm', webp: 'image/webp', apng: 'image/png',
};
/** APNG files are PNG files, and services only recognise them by that ending. */
export const EXTENSION: Record<FormatId, string> = { gif: 'gif', mp4: 'mp4', webm: 'webm', webp: 'webp', apng: 'png' };
