import type { StreamTargetChunk } from 'mediabunny';
import { db } from './db.ts';
import type { WriteOrder, WriteReply } from './write.worker.ts';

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

/** Footage that is in use. Nobody else can use or delete it until it is released, or the tab that uses it is gone. */
export interface Claim {
  name: string;
  release(): void;
}

let channel: BroadcastChannel | null = null;
/** Between the tabs. Some browsers refuse it together with storage. */
function wire() {
  try {
    return (channel ??= new BroadcastChannel('kurokorec-wanted'));
  } catch {
    return null;
  }
}
/** Calls back when another tab wants some footage. Whoever has it open without showing it should let go of it. */
export const onWanted = (answer: (name: string) => void) => wire()?.addEventListener('message', ({ data }) => answer(data));

/** Waits a moment if someone else has it, since a page that is reloaded takes a while to let go. Null if they keep it. */
export const claim = (name: string, patience = 1500) => new Promise<Claim | null>((resolve) => {
  wire()?.postMessage(name);
  navigator.locks
    .request(LOCK + name, { signal: AbortSignal.timeout(patience) }, () => new Promise<void>((release) => resolve({ name, release })))
    // Without any storage there are no locks either, and nobody else who could use it.
    .catch((error: DOMException) => resolve(error.name === 'TimeoutError' ? null : { name, release: () => undefined }));
});

/** For files that are yet to be copied. */
export const claimNew = async () => (await claim(COPY + crypto.randomUUID()))!;

export interface RecordingFile extends Claim {
  /** Whether it is still there on the next visit, even if this one ends suddenly. */
  readonly lasting: boolean;
  /** Takes what is recorded. It never fails, so that a recorder can come to its end in any case. */
  readonly writable: WritableStream<StreamTargetChunk>;
  /** Rejects when something could not be written. Nothing is added after that, since it would come after a gap. */
  readonly failed: Promise<never>;
  /** Everything that was written, or null if there is no picture in it. Nothing can be added after that. */
  read(): Promise<Blob | null>;
  /** Leaves nothing behind. */
  discard(): Promise<void>;
}

const RECORDING_TYPE = 'video/mp4';
/** The first few bytes only tell the format. They are written at once, and the first pictures about a second later. */
const isBlank = ({ size }: Blob) => size < 100;

/** A place for recordings, which are written strictly from the beginning to the end. */
interface Place extends Claim {
  lasting: boolean;
  add(chunk: StreamTargetChunk): Promise<void>;
  read(): Promise<Blob>;
  clear(): Promise<void>;
}

async function onDisk(): Promise<Place | null> {
  const dir = await folder(true);
  if (!dir) return null;
  // Claimed before it exists, so that there is no moment in which another tab could take it for a leftover.
  const { name, release } = (await claim(`${crypto.randomUUID()}.mp4`))!;
  const worker = new Worker(new URL('./write.worker.ts', import.meta.url), { type: 'module' });
  const waiting: ((problem: string | null) => void)[] = [];
  worker.onmessage = ({ data }: MessageEvent<WriteReply>) => waiting.shift()?.(data.problem);
  // It answers whatever goes wrong with an order. This is a worker that could not be loaded, so it never will.
  let absent = false;
  worker.onerror = () => {
    absent = true;
    waiting.splice(0).forEach((answer) => answer('UnknownError'));
  };
  const order = (what: WriteOrder) => new Promise<void>((resolve, reject) => {
    waiting.push((problem) => (problem ? reject(new DOMException('The recording could not be written', problem)) : resolve()));
    // Copies the data, since the library still looks at what it has handed over.
    if (absent) waiting.pop()!('UnknownError');
    else worker.postMessage(what);
  });
  let closing: Promise<void> | null = null;
  const close = () => (closing ??= order({ type: 'close' }).catch(() => undefined).then(() => worker.terminate()));
  const clear = async () => {
    await close();
    release();
    await dir.removeEntry(name).catch(() => undefined);
  };
  try {
    await order({ type: 'open', folder: FOLDER, name });
  } catch {
    await clear();
    return null;
  }
  return {
    name, release, clear, lasting: true,
    add: ({ data, position }) => order({ type: 'write', data: data as Uint8Array<ArrayBuffer>, position }),
    async read() {
      await close();
      const file = await (await dir.getFileHandle(name)).getFile();
      // Older versions of Chromium take a missing end for the beginning.
      return file.slice(0, file.size, RECORDING_TYPE);
    },
  };
}

/** Browsers move large blobs out of the memory on their own. */
async function inMemory(): Promise<Place> {
  const parts: Blob[] = [];
  const { name, release } = await claimNew();
  return {
    name, release, lasting: false,
    add: async ({ data }) => void parts.push(new Blob([data as Uint8Array<ArrayBuffer>])),
    read: async () => new Blob(parts, { type: RECORDING_TYPE }),
    async clear() {
      release();
      parts.length = 0;
    },
  };
}

export async function createRecordingFile(): Promise<RecordingFile> {
  const place = (await onDisk()) ?? (await inMemory());
  let fail!: (error: unknown) => void;
  const failed = new Promise<never>((_, reject) => (fail = reject));
  failed.catch(() => undefined);
  let broken = false;
  const writable = new WritableStream<StreamTargetChunk>({
    write: async (chunk) => {
      if (broken) return;
      await place.add(chunk).catch((error: unknown) => {
        broken = true;
        fail(error);
      });
    },
  });
  const read = async () => {
    const file = await place.read();
    return isBlank(file) ? null : file;
  };
  const { name, release, lasting, clear } = place;
  return { name, release, lasting, writable, failed, read, discard: clear };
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

/** Whether there is nothing to see in it, because the page was gone right after the start of a recording. */
export const isEmpty = async (name: string) => ((await readFootage(name)) ?? []).every(isBlank);

/** Tells whether some tab is using a certain piece of footage at this moment. */
export async function whatIsUsed(): Promise<(name: string) => boolean> {
  const { held = [] } = await navigator.locks.query();
  const used = new Set(held.map((lock) => lock.name));
  return (name) => used.has(LOCK + name);
}

/** Names of all footage that no tab is using. */
export async function idleFootage(): Promise<string[]> {
  const names = await db.keys(COPY);
  const dir = await folder();
  if (dir) for await (const name of dir.keys()) names.push(name);
  // Asked last, so that footage which is only just coming into being counts as in use.
  const isUsed = await whatIsUsed();
  return names.filter((name) => !isUsed(name));
}

export async function deleteFootage(name: string): Promise<void> {
  if (name.startsWith(COPY)) await db.remove(name);
  else await (await folder())?.removeEntry(name);
}
