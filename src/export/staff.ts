import type { HelperNews, HelperOrder } from './helper.ts';

/** The workers that the page starts for the export worker. See `Helper` for why it does not do that itself. */
export class Staff {
  private readonly all = new Map<number, Worker>();
  private closed = false;

  constructor(private readonly tell: (news: HelperNews) => void) {}

  follow(order: HelperOrder) {
    // An order can still be on its way when the export worker is stopped.
    if (this.closed) return;
    const { id } = order;
    if (order.type === 'dismiss') {
      this.all.get(id)?.terminate();
      this.all.delete(id);
      return;
    }
    const worker = order.kind === 'draw'
      ? new Worker(new URL('./draw.worker.ts', import.meta.url), { type: 'module' })
      : new Worker(new URL('./frame.worker.ts', import.meta.url), { type: 'module' });
    worker.onerror = (event) => {
      event.preventDefault();
      this.tell({ type: 'helper-failed', id, message: event.message || 'A worker stopped' });
    };
    worker.postMessage(order.port, [order.port]);
    this.all.set(id, worker);
  }

  dismiss() {
    this.closed = true;
    for (const worker of this.all.values()) worker.terminate();
    this.all.clear();
  }
}
