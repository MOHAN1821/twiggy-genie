/**
 * A first-in-first-out queue with O(1) enqueue and amortised O(1) dequeue (array + head index,
 * compacted when the consumed prefix gets large). Dequeuing an empty queue throws EmptyQueueError;
 * use tryDequeue() when "nothing to do" is a normal outcome.
 */
export class EmptyQueueError extends Error {
  constructor(name = 'queue') {
    super(`Cannot dequeue: the ${name} is empty`);
    this.name = 'EmptyQueueError';
  }
}

export class FifoQueue<T> {
  private items: T[] = [];
  private head = 0;
  constructor(private readonly label = 'queue') {}

  enqueue(item: T): number {
    this.items.push(item);
    return this.size; // 1-based position of the new item
  }

  dequeue(): T {
    if (this.isEmpty()) throw new EmptyQueueError(this.label);
    const item = this.items[this.head];
    this.items[this.head] = undefined as unknown as T; // release the reference
    this.head++;
    if (this.head > 64 && this.head * 2 > this.items.length) {
      this.items = this.items.slice(this.head);
      this.head = 0;
    }
    return item;
  }

  tryDequeue(): T | undefined {
    return this.isEmpty() ? undefined : this.dequeue();
  }

  peek(): T | undefined {
    return this.isEmpty() ? undefined : this.items[this.head];
  }

  get size(): number {
    return this.items.length - this.head;
  }

  isEmpty(): boolean {
    return this.size === 0;
  }

  /** 1-based position of the first item matching, or 0 when absent. */
  positionOf(pred: (item: T) => boolean): number {
    for (let i = this.head; i < this.items.length; i++) if (pred(this.items[i])) return i - this.head + 1;
    return 0;
  }

  toArray(): T[] {
    return this.items.slice(this.head);
  }

  clear(): void {
    this.items = [];
    this.head = 0;
  }
}

/**
 * Processes queued items ONE AT A TIME in arrival order. enqueue() starts the worker if idle; the worker
 * drains the queue sequentially and stops when it is empty. A failing item is retried at the back of the
 * queue up to `maxAttempts`, then reported through onFailed — one bad item never blocks the rest.
 */
export class SequentialProcessor<T> {
  readonly queue: FifoQueue<{ item: T; attempts: number }>;
  private running = false;
  private idleWaiters: Array<() => void> = [];
  current: T | null = null;
  processed = 0;
  failed = 0;

  constructor(
    label: string,
    private readonly handler: (item: T) => Promise<void>,
    private readonly opts: { maxAttempts?: number; delayMs?: () => number; onFailed?: (item: T, err: unknown) => Promise<void> | void; autoRun?: () => boolean } = {},
  ) {
    this.queue = new FifoQueue(label);
  }

  enqueue(item: T): number {
    const pos = this.queue.enqueue({ item, attempts: 0 });
    if (this.opts.autoRun?.() ?? true) void this.run();
    return pos;
  }

  /** The next item that will be processed (without removing it), or undefined when the queue is empty. */
  peek(): T | undefined {
    return this.queue.peek()?.item;
  }

  /** Manual mode: dequeue and process exactly one item now. Throws EmptyQueueError when nothing is waiting. */
  async processNext(): Promise<T> {
    if (this.running) throw new Error('The queue worker is already processing; wait for it to finish');
    this.running = true;
    try {
      const next = this.queue.dequeue(); // throws EmptyQueueError
      this.current = next.item;
      try {
        await this.handler(next.item);
        this.processed++;
      } catch (err) {
        this.failed++;
        await this.opts.onFailed?.(next.item, err);
        throw err;
      } finally {
        this.current = null;
      }
      return next.item;
    } finally {
      this.running = false;
      if (this.queue.isEmpty()) this.idleWaiters.splice(0).forEach((r) => r());
    }
  }

  /** Start the automatic worker (used when switching to auto mode or after recovery). */
  start(): void {
    void this.run();
  }

  get busy(): boolean {
    return this.running;
  }

  /** Resolves when the queue is empty and nothing is being processed. */
  idle(): Promise<void> {
    if (!this.running && this.queue.isEmpty()) return Promise.resolve();
    return new Promise((r) => this.idleWaiters.push(r));
  }

  private async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      while (true) {
        let next: { item: T; attempts: number };
        try {
          next = this.queue.dequeue();
        } catch (e) {
          if (e instanceof EmptyQueueError) break; // empty queue: the worker goes idle
          throw e;
        }
        this.current = next.item;
        const delay = this.opts.delayMs?.() ?? 0;
        if (delay > 0) await new Promise((r) => setTimeout(r, delay));
        try {
          await this.handler(next.item);
          this.processed++;
        } catch (err) {
          next.attempts++;
          if (next.attempts < (this.opts.maxAttempts ?? 3)) this.queue.enqueue(next);
          else {
            this.failed++;
            try {
              await this.opts.onFailed?.(next.item, err);
            } catch {
              /* reporting must not stop the worker */
            }
          }
        } finally {
          this.current = null;
        }
      }
    } finally {
      this.running = false;
      const w = this.idleWaiters.splice(0);
      w.forEach((r) => r());
    }
  }
}
