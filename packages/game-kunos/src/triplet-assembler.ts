/**
 * TripletAssembler polls a memory reader at fixed 100Hz and assembles
 * complete {physics, graphics, staticData} triplets from the latest buffers.
 *
 * Physics is buffered at 300Hz and graphics is read on each poll, so selected
 * capture admission (up to 100Hz) keeps fresh snapshots of both.
 *
 * Includes observability for latency and jitter monitoring.
 */

import type { IRealtimeKunosMemoryReader } from "./memory-reader";
import type { Triplet } from "./triplet-pipeline";
import type { TraceLogger } from "@raceiq/game-sdk/runtime/trace-logger";
import { NativeCaptureRateLimiter } from "@raceiq/game-sdk/games/shared/native-capture-rate-limiter";
import { getRecordingFrequencyHz } from "@raceiq/game-sdk/runtime/config/recording-frequency";

interface PollingMetrics {
  callbackDurationMs: number[];
  pollIntervalMs: number[];
  missedTriplets: number;
  successfulTriplets: number;
  totalPolls: number;
}
export interface TripletBacklogOptions {
  /** Frames kept while processing is stalled; later frames are dropped. Unlimited when omitted. */
  maxPendingFrames?: number;
  /** Called once per stall, when the first frame is dropped. */
  onOverflow?(error: Error): void;
  /** Called with each new frame while the oldest queued one has waited longer than `STALL_PREVIEW_MS`. */
  onStalledFrame?(triplet: Triplet): void;
}

const STALL_PREVIEW_MS = 30;
const DRAIN_YIELD_MS = 8;

export class OrderedTripletDispatcher {
  private readonly process: (triplet: Triplet) => Promise<void>;
  private readonly onError?: (error: unknown) => void;
  private readonly maxPending: number;
  private readonly onOverflow?: (error: Error) => void;
  private readonly queue: { triplet: Triplet; enqueuedAt: number }[] = [];
  private oldestEnqueuedAt = 0;
  private overflowed = false;
  private accepting = true;
  private drainPromise: Promise<void> | null = null;
  private _pendingCount = 0;

  constructor(
    process: (triplet: Triplet) => Promise<void>,
    onError?: (error: unknown) => void,
    { maxPendingFrames = Infinity, onOverflow }: TripletBacklogOptions = {},
  ) {
    this.process = process;
    this.onError = onError;
    this.maxPending = maxPendingFrames;
    this.onOverflow = onOverflow;
  }

  get oldestPendingAgeMs(): number {
    return this._pendingCount === 0 ? 0 : performance.now() - this.oldestEnqueuedAt;
  }

  get pendingCount(): number {
    return this._pendingCount;
  }

  enqueue(triplet: Triplet): boolean {
    if (!this.accepting) return false;
    if (this._pendingCount >= this.maxPending) {
      if (!this.overflowed) {
        this.overflowed = true;
        this.onOverflow?.(new Error("Telemetry source queue capacity exhausted"));
      }
      return false;
    }
    this.overflowed = false;
    const enqueuedAt = performance.now();
    if (this._pendingCount === 0) this.oldestEnqueuedAt = enqueuedAt;
    this.queue.push({ triplet, enqueuedAt });
    this._pendingCount++;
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
      const { triplet, enqueuedAt } = this.queue.shift()!;
      this.oldestEnqueuedAt = enqueuedAt;
      try {
        await this.process(triplet);
      } catch (error) {
        try {
          this.onError?.(error);
        } catch (reportingError) {
          console.error("[OrderedTripletDispatcher] Error reporter failed:", reportingError);
        }
      } finally {
        this._pendingCount--;
      }
    }
    this.drainPromise = null;
  }
}

const CAPTURE_POLL_INTERVAL_MS = 2;

export class TripletAssembler {
  private readonly _logger: TraceLogger | undefined;
  private _memoryReader: IRealtimeKunosMemoryReader;
  private _pollingTimer: ReturnType<typeof setInterval> | null = null;
  private _running = false;
  private _dispatcher: OrderedTripletDispatcher | null = null;
  private readonly _captureRateLimiter = new NativeCaptureRateLimiter();

  // Observability
  private _metrics: PollingMetrics = {
    callbackDurationMs: [],
    pollIntervalMs: [],
    missedTriplets: 0,
    successfulTriplets: 0,
    totalPolls: 0,
  };
  private _lastPollTime = 0;
  private _metricsInterval: ReturnType<typeof setInterval> | null = null;
  private _enableMetrics = false;
  private readonly _logPrefix: string;
  private readonly _backlog: TripletBacklogOptions;
  private _lastPhysicsPacketId: number | null = null;
  private _lastGraphicsPacketId: number | null = null;

  constructor(memoryReader: IRealtimeKunosMemoryReader, enableMetrics = false, logPrefix = "Kunos", logger?: TraceLogger, backlog: TripletBacklogOptions = {}) {
    this._backlog = backlog;
    this._logger = logger;
    this._memoryReader = memoryReader;
    this._enableMetrics = enableMetrics;
    this._logPrefix = logPrefix;
  }

