/** Hands jobs to a few workers and gives the results back in order of asking. */
export class Pool<Job, Result> {
  private readonly workers: Worker[];
  private readonly waiting = new Map<number, { resolve: (result: Result) => void; reject: (error: Error) => void }>();
  private readonly busy: number[];
  private next = 0;
  private free: (() => void)[] = [];
  /** A worker whose script could not be loaded says so once, and nothing that is sent to it is ever answered. */
  private broken: Error | null = null;

  constructor(create: () => Worker, count: number) {
    this.workers = Array.from({ length: count }, (_, w) => {
      const worker = create();
      worker.onmessage = ({ data }: MessageEvent<{ id: number; result?: Result; error?: string }>) => {
        const job = this.waiting.get(data.id);
        this.waiting.delete(data.id);
        this.busy[w]--;
        this.free.shift()?.();
        if (data.error !== undefined) job?.reject(new Error(data.error));
        else job?.resolve(data.result!);
      };
      worker.onerror = (event) => {
        event.preventDefault();
        this.broken = new Error(event.message || 'A worker stopped');
        for (const job of this.waiting.values()) job.reject(this.broken);
        this.waiting.clear();
        for (const go of this.free.splice(0)) go();
      };
      return worker;
    });
    this.busy = this.workers.map(() => 0);
  }

  /** Resolves when there is room for another job, so frames do not pile up in memory. */
  async room(): Promise<void> {
    while (!this.broken && this.busy.reduce((a, b) => a + b, 0) >= this.workers.length * 2) await new Promise<void>((resolve) => this.free.push(resolve));
  }

  run(job: Job, transfer: Transferable[]): Promise<Result> {
    if (this.broken) return Promise.reject(this.broken);
    const id = this.next++;
    const w = this.busy.indexOf(Math.min(...this.busy));
    this.busy[w]++;
    return new Promise<Result>((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.workers[w].postMessage({ id, job }, transfer);
    });
  }

  /** Sends something to every worker. It arrives before any job that is started later. */
  tell(message: object) {
    for (const worker of this.workers) worker.postMessage(message);
  }

  close() {
    for (const worker of this.workers) worker.terminate();
    for (const job of this.waiting.values()) job.reject(new Error('Closed'));
    this.waiting.clear();
  }
}
