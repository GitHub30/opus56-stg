import { signal } from '@preact/signals';
import { db } from '../storage/db.ts';
import type { FormatId } from './limits.ts';
import { EXTENSION, MIME } from './types.ts';

/** Where finished files go without asking, once the person has picked a folder. */
export const folder = signal<FileSystemDirectoryHandle | null>(null);
const FOLDER_KEY = 'folder';

export const canPickFolder = () => typeof window.showDirectoryPicker === 'function';
export const canPickFile = () => typeof window.showSaveFilePicker === 'function';

/** Closing a picker is not an error. */
const closed = (error: unknown) => (error as DOMException).name === 'AbortError';

export async function restoreFolder() {
  if (canPickFolder()) folder.value = (await db.get<FileSystemDirectoryHandle>(FOLDER_KEY).catch(() => undefined)) ?? null;
}

export async function chooseFolder(): Promise<boolean> {
  try {
    const handle = await window.showDirectoryPicker!({ id: 'export', mode: 'readwrite', startIn: 'pictures' });
    folder.value = handle;
    await db.put(FOLDER_KEY, handle).catch(() => undefined);
    return true;
  } catch (error) {
    if (closed(error)) return false;
    throw error;
  }
}

export async function forgetFolder() {
  folder.value = null;
  await db.remove(FOLDER_KEY).catch(() => undefined);
}

/** Asks for access again if the browser has let it lapse. Only works right after a click. */
export async function folderReady(): Promise<boolean> {
  const handle = folder.peek();
  if (!handle) return false;
  const wanted = { mode: 'readwrite' } as const;
  if ((await handle.queryPermission?.(wanted)) === 'granted') return true;
  return (await handle.requestPermission?.(wanted).catch(() => 'denied')) === 'granted';
}

const fileName = (name: string, format: FormatId) => `${name}.${EXTENSION[format]}`;

async function exists(dir: FileSystemDirectoryHandle, name: string) {
  try {
    await dir.getFileHandle(name);
    return true;
  } catch (error) {
    const problem = (error as DOMException).name;
    if (problem === 'NotFoundError') return false;
    // A folder of that name is in the way just as much. Anything else would be the same with every other name.
    if (problem === 'TypeMismatchError') return true;
    throw error;
  }
}

/** Writes into the chosen folder. Never replaces a file: "demo.gif" becomes "demo (2).gif". Returns the name used. */
export async function saveToFolder(blob: Blob, name: string, format: FormatId): Promise<string> {
  const dir = folder.peek()!;
  let free = fileName(name, format);
  for (let i = 2; await exists(dir, free); i++) free = fileName(`${name} (${i})`, format);
  const handle = await dir.getFileHandle(free, { create: true });
  const writable = await handle.createWritable();
  await writable.write(blob);
  await writable.close();
  return free;
}

/** Asks where to save, or downloads where the browser has no such dialog. Returns the name used, or null if closed. */
export async function saveAs(blob: Blob, name: string, format: FormatId): Promise<string | null> {
  const suggestedName = fileName(name, format);
  if (!canPickFile()) {
    download(blob, suggestedName);
    return suggestedName;
  }
  try {
    const handle = await window.showSaveFilePicker!({
      suggestedName, id: 'export', startIn: 'pictures', types: [{ accept: { [MIME[format]]: [`.${EXTENSION[format]}`] } }],
    });
    const writable = await handle.createWritable();
    await writable.write(blob);
    await writable.close();
    return handle.name;
  } catch (error) {
    if (closed(error)) return null;
    // Some managed computers show the dialog and then refuse to write. The file should not be lost over that.
    console.warn(error);
    download(blob, suggestedName);
    return suggestedName;
  }
}

export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  // The download starts from this address, so it has to live a little longer.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
