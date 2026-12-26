import { db } from './db.ts';

/**
 * The footage of projects outlives the page. Recordings go straight to the browser's private file system, so their
 * length is limited by the disk and not by memory. Files that were opened, and recordings of browsers without such a
 * file system, are copied to the database.
 */
const FOLDER = 'recordings';
const COPY = 'files:';
const LOCK = 'kurokorec-';

async function folder(create = false): Promise<FileSystemDirectoryHandle | null> {
  try {
    const root = await navigator.storage.getDirectory();
    return await root.getDirectoryHandle(FOLDER, { create });
  } catch {
    // Nothing has been recorded yet, or it is a private window or an older browser.
    return null;
  }
}

/** Footage that is in use. No tab deletes it until it is released, or the tab that uses it is gone. */
export interface Claim {
  name: string;
  release(): void;
}

/** Without a name it is for files that are yet to be copied. */
export const claim = (name = COPY + crypto.randomUUID()) => new Promise<Claim>((resolve) => {
  navigator.locks
    .request(LOCK + name, { mode: 'shared' }, () => new Promise<void>((release) => resolve({ name, release })))
    .catch(() => resolve({ name, release: () => undefined }));
});

export interface RecordingFile extends Claim {
  writable: FileSystemWritableFileStream;
  /** Call once the writable is closed. */
  read(): Promise<File>;
  /** Stops writing and leaves nothing behind. */
  discard(): Promise<void>;
}

export async function createRecordingFile(extension: string): Promise<RecordingFile | null> {
  const dir = await folder(true);
  if (!dir) return null;
  // Claimed before it exists, so that there is no moment in which another tab could take it for a leftover.
  const { name, release } = await claim(`${crypto.randomUUID()}.${extension}`);
  try {
    const handle = await dir.getFileHandle(name, { create: true });
    if (typeof handle.createWritable !== 'function') throw new Error('Files cannot be written here');
    const writable = await handle.createWritable();
    const discard = async () => {
      await writable.abort().catch(() => undefined);
      release();
      await dir.removeEntry(name);
    };
    return { name, release, writable, read: () => handle.getFile(), discard };
  } catch {
    release();
    await dir.removeEntry(name).catch(() => undefined);
    return null;
  }
}

const copied = new Set<string>();

/** Makes sure that footage is there on the next visit. Recordings already are. */
export async function keepFootage(name: string, files: Blob[]): Promise<void> {
  if (!name.startsWith(COPY) || copied.has(name)) return;
  await db.put(name, files);
  copied.add(name);
}

export async function readFootage(name: string): Promise<Blob[] | null> {
  if (name.startsWith(COPY)) {
    const files = await db.get<Blob[]>(name);
    if (files) copied.add(name);
    return files ?? null;
  }
  try {
    const dir = await folder();
    return dir && [await (await dir.getFileHandle(name)).getFile()];
  } catch {
    return null;
  }
}

/** Names of all footage that no tab is using. */
export async function idleFootage(): Promise<string[]> {
  const names = await db.keys(COPY);
  const dir = await folder();
  if (dir) for await (const name of dir.keys()) names.push(name);
  // Asked last, so that footage which is only just coming into being counts as in use.
  const { held = [] } = await navigator.locks.query();
  const used = new Set(held.map((lock) => lock.name));
  return names.filter((name) => !used.has(LOCK + name));
}

export async function deleteFootage(name: string): Promise<void> {
  if (name.startsWith(COPY)) await db.remove(name);
  else await (await folder())?.removeEntry(name);
}
