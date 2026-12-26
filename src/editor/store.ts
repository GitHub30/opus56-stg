import { computed, effect, signal } from '@preact/signals';
import { hold } from '../app/hold.ts';
import type { MediaFile } from '../media/source.ts';
import type { Interval } from '../recorder/autocut.ts';
import { db } from '../storage/db.ts';
import { sweepRecordings } from '../storage/recordings.ts';
import { newProject, type HideKind, type MarkKind, type Project, type Ratio } from './project.ts';
import { kept, outputDuration, segmentAt } from './timeline.ts';

export type Tool = 'cut' | 'crop' | 'hide' | 'mark' | 'speed' | 'ai';

/** What is being edited. Files are kept so workers can open them for themselves. */
export interface Document {
  name: string;
  files: Blob[];
  /** Name in private storage when it is a recording, so it need not be stored twice. */
  stored: string | null;
  media: MediaFile;
}

export const current = signal<Document | null>(null);
export const project = signal<Project>(newProject(1));
export const tool = signal<Tool>('cut');
/** Selected overlay. */
export const chosen = signal<string | null>(null);
/** Selected stretch of time, in source seconds. */
export const range = signal<Interval | null>(null);
export const hideKind = signal<HideKind>('mosaic');
export const markKind = signal<MarkKind>('text');
export const cropRatio = signal<Ratio | 'free' | 'source'>('free');

const past = signal<readonly Project[]>([]);
const future = signal<readonly Project[]>([]);
export const canUndo = computed(() => past.value.length > 0);
export const canRedo = computed(() => future.value.length > 0);
const DEPTH = 200;

let openGroup: string | null = null;

/** Applies an edit. Edits that share a `group`, such as the steps of one drag, are undone together. */
export function edit(change: (project: Project) => Project, group: string | null = null) {
  const before = project.peek();
  const after = change(before);
  if (after === before) return;
  if (group === null || group !== openGroup) {
    past.value = [...past.peek().slice(-DEPTH + 1), before];
    future.value = [];
  }
  openGroup = group;
  project.value = after;
}
/** Ends a group, so the next edit is a step of its own even if it carries the same name. */
export const endGroup = () => void (openGroup = null);

export function undo() {
  const back = past.peek().at(-1);
  if (!back) return;
  openGroup = null;
  future.value = [...future.peek(), project.peek()];
  past.value = past.peek().slice(0, -1);
  project.value = back;
}
export function redo() {
  const next = future.peek().at(-1);
  if (!next) return;
  openGroup = null;
  past.value = [...past.peek(), project.peek()];
  future.value = future.peek().slice(0, -1);
  project.value = next;
}

export const chosenOverlay = computed(() => project.value.overlays.find((o) => o.id === chosen.value) ?? null);
export const length = computed(() => outputDuration(project.value.segments));
export const keptCount = computed(() => kept(project.value.segments).length);

/** The stretch an edit applies to: the selected range, or else the segment under the playhead. */
export function target(time: number): Interval {
  if (range.peek()) return range.peek()!;
  const { segments } = project.peek();
  return segments[segmentAt(segments, time)];
}

interface Saved {
  name: string;
  savedAt: number;
  files: Blob[] | null;
  stored: string | null;
  project: Project;
  image: Blob | null;
}
const KEY = 'project';

/** Opens a document in place of the current one. */
export function openDocument(document: Document, start: Project) {
  current.peek()?.media.dispose();
  openGroup = null;
  past.value = [];
  future.value = [];
  range.value = null;
  chosen.value = null;
  tool.value = 'cut';
  cropRatio.value = 'free';
  project.value = start;
  current.value = document;
}

/** A name that can also be used for files. Returns what it became. */
export function rename(name: string): string {
  const document = current.peek()!;
  // Characters that Windows does not allow in file names, and control characters.
  const clean = name.replace(/[\u0000-\u001f<>:"/\\|?*]/g, ' ').replace(/\s+/g, ' ').trim().replace(/\.+$/, '').slice(0, 120) || document.name;
  current.value = { ...document, name: clean };
  return clean;
}

export function closeDocument() {
  current.peek()?.media.dispose();
  current.value = null;
}

/** Makes the small picture that stands for the project on the start page. */
let takePoster: (() => Promise<Blob | null>) | null = null;
export const setPoster = (take: typeof takePoster) => void (takePoster = take);

async function save() {
  const document = current.peek();
  if (!document) return;
  const { name, files, stored } = document;
  const state = project.peek();
  const image = (await takePoster?.().catch(() => null)) ?? null;
  // Something else was opened in the meantime. It is saved in its own time.
  if (current.peek()?.media !== document.media) return;
  const record: Saved = { name, savedAt: Date.now(), files: stored ? null : files, stored, project: state, image };
  await db.put(KEY, record);
  await sweepRecordings(stored);
}

let timer = 0;
let changes = 0;
/** Saves the project whenever it changes, a moment after the last change. */
effect(() => {
  void project.value;
  const change = ++changes;
  hold('unsaved', current.value !== null);
  if (!current.value) return;
  clearTimeout(timer);
  timer = window.setTimeout(async () => {
    try {
      await save();
      if (change === changes) hold('unsaved', false);
    } catch (error) {
      // Storage may be off or full. The project then only lives as long as the page.
      console.warn('Could not save the project', error);
    }
  }, 900);
});

export const loadSaved = () => db.get<Saved>(KEY);
export async function forgetSaved() {
  clearTimeout(timer);
  await db.remove(KEY);
  await sweepRecordings(null);
}
