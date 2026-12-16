import { logger } from "../runtime/logger";
import { PARSER_BOOTSTRAP_VERSION } from "@raceiq/capture-formats/session/framing";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { ServerGameAdapter } from "@raceiq/game-sdk/games/types";
import type { CapturedLap, CapturingDbAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { isDelayedFinishContext } from "../db/telemetry-replay-storage";
import { applyFrameTime } from "./frame-time";
import { iterateSessionCaptureRecordsFromSource, type SessionCaptureSource } from "./source-loader";

export interface CaptureLapDetectionOptions {
  allowLegacyFullFrames?: boolean;
  /** Called after every `batchSize` frames; returning false stops detection before the lap flush. */
  onFrameBatch?: () => Promise<boolean>;
  batchSize?: number;
  /** Every frame record, with its byte offset and source ordinal. */
  onFrame?: (offset: number, ordinal: number) => void;
  /** Every parsed packet the owned window feeds to the detector; completion context is excluded. */
  onOwnedPacket?: (packet: TelemetryPacket) => void;
}

export interface CaptureLapDetection {
  detectorId: string;
  /**
   * Laps closed by the owned frame directly after their last frame. Releases before ordinal-fed
   * replay stored those laps with that closing frame included, so their row counts one more frame.
   */
  ownedCloseLaps: ReadonlySet<CapturedLap>;
}

function hasOrdinal(ordinals: ReadonlyMap<number, number>, target: number): boolean {
  for (const owned of ordinals.values()) {
    if (owned === target) return true;
  }
  return false;
}

function dropOrdinalsBefore(ordinals: Map<number, number>, startOrdinal: number): void {
  for (const [offset, owned] of ordinals) {
    if (owned >= startOrdinal) break;
    ordinals.delete(offset);
  }
}

/**
 * Replay a stored capture through the game's lap detector exactly as recording and import did:
 * owned frames carry their byte offset and source ordinal, completion context only closes laps.
 * Returns null when `onFrameBatch` stopped the replay.
 */
export async function detectCaptureLaps(
  source: SessionCaptureSource,
  game: ServerGameAdapter,
  db: CapturingDbAdapter,
  options: CaptureLapDetectionOptions = {},
): Promise<CaptureLapDetection | null> {
  const batchSize = options.batchSize ?? 256;
  let detector = game.createLapDetector({ db, bypassPacketRateFilter: true, logger });
  let parserState: unknown = game.createParserState?.() ?? null;
  let inContext = false;
  let segmentHasFrames = false;
  let lastOwnedPacket: TelemetryPacket | null = null;
  let sourceOrdinal = 0;
  // Owned frame ordinals by byte offset since the last emitted lap start; later laps never start earlier.
  const ownedOrdinals = new Map<number, number>();
  const ownedCloseLaps = new Set<CapturedLap>();
  let checkedLaps = 0;
  // A lap can be emitted after its closing frame (Kunos waits for the reported lap time).
  const recordClosedLaps = () => {
    if (db.laps.length === checkedLaps) return;
    for (const lap of db.laps.slice(checkedLaps)) {
      const startOrdinal = lap.rawByteOffset === null ? undefined : ownedOrdinals.get(lap.rawByteOffset);
      if (startOrdinal === undefined) continue;
      if (hasOrdinal(ownedOrdinals, startOrdinal + lap.rawFrameCount)) ownedCloseLaps.add(lap);
      dropOrdinalsBefore(ownedOrdinals, startOrdinal);
    }
    checkedLaps = db.laps.length;
  };
  for await (const record of iterateSessionCaptureRecordsFromSource(source, {
    strict: true,
    ...(options.allowLegacyFullFrames ? { allowLegacyFullFrames: true } : {}),
  })) {
    if (record.kind === "segment-boundary") {
      // Imports start a fresh detector per segment while retaining the same
      // session. The boundary flushes the previous detector exactly as import does.
      await detector.flushIncompleteLap?.();
      detector = game.createLapDetector({ db, bypassPacketRateFilter: true, logger });
      detector.expectCompleteLapStart?.();
      parserState = game.createParserState?.() ?? null;
      segmentHasFrames = false;
      inContext = false;
      lastOwnedPacket = null;
      recordClosedLaps();
      ownedOrdinals.clear();
      continue;
    }
    if (record.kind === "segment-context") {
      if (!segmentHasFrames) detector.expectCompleteLapStart?.();
      inContext = true;
      continue;
    }
    if (record.kind === "segment-context-end") {
      inContext = false;
      continue;
    }
    if (record.kind === "parser-bootstrap") {
      if (record.gameId !== game.id || record.formatVersion !== PARSER_BOOTSTRAP_VERSION) {
        throw new Error(`Parser bootstrap does not match ${game.id} capture`);
      }
      if (!game.restoreParserCheckpoint) throw new Error(`Parser checkpoint restore unavailable for ${game.id}`);
      parserState = game.restoreParserCheckpoint(parserState, record.payload);
      inContext = false;
      continue;
    }
    if (record.kind !== "frame") continue;
    const ordinal = sourceOrdinal++;
    options.onFrame?.(record.offset, ordinal);
    const packet = game.tryParse(record.frame, parserState);
    if (packet) {
      applyFrameTime(packet, record.frameTimeMs);
      if (inContext) {
        // Completion context may finish the preceding lap, but never owns source records.
        if (lastOwnedPacket && (packet.LapNumber > lastOwnedPacket.LapNumber ||
            isDelayedFinishContext(lastOwnedPacket, packet))) {
          await detector.feed(packet, undefined, ordinal);
        }
      } else {
        segmentHasFrames = true;
        options.onOwnedPacket?.(packet);
        lastOwnedPacket = packet;
        const byteOffset = record.prefixOffset ?? record.offset;
        ownedOrdinals.set(byteOffset, ordinal);
        const startingSession = !detector.session;
        await detector.feed(packet, byteOffset, ordinal);
        if (startingSession) detector.setCurrentLapByteOffset?.(byteOffset);
        recordClosedLaps();
      }
    }
    if (options.onFrameBatch && sourceOrdinal % batchSize === 0 && !(await options.onFrameBatch())) return null;
  }
  await detector.flushIncompleteLap?.();
  recordClosedLaps();
  return { detectorId: detector.detectorId, ownedCloseLaps };
}
