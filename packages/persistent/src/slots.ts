export interface SlotQueueOptions {
  slots: number;
}

interface QueuedTask<T> {
  run: () => Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
  signal?: AbortSignal;
}

/**
 * Bounded worker pool. Tasks wait for a free slot and abort immediately when
 * their signal fires, including while still queued.
 */
export class SlotQueue {
  readonly slots: number;
  private active = 0;
  private maxObserved = 0;
  private readonly waiting: Array<QueuedTask<unknown>> = [];

  constructor(options: SlotQueueOptions) {
    this.slots = Math.max(1, Math.trunc(options.slots));
  }

  get activeCount(): number {
    return this.active;
  }

  get maxConcurrent(): number {
    return this.maxObserved;
  }

  get queuedCount(): number {
    return this.waiting.length;
  }

  run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) {
      return Promise.reject(abortError());
    }
    return new Promise<T>((resolve, reject) => {
      const queued: QueuedTask<T> = { run: task, resolve, reject, signal };
      const onAbort = (): void => {
        const index = this.waiting.indexOf(queued as QueuedTask<unknown>);
        if (index >= 0) {
          this.waiting.splice(index, 1);
          reject(abortError());
        }
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.waiting.push(queued as QueuedTask<unknown>);
      this.pump();
    });
  }

  abortQueued(): void {
    const pending = this.waiting.splice(0, this.waiting.length);
    for (const task of pending) {
      task.reject(abortError());
    }
  }

  private pump(): void {
    while (this.active < this.slots && this.waiting.length > 0) {
      const next = this.waiting.shift();
      if (!next) break;
      if (next.signal?.aborted) {
        next.reject(abortError());
        continue;
      }
      this.active += 1;
      this.maxObserved = Math.max(this.maxObserved, this.active);
      void next
        .run()
        .then(next.resolve, next.reject)
        .finally(() => {
          this.active -= 1;
          this.pump();
        });
    }
  }
}

function abortError(): Error {
  const err = new Error("Specialist task aborted");
  err.name = "AbortError";
  return err;
}
