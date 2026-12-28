/** Queued work older than this is shown ahead of processing. */
export const STALL_PREVIEW_MS = 30;
const DRAIN_YIELD_MS = 8;

export interface OrderedDispatcherOptions<Item> {
  /** Capacity in `sizeOf` units; items beyond it are dropped. Unlimited when omitted. */
  maxPending?: number;
  /** Counts items when omitted. */
  sizeOf?(item: Item): number;
  /** Called once per stall, when the first item is dropped. */
  onOverflow?(error: Error): void;
}

export class OrderedDispatcher<Item> {
  private readonly process: (item: Item) => Promise<void>;
  private readonly onError?: (error: unknown) => void;
  private readonly maxPending: number;
  private readonly sizeOf: (item: Item) => number;
  private readonly onOverflow?: (error: Error) => void;
  private readonly queue: { item: Item; enqueuedAt: number; size: number }[] = [];
  private oldestEnqueuedAt = 0;
  private overflowed = false;
  private accepting = true;
  private drainPromise: Promise<void> | null = null;
  private _pendingCount = 0;
  private pendingSize = 0;

  constructor(
    process: (item: Item) => Promise<void>,
    onError?: (error: unknown) => void,
    { maxPending = Infinity, sizeOf = () => 1, onOverflow }: OrderedDispatcherOptions<Item> = {},
  ) {
    this.process = process;
    this.onError = onError;
    this.maxPending = maxPending;
    this.sizeOf = sizeOf;
    this.onOverflow = onOverflow;
  }

  get oldestPendingAgeMs(): number {
    return this._pendingCount === 0 ? 0 : performance.now() - this.oldestEnqueuedAt;
  }

  get pendingCount(): number {
    return this._pendingCount;
  }

  enqueue(item: Item): boolean {
    if (!this.accepting) return false;
    const size = this.sizeOf(item);
    if (this.pendingSize + size > this.maxPending) {
      if (!this.overflowed) {
        this.overflowed = true;
        this.onOverflow?.(new Error("Telemetry source queue capacity exhausted"));
      }
      return false;
    }
    this.overflowed = false;
    const enqueuedAt = performance.now();
    if (this._pendingCount === 0) this.oldestEnqueuedAt = enqueuedAt;
    this.queue.push({ item, enqueuedAt, size });
    this._pendingCount++;
    this.pendingSize += size;
    this.drainPromise ??= this.drain();
    return true;
  }

  async close(): Promise<void> {
    this.accepting = false;
    await this.drainPromise;
  }

  private async drain(): Promise<void> {
    let yieldedAt = performance.now();
    while (this.queue.length > 0) {
      // A long backlog drains through microtasks alone, which would hold up timers and sockets.
      if (performance.now() - yieldedAt > DRAIN_YIELD_MS) {
        const { promise: yielded, resolve } = Promise.withResolvers<void>();
        setImmediate(resolve);
        await yielded;
        yieldedAt = performance.now();
      }
      const { item, enqueuedAt, size } = this.queue.shift()!;
      this.oldestEnqueuedAt = enqueuedAt;
      try {
        await this.process(item);
      } catch (error) {
        try {
          this.onError?.(error);
        } catch (reportingError) {
          console.error("[OrderedDispatcher] Error reporter failed:", reportingError);
        }
      } finally {
        this._pendingCount--;
        this.pendingSize -= size;
      }
    }
    this.drainPromise = null;
  }
}
