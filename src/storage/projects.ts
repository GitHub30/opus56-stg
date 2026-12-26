import { signal } from '@preact/signals';
import { hold } from '../app/hold.ts';
import type { Project } from '../editor/project.ts';
import { db } from './db.ts';
import { claim, type Claim, deleteFootage, idleFootage, isEmpty, readFootage, whatIsUsed } from './footage.ts';

/** A project as it is kept between visits. */
export interface SavedProject {
  id: string;
  name: string;
  savedAt: number;
  /** Name of what it was made of. */
  footage: string;
  /** Null while it is still being recorded, and for good if that ended with the page. */
  project: Project | null;
  image: Blob | null;
}

/** A project together with what it was made of. */
export interface OpenProject {
  saved: SavedProject;
  files: Blob[];
  footage: Claim;
}

const PREFIX = 'project:';
/** The oldest ones make room for new ones. The start page says how many. */
const MOST_PROJECTS = 5;

/** Goes up whenever this tab has saved or deleted a project. */
export const revision = signal(0);

const newestFirst = (all: SavedProject[]) => all.sort((a, b) => b.savedAt - a.savedAt);

/** What is in storage, newest first. Recordings that are still being made in some tab are in neither list. */
async function stored() {
  const all = newestFirst(await db.all<SavedProject>(PREFIX));
  // Asked afterwards, since a recording is in use before it gets its place in the list.
  const isUsed = all.every(({ project }) => project) ? null : await whatIsUsed();
  const [ready, empty]: SavedProject[][] = [[], []];
  for (const saved of all) {
    if (saved.project) ready.push(saved);
    else if (!isUsed!(saved.footage)) ((await isEmpty(saved.footage)) ? empty : ready).push(saved);
  }
  return { all, ready, empty };
}

/** What the browser had no room for. It lives as long as the page, and the page is not closed without asking. */
const homeless = new Map<string, OpenProject>();
export const isHomeless = (id: string) => homeless.has(id);

function changed() {
  hold('homeless', homeless.size > 0);
  revision.value++;
}

export function shelter(project: OpenProject) {
  // Set anew, so that the one that has been left alone for the longest time comes first.
  homeless.delete(project.saved.id);
  homeless.set(project.saved.id, project);
  if (homeless.size > MOST_PROJECTS) {
    const [id, { footage }] = homeless.entries().next().value!;
    homeless.delete(id);
    footage.release();
  }
  changed();
}

/** What can be opened, newest first. */
export async function listProjects(): Promise<SavedProject[]> {
  const ready = await stored().then((found) => found.ready, () => []);
  return newestFirst([...ready.filter(({ id }) => !homeless.has(id)), ...[...homeless.values()].map(({ saved }) => saved)]);
}

export async function loadProject(id: string): Promise<SavedProject | undefined> {
  return homeless.get(id)?.saved ?? (await db.get<SavedProject>(PREFIX + id));
}

export async function saveProject(project: SavedProject): Promise<void> {
  await db.put(PREFIX + project.id, project);
  homeless.delete(project.id);
  changed();
}

/** Leaves the footage alone, which goes with the next `tidy()` unless someone has a claim on it. */
export async function deleteProject(id: string): Promise<void> {
  const wasHere = homeless.delete(id);
  await db.remove(PREFIX + id).catch((error: unknown) => {
    if (!wasHere) throw error;
  });
  changed();
}

/** Takes what is needed to go on with a project. Without the footage it is gone, and another tab may be using it. */
export async function takeProject(id: string): Promise<OpenProject | 'gone' | 'elsewhere'> {
  const here = homeless.get(id);
  if (here) return here;
  const known = await loadProject(id).catch(() => undefined);
  if (!known) return 'gone';
  const footage = await claim(known.footage);
  if (!footage) return 'elsewhere';
  const files = await readFootage(footage.name).catch(() => null);
  // Read again, since whoever had it may have saved it before letting go.
  const saved = await loadProject(id).catch(() => undefined);
  if (files && saved) return { saved, files, footage };
  footage.release();
  return 'gone';
}

/** Deletes a project for now. What it returns brings it back, or makes room for good. Null if another tab is using it. */
export async function removeProject(id: string) {
  const here = homeless.get(id);
  const saved = here?.saved ?? (await loadProject(id));
  if (!saved) return undefined;
  const footage = here?.footage ?? (await claim(saved.footage));
  if (!footage) return null;
  await deleteProject(id);
  return {
    name: saved.name,
    async restore() {
      if (here) return shelter(here);
      await saveProject(saved).finally(footage.release);
    },
    async forget() {
      footage.release();
      await tidy();
    },
  };
}

/** Keeps the latest projects and the footage that belongs to them. */
export async function tidy(): Promise<void> {
  // In this order, since other tabs keep saving: footage is in use until the project that needs it is saved.
  const idle = await idleFootage();
  const { ready, empty } = await stored();
  // A recording that is being made does not count yet, since it may well be thrown away. What this page takes care of has
  // an older version in storage at most, and a place of its own.
  for (const { id } of [...empty, ...ready.filter(({ id }) => !homeless.has(id)).slice(MOST_PROJECTS)]) await deleteProject(id);
  const needed = new Set((await stored()).all.map(({ footage }) => footage));
  // One that is still being written stays until next time.
  await Promise.allSettled(idle.filter((name) => !needed.has(name)).map(deleteFootage));
}
