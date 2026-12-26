export type HelperKind = 'draw' | 'frame';

/** What the export worker asks the page for. */
export type HelperOrder = { type: 'helper'; id: number; kind: HelperKind; port: MessagePort } | { type: 'dismiss'; id: number };

/** The script of a helper could not be loaded, or it broke down. */
export type HelperNews = { type: 'helper-failed'; id: number; message: string };

/**
 * A worker that works for the export worker. The page starts it, and the two talk through a port. Starting it from here
 * would be simpler, but in Firefox `new Worker()` now and then never returns when it is called in a worker: one export
 * in ten did not get anywhere (seen in 162).
 */
export class Helper<Told, Reply> {
  private static readonly all = new Map<number, Pick<Helper<never, never>, 'failure' | 'onfailure'>>();
  private static next = 1;

  onmessage: ((event: MessageEvent<Reply>) => void) | null = null;
  onfailure: ((message: string) => void) | null = null;
  /** Why it does not work any more. */
  failure: string | null = null;
  private readonly id = Helper.next++;
  private readonly port: MessagePort;

  /** What it is told before it has started waits for it in the port. */
  constructor(kind: HelperKind) {
    const { port1, port2 } = new MessageChannel();
    this.port = port1;
    port1.onmessage = (event: MessageEvent<Reply>) => this.onmessage?.(event);
    postMessage({ type: 'helper', id: this.id, kind, port: port2 } satisfies HelperOrder, { transfer: [port2] });
    Helper.all.set(this.id, this);
  }

  postMessage(message: Told, transfer: Transferable[] = []) {
    this.port.postMessage(message, transfer);
  }

  terminate() {
    this.port.close();
    Helper.all.delete(this.id);
    postMessage({ type: 'dismiss', id: this.id } satisfies HelperOrder);
  }

  static failed({ id, message }: HelperNews) {
    const helper = Helper.all.get(id);
    if (!helper) return;
    helper.failure = message;
    helper.onfailure?.(message);
  }
}

/** For the script of a helper: hands over what it is told, and returns how to answer. */
export function serve<Told, Reply>(handle: (told: Told) => void): (reply: Reply, transfer?: Transferable[]) => void {
  let port!: MessagePort;
  const begin = ({ data }: MessageEvent<MessagePort>) => {
    port = data;
    port.onmessage = ({ data }: MessageEvent<Told>) => handle(data);
  };
  addEventListener('message', begin, { once: true });
  return (reply, transfer = []) => port.postMessage(reply, transfer);
}
