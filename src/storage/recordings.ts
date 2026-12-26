/**
 * Recordings go straight to the browser's private file system, so their length is limited by the disk and not by
 * memory. Browsers without it keep the recording in memory instead.
 */
const FOLDER = 'recordings';

async function folder(): Promise<FileSystemDirectoryHandle | null> {
  try {
    const root = await navigator.storage.getDirectory();
    return await root.getDirectoryHandle(FOLDER, { create: true });
  } catch {
    // Private windows and older browsers.
    return null;
  }
}

/** Recordings this tab has open. A lock tells other tabs to keep their hands off, and vanishes together with the tab. */
const holds = new Map<string, () => void>();
const LOCK = 'kurokorec-recording-';

async function hold(name: string): Promise<void> {
  if (holds.has(name) || !navigator.locks) return;
  await new Promise<void>((resolve) => {
    void navigator.locks.request(LOCK + name, () => new Promise<void>((release) => {
      holds.set(name, release);
      resolve();
    })).catch(() => resolve());
  });
}

function release(name: string) {
  holds.get(name)?.();
  holds.delete(name);
}

export interface RecordingFile {
  name: string;
  writable: FileSystemWritableFileStream;
  /** Call once the writable is closed. */
  read(): Promise<File>;
  /** Stops writing and leaves nothing behind. */
  discard(): Promise<void>;
}

export async function createRecordingFile(extension: string): Promise<RecordingFile | null> {
  const dir = await folder();
  if (!dir) return null;
  try {
    const name = `${crypto.randomUUID()}.${extension}`;
    const handle = await dir.getFileHandle(name, { create: true });
    if (typeof handle.createWritable !== 'function') {
      await dir.removeEntry(name);
      return null;
    }
    await hold(name);
    const writable = await handle.createWritable();
    const discard = async () => {
      await writable.abort().catch(() => undefined);
      release(name);
      await dir.removeEntry(name);
    };
    return { name, writable, read: () => handle.getFile(), discard };
  } catch {
    return null;
  }
}

export async function readRecording(name: string): Promise<File | null> {
  const dir = await folder();
  try {
    if (!dir) return null;
    await hold(name);
    return await (await dir.getFileHandle(name)).getFile();
  } catch {
    return null;
  }
}

/** Deletes every recording except the named one and those that are open in other tabs. */
export async function sweepRecordings(keep: string | null): Promise<void> {
  const dir = await folder();
  if (!dir) return;
  for (const name of [...holds.keys()]) if (name !== keep) release(name);
  const { held = [] } = (await navigator.locks?.query()) ?? {};
  const open = new Set(held.map((lock) => lock.name));
  const names: string[] = [];
  for await (const name of dir.keys()) if (name !== keep && !open.has(LOCK + name)) names.push(name);
  // One that is still being read or written stays until next time.
  await Promise.allSettled(names.map((name) => dir.removeEntry(name)));
}
