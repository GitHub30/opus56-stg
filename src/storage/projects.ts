import { signal } from '@preact/signals';
import type { Project } from '../editor/project.ts';
import { db } from './db.ts';
import { deleteFootage, idleFootage } from './footage.ts';

/** A project as it is kept between visits. */
export interface SavedProject {
  id: string;
  name: string;
  savedAt: number;
  /** Name of what it was made of. */
  footage: string;
  project: Project;
  image: Blob | null;
}

const PREFIX = 'project:';
/** The oldest ones make room for new ones. The start page says how many. */
const MOST_PROJECTS = 5;

/** Goes up whenever this tab has saved or deleted a project. */
export const revision = signal(0);

/** Newest first. */
export const listProjects = async () => (await db.all<SavedProject>(PREFIX)).sort((a, b) => b.savedAt - a.savedAt);
export const loadProject = (id: string) => db.get<SavedProject>(PREFIX + id);

export async function saveProject(project: SavedProject): Promise<void> {
  await db.put(PREFIX + project.id, project);
  revision.value++;
}

/** Leaves the footage alone, which goes with the next `tidy()` unless someone has a claim on it. */
export async function deleteProject(id: string): Promise<void> {
  await db.remove(PREFIX + id);
  revision.value++;
}

/** Keeps the latest projects and the footage that belongs to them. */
export async function tidy(): Promise<void> {
  // In this order, since other tabs keep saving: footage is in use until the project that needs it is saved.
  const idle = await idleFootage();
  const all = await listProjects();
  for (const { id } of all.splice(MOST_PROJECTS)) await deleteProject(id);
  const needed = new Set(all.map(({ footage }) => footage));
  // One that is still being written stays until next time.
  await Promise.allSettled(idle.filter((name) => !needed.has(name)).map(deleteFootage));
}
