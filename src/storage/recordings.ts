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

export interface RecordingFile {
  name: string;
  writable: FileSystemWritableFileStream;
  /** Call once the writable is closed. */
  read(): Promise<File>;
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
    return { name, writable: await handle.createWritable(), read: () => handle.getFile() };
  } catch {
    return null;
  }
}

export async function readRecording(name: string): Promise<File | null> {
  const dir = await folder();
  try {
    return dir ? await (await dir.getFileHandle(name)).getFile() : null;
  } catch {
    return null;
  }
}

/** Deletes every recording except the named one. */
export async function sweepRecordings(keep: string | null): Promise<void> {
  const dir = await folder();
  if (!dir) return;
  const names: string[] = [];
  for await (const name of dir.keys()) if (name !== keep) names.push(name);
  // One that is still being read or written stays until next time.
  await Promise.allSettled(names.map((name) => dir.removeEntry(name)));
}
