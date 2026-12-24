import { OrderedDispatcher, STALL_PREVIEW_MS } from "@raceiq/game-sdk/games/shared/ordered-dispatcher";
import { createPreviewParser } from "@raceiq/backend-core/games/packet-dispatch";
import { failOverflowedRecording, previewLivePacket } from "@raceiq/backend-core/telemetry/live-pipeline";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

/** Large enough for several seconds of the biggest frames (LMU) at the highest recording frequency. */
const MAX_PENDING_BYTES = 128 * 1024 * 1024;

export interface QueuedFrame {
  /** Unknown until the first UDP datagram is recognised. */
  gameId: GameId | null;
  frame: Buffer;
  frameTimeMs: number;
  accepts(packet: TelemetryPacket): boolean;
  process(): Promise<void>;
}

interface QueuedWork {
  bytes: number;
  run(): Promise<void>;
}

export interface FrameQueue {
  /** Processes the frame after everything queued before it. A stalled queue shows the frame at once. */
  frame(frame: QueuedFrame): void;
  /** Runs in order with the frames. Never dropped. */
  task(run: () => Promise<void> | void): Promise<void>;
}

export function createFrameQueue(maxPendingBytes = MAX_PENDING_BYTES): FrameQueue {
  const previewParsers = new Map<GameId, ReturnType<typeof createPreviewParser>>();
  const queue = new OrderedDispatcher<QueuedWork>(
    (work) => work.run(),
    (error) => console.error("[LiveWorker] Telemetry processing failed:", error),
    { maxPending: maxPendingBytes, sizeOf: ({ bytes }) => bytes, onOverflow: failOverflowedRecording },
  );

  function preview({ gameId, frame, frameTimeMs, accepts }: QueuedFrame): void {
    if (!gameId) return;
    let parse = previewParsers.get(gameId);
    if (!parse) previewParsers.set(gameId, parse = createPreviewParser(gameId));
    const packet = parse(frame, frameTimeMs);
    if (packet && accepts(packet)) previewLivePacket(packet, frameTimeMs, false);
  }

  return {
    frame(frame) {
      queue.enqueue({ bytes: frame.frame.length, run: frame.process });
      if (queue.oldestPendingAgeMs > STALL_PREVIEW_MS) preview(frame);
    },
    task(run) {
      const { promise, resolve, reject } = Promise.withResolvers<void>();
      queue.enqueue({ bytes: 0, run: async () => { await Promise.resolve().then(run).then(resolve, reject); } });
      return promise;
    },
  };
}
