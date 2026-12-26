import { computed, effect, signal } from '@preact/signals';
import { hold } from '../app/hold.ts';
import { fileSafe } from '../export/names.ts';
import { app } from '../i18n/app.ts';
import type { MediaFile } from '../media/source.ts';
import type { Interval } from '../recorder/autocut.ts';
import { type Claim, keepFootage } from '../storage/footage.ts';
import { isHomeless, loadProject, type SavedProject, saveProject, shelter, tidy } from '../storage/projects.ts';
import { toast } from '../ui/toast.tsx';
import { newProject, type HideKind, type MarkKind, type Project, type Ratio } from './project.ts';
import { kept, outputDuration, segmentAt } from './timeline.ts';

export type Tool = 'cut' | 'crop' | 'hide' | 'mark' | 'speed' | 'ai';

/** What is being edited. Files are kept so workers can open them for themselves. */
export interface Document {
  id: string;
  name: string;
  files: Blob[];
  footage: Claim;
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

/** Opens a document in place of the current one. `isSaved`: it comes from storage just like that. */
export function openDocument(document: Document, start: Project, isSaved = false) {
  closeDocument();
  openGroup = null;
  past.value = [];
  future.value = [];
  range.value = null;
  chosen.value = null;
  tool.value = 'cut';
  cropRatio.value = 'free';
  project.value = start;
  current.value = document;
  if (isSaved) settle();
  if (isHomeless(document.id)) warn(document.id);
}

/** A name that can also be used for files. Returns what it became. */
export function rename(name: string): string {
  const document = current.peek()!;
  const clean = fileSafe(name) || document.name;
  current.value = { ...document, name: clean };
  return clean;
}

/** Closes what is open. Its latest changes are saved, unless it is about to be deleted. */
export function closeDocument(keep = true) {
  const document = current.peek();
  if (!document) return;
  if (!keep) settle();
  void flush().then(() => isHomeless(document.id) || document.footage.release());
  document.media.dispose();
  takePoster = null;
  current.value = null;
}

/** Makes the small picture that stands for the project on the start page. */
let takePoster: (() => Promise<Blob | null>) | null = null;
export const setPoster = (take: typeof takePoster) => void (takePoster = take);

/** Counts the changes, and how many of them are saved or about to be. */
let changes = 0;
let saved = 0;
let timer = 0;
/** What is going on in storage, one after the other, so that an older state never replaces a newer one. */
let work: Promise<unknown> = Promise.resolve();

/** Nothing of what has happened so far needs saving. */
function settle() {
  saved = changes;
  clearTimeout(timer);
  hold('unsaved', false);
}

/** Saves at once what has not been saved yet. */
export async function flush(): Promise<void> {
  const document = current.peek();
  if (document && saved !== changes) {
    clearTimeout(timer);
    saved = changes;
    // Drawn now, since the player may be gone in a moment.
    const image = takePoster?.().catch(() => null) ?? null;
    work = work.then(save.bind(null, document, project.peek(), image, saved));
  }
  await work;
}

async function save({ id, name, files, footage }: Document, project: Project, poster: Promise<Blob | null> | null, upTo: number) {
  const saved: SavedProject = { id, name, savedAt: Date.now(), footage: footage.name, project, image: await poster };
  try {
    saved.image ??= (await loadProject(id))?.image ?? null;
    await keepFootage(footage.name, files);
    await saveProject(saved);
    told.delete(id);
  } catch (error) {
    // Storage may be off or full. The project then only lives as long as the page.
    console.warn('Could not save the project', error);
    shelter({ saved, files, footage });
    warn(id);
  }
  if (upTo === changes) hold('unsaved', false);
  // Nothing is lost if the page is closed before this is done.
  if (!isHomeless(id)) await tidy().catch((error: unknown) => console.warn(error));
}

/** Projects whose owner knows that they cannot be saved. */
const told = new Set<string>();

/** Says so once, and only while the project is open, since it would not be clear otherwise which one is meant. */
function warn(id: string) {
  if (current.peek()?.id !== id || told.has(id)) return;
  told.add(id);
  toast(app.peek().editor.notSaved, { tone: 'error', seconds: 15 });
}

/** Saves the project whenever it changes, a moment after the last change. */
effect(() => {
  void project.value;
  if (!current.value) return;
  changes++;
  hold('unsaved', true);
  clearTimeout(timer);
  timer = window.setTimeout(() => void flush(), 900);
});
// Phones close pages in the background without saying so.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') void flush();
});