  start(callback: (triplet: Triplet) => Promise<void>): void {
    if (this._running) return;
    this._running = true;
    this._captureRateLimiter.reset();
    this._lastPollTime = performance.now();
    this._dispatcher = new OrderedTripletDispatcher(
      async (triplet) => {
        const callbackStartTime = performance.now();
        await callback(triplet);

        const callbackDurationMs = performance.now() - callbackStartTime;
        if (callbackDurationMs >= 50) {
          this._logger?.trace(
            {
              component: "capture",
              event: "downstream-slow",
              game: this._logPrefix,
              durationMs: callbackDurationMs,
              queueDepth: this._dispatcher?.pendingCount ?? 0,
            },
            "Kunos capture downstream processing slow",
          );
        } else if (this._enableMetrics && callbackDurationMs > 5) {
          console.warn(
            `[TripletAssembler] Slow callback: ${callbackDurationMs.toFixed(1)}ms (target: <10ms)`,
          );
        }

        if (this._enableMetrics) {
          this._metrics.successfulTriplets++;
          this._metrics.callbackDurationMs.push(callbackDurationMs);
        }
      },
      (error) => console.error("[TripletAssembler] Error in callback:", error),
      this._backlog,
    );

    // Poll well above the highest recording frequency: a timer at exactly the
    // capture period always fires late, so admissions fell to ~93Hz at 100Hz.
    // The rate limiter's phase-locked deadline admits frames at the exact rate.
    // Snapshot references synchronously so polling never waits for downstream
    // persistence; the dispatcher owns FIFO drain.
    this._pollingTimer = setInterval(() => {
      const pollStartTime = performance.now();
      if (!this._captureRateLimiter.shouldCapture(pollStartTime, getRecordingFrequencyHz())) return;
      const intervalMs = pollStartTime - this._lastPollTime;

      if (this._enableMetrics) {
        this._metrics.pollIntervalMs.push(intervalMs);
      }

      const buffers = this._memoryReader.getLatestBuffers();
      if (buffers.physics && buffers.graphics && buffers.staticData) {
        const physicsPacketId = buffers.physics.length >= 4 ? buffers.physics.readInt32LE(0) : null;
        const graphicsPacketId = buffers.graphics.length >= 4 ? buffers.graphics.readInt32LE(0) : null;
        const physicsDelta = physicsPacketId !== null && this._lastPhysicsPacketId !== null
          ? physicsPacketId - this._lastPhysicsPacketId
          : 0;
        const graphicsDelta = graphicsPacketId !== null && this._lastGraphicsPacketId !== null
          ? graphicsPacketId - this._lastGraphicsPacketId
          : 0;

        if (intervalMs >= 50) {
          this._logger?.trace(
            {
              component: "capture",
              event: "assembler-gap",
              game: this._logPrefix,
              intervalMs,
              queueDepth: this._dispatcher!.pendingCount,
              physicsPacketDelta: physicsDelta,
              graphicsPacketDelta: graphicsDelta,
            },
            "Kunos capture assembler polling gap",
          );
        }
        if (physicsDelta > 30 || graphicsDelta > 20) {
          this._logger?.trace(
            {
              component: "capture",
              event: "source-gap",
              game: this._logPrefix,
              physicsPacketId,
              physicsPacketDelta: physicsDelta,
              graphicsPacketId,
              graphicsPacketDelta: graphicsDelta,
            },
            "Kunos source packet sequence gap",
          );
        }

        this._lastPhysicsPacketId = physicsPacketId;
        this._lastGraphicsPacketId = graphicsPacketId;
        const triplet: Triplet = {
          physics: buffers.physics,
          graphics: buffers.graphics,
          staticData: buffers.staticData,
          frameTimeMs: Date.now(),
        };
        this._dispatcher!.enqueue(triplet);
        if (this._dispatcher!.oldestPendingAgeMs > STALL_PREVIEW_MS) this._backlog.onStalledFrame?.(triplet);
      } else if (this._enableMetrics) {
        this._metrics.missedTriplets++;
      }

      this._lastPollTime = pollStartTime;
      this._metrics.totalPolls++;
    }, CAPTURE_POLL_INTERVAL_MS);

    console.log(`[TripletAssembler] Started polling every ${CAPTURE_POLL_INTERVAL_MS}ms with selected capture ceiling${this._enableMetrics ? " (observability enabled)" : ""}`);

    // Log metrics periodically (every 5s)
    if (this._enableMetrics) {
      this._metricsInterval = setInterval(() => this._logMetrics(), 5000);
    }
  }

  async stop(): Promise<void> {
    this._running = false;
    this._captureRateLimiter.reset();
    if (this._pollingTimer) {
      clearInterval(this._pollingTimer);
      this._pollingTimer = null;
    }
    const dispatcher = this._dispatcher;
    if (dispatcher) {
      await dispatcher.close();
      if (this._dispatcher === dispatcher) this._dispatcher = null;
    }
    if (this._metricsInterval) {
      clearInterval(this._metricsInterval);
      this._metricsInterval = null;
    }
    if (this._enableMetrics) {
      this._logMetrics();
    }
    console.log("[TripletAssembler] Stopped");
  }

  private _logMetrics(): void {
    if (this._metrics.totalPolls === 0) return;

    const durations = this._metrics.callbackDurationMs;
    const intervals = this._metrics.pollIntervalMs;

    const avgDurationMs = durations.length > 0 ? durations.reduce((a, b) => a + b, 0) / durations.length : 0;
    const maxDurationMs = durations.length > 0 ? Math.max(...durations) : 0;

    const avgIntervalMs = intervals.length > 0 ? intervals.reduce((a, b) => a + b, 0) / intervals.length : 0;
    const maxIntervalMs = intervals.length > 0 ? Math.max(...intervals) : 0;
    const p95IntervalMs =
      intervals.length > 0
        ? intervals.sort((a, b) => a - b)[Math.floor(intervals.length * 0.95)]
        : 0;

    console.log(
      `[TripletAssembler] Metrics (${this._metrics.totalPolls} polls): ` +
        `triplets ${this._metrics.successfulTriplets} ok / ${this._metrics.missedTriplets} incomplete, ` +
        `callback avg ${avgDurationMs.toFixed(2)}ms / max ${maxDurationMs}ms, ` +
        `interval avg ${avgIntervalMs.toFixed(2)}ms / p95 ${p95IntervalMs}ms / max ${maxIntervalMs}ms`
    );
  }
}
