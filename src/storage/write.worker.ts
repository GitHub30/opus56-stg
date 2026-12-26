/**
 * Writes a recording to the disk while it is made. Only workers can write into a file directly. All other ways collect
 * the data somewhere else until the file is closed, which never happens if the page is closed first.
 */
export type WriteOrder =
  | { type: 'open'; folder: string; name: string }
  | { type: 'write'; data: Uint8Array<ArrayBuffer>; position: number }
  | { type: 'close' };
/** One for each order, in the same sequence. Tells the name of the error if there was one. */
export interface WriteReply { problem: string | null }

let file: FileSystemSyncAccessHandle;

async function follow(order: WriteOrder) {
  if (order.type === 'open') {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle(order.folder, { create: true });
    file = await (await folder.getFileHandle(order.name, { create: true })).createSyncAccessHandle();
  } else if (order.type === 'close') file.close();
  else {
    const { data, position } = order;
    try {
      // On a full disk, some versions of Chromium (153, for one) return an error number that looks like a huge amount.
      const written = file.write(data, { at: position });
      if (written !== data.byteLength) throw new DOMException(`${data.byteLength} bytes were to be written, but ${written} were`, 'QuotaExceededError');
    } catch (error) {
      // Half a piece is worth nothing, and it could confuse those who read the file.
      file.truncate(position);
      throw error;
    }
  }
}

self.onmessage = async ({ data }: MessageEvent<WriteOrder>) => {
  let problem: string | null = null;
  try {
    await follow(data);
  } catch (error) {
    console.warn(error);
    problem = (error as DOMException).name;
  }
  self.postMessage({ problem } satisfies WriteReply);
};
