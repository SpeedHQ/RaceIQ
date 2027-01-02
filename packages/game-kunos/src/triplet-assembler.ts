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
import { OrderedDispatcher, STALL_PREVIEW_MS } from "@raceiq/game-sdk/games/shared/ordered-dispatcher";
import { getRecordingFrequencyHz } from "@raceiq/game-sdk/runtime/config/recording-frequency";

interface PollingMetrics {
  callbackTotalMs: number;
  callbackMaxMs: number;
  slowCallbacks: number;
  pollIntervalMs: number[];
  missedTriplets: number;
  successfulTriplets: number;
  totalPolls: number;
}

function emptyMetrics(): PollingMetrics {
  return {
    callbackTotalMs: 0,
    callbackMaxMs: 0,
    slowCallbacks: 0,
    pollIntervalMs: [],
    missedTriplets: 0,
    successfulTriplets: 0,
    totalPolls: 0,
  };
}

export interface TripletBacklogOptions {
  /** Frames kept while processing is stalled; later frames are dropped. Unlimited when omitted. */
  maxPendingFrames?: number;
  /** Called once per stall, when the first frame is dropped. */
  onOverflow?(error: Error): void;
  /** Called with each new frame while the oldest queued one has waited longer than `STALL_PREVIEW_MS`. */
  onStalledFrame?(triplet: Triplet): void;
}

const CAPTURE_POLL_INTERVAL_MS = 2;
const SLOW_CALLBACK_MS = 5;

export function captureMetricsEnabledByDefault(): boolean {
  return process.env.NODE_ENV !== "production" || process.env.ACC_METRICS === "1";
}

/** Both source pages start with an i32 packet ID. */
function readPacketId(page: Buffer): number | null {
  return page.length >= 4 ? page.readInt32LE(0) : null;
}

function packetDelta(current: number | null, previous: number | null): number {
  return current !== null && previous !== null ? current - previous : 0;
}

export class TripletAssembler {
  private readonly _logger: TraceLogger | undefined;
  private _memoryReader: IRealtimeKunosMemoryReader;
  private _pollingTimer: ReturnType<typeof setInterval> | null = null;
  private _running = false;
  private _dispatcher: OrderedDispatcher<Triplet> | null = null;
  private readonly _captureRateLimiter = new NativeCaptureRateLimiter();

  // Observability
  private _metrics = emptyMetrics();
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
    this._dispatcher = new OrderedDispatcher<Triplet>(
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
        }

        if (this._enableMetrics) {
          this._metrics.successfulTriplets++;
          this._metrics.callbackTotalMs += callbackDurationMs;
          this._metrics.callbackMaxMs = Math.max(this._metrics.callbackMaxMs, callbackDurationMs);
          if (callbackDurationMs > SLOW_CALLBACK_MS) this._metrics.slowCallbacks++;
        }
      },
      (error) => console.error("[TripletAssembler] Error in callback:", error),
      { maxPending: this._backlog.maxPendingFrames, onOverflow: this._backlog.onOverflow },
    );

    // Poll well above the highest recording frequency: a timer at exactly the
    // capture period always fires late, so admissions fell to ~93Hz at 100Hz.
    // The rate limiter's phase-locked deadline admits frames at the exact rate.
    // Snapshot references synchronously so polling never waits for downstream
    // persistence; the dispatcher owns FIFO drain.
    this._pollingTimer = setInterval(() => this._poll(), CAPTURE_POLL_INTERVAL_MS);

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

  private _poll(): void {
    const pollStartTime = performance.now();
    if (!this._captureRateLimiter.shouldCapture(pollStartTime, getRecordingFrequencyHz())) return;
    const intervalMs = pollStartTime - this._lastPollTime;

    if (this._enableMetrics) {
      this._metrics.pollIntervalMs.push(intervalMs);
    }

    const { physics, graphics, staticData } = this._memoryReader.getLatestBuffers();
    if (physics && graphics && staticData) {
      this._trackSourceSequence(intervalMs, physics, graphics);
      this._admit({ physics, graphics, staticData, frameTimeMs: Date.now() });
    } else if (this._enableMetrics) {
      this._metrics.missedTriplets++;
    }

    this._lastPollTime = pollStartTime;
    this._metrics.totalPolls++;
  }

  private _trackSourceSequence(intervalMs: number, physics: Buffer, graphics: Buffer): void {
    const physicsPacketId = readPacketId(physics);
    const graphicsPacketId = readPacketId(graphics);
    const physicsDelta = packetDelta(physicsPacketId, this._lastPhysicsPacketId);
    const graphicsDelta = packetDelta(graphicsPacketId, this._lastGraphicsPacketId);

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
  }

  private _admit(triplet: Triplet): void {
    this._dispatcher!.enqueue(triplet);
    if (this._dispatcher!.oldestPendingAgeMs > STALL_PREVIEW_MS) this._backlog.onStalledFrame?.(triplet);
  }

  private _logMetrics(): void {
    const metrics = this._metrics;
    if (metrics.totalPolls === 0 && metrics.successfulTriplets === 0) return;
    this._metrics = emptyMetrics();

    const avgDurationMs = metrics.callbackTotalMs / Math.max(1, metrics.successfulTriplets);
    const intervals = metrics.pollIntervalMs.sort((a, b) => a - b);
    const avgIntervalMs = intervals.reduce((a, b) => a + b, 0) / Math.max(1, intervals.length);
    const p95IntervalMs = intervals[Math.floor(intervals.length * 0.95)] ?? 0;
    const maxIntervalMs = intervals.at(-1) ?? 0;

    console.log(
      `[TripletAssembler] Metrics (${metrics.totalPolls} polls): ` +
        `triplets ${metrics.successfulTriplets} ok / ${metrics.missedTriplets} incomplete, ` +
        `callback avg ${avgDurationMs.toFixed(2)}ms / max ${metrics.callbackMaxMs.toFixed(2)}ms / ${metrics.slowCallbacks} over ${SLOW_CALLBACK_MS}ms, ` +
        `interval avg ${avgIntervalMs.toFixed(2)}ms / p95 ${p95IntervalMs.toFixed(2)}ms / max ${maxIntervalMs.toFixed(2)}ms`
    );
  }
}
