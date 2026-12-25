import { logger } from "../runtime/logger";
import { PARSER_BOOTSTRAP_VERSION } from "@raceiq/capture-formats/session/framing";
import { isIRacingSessionFrame } from "@raceiq/capture-formats/iracing/source-frame";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { ServerGameAdapter } from "@raceiq/game-sdk/games/types";
import type { CapturedLap, CapturingDbAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { isDelayedFinishContext } from "../db/telemetry-replay-storage";
import { applyFrameTime } from "./frame-time";
import type { LapDetectorCallbacks } from "@raceiq/game-sdk/lap-detection/types";
import { iterateSessionCaptureRecordsFromSource, loadCaptureManifest, resolveLapCaptureArtifact, type SessionCaptureSource } from "./source-loader";

/** Observes owned packets and segment breaks while a capture replays. */
interface CaptureReplayObserver {
  breakSegment(): void;
  ensure(packet: TelemetryPacket): void;
  observe(packet: TelemetryPacket): void;
}

export interface CaptureLapDetectionOptions {
  callbacks?: LapDetectorCallbacks;
  observer?: CaptureReplayObserver;
  /**
   * Replay the final lap's finish-line context from native-wire manifests and skip the incomplete-lap flush
   * when the capture ended on completion context.
   */
  replayCompletionTail?: boolean;
  allowLegacyFullFrames?: boolean;
  /** Called after every `batchSize` frames; returning false stops detection before the lap flush. */
  onFrameBatch?: () => Promise<boolean>;
  batchSize?: number;
  /** Every frame record, by its byte offset and any metadata-prefix offset, with its source ordinal. */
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
  let detector = game.createLapDetector({ db, bypassPacketRateFilter: true, callbacks: options.callbacks, logger });
  let parserState: unknown = game.createParserState?.() ?? null;
  let inContext = false;
  let segmentHasFrames = false;
  let expectsSessionContext = false;
  let lastOwnedPacket: TelemetryPacket | null = null;
  let sourceOrdinal = 0;
  let unownedCompletionTail = false;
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
      options.observer?.breakSegment();
      detector = game.createLapDetector({ db, bypassPacketRateFilter: true, callbacks: options.callbacks, logger });
      detector.expectCompleteLapStart?.();
      expectsSessionContext = true;
      parserState = game.createParserState?.() ?? null;
      segmentHasFrames = false;
      inContext = false;
      lastOwnedPacket = null;
      recordClosedLaps();
      ownedOrdinals.clear();
      continue;
    }
    if (record.kind === "segment-context") {
      if (!segmentHasFrames) {
        detector.expectCompleteLapStart?.();
        expectsSessionContext = true;
      }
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
    if (record.prefixOffset !== undefined) options.onFrame?.(record.prefixOffset, ordinal);
    const contextOnly = expectsSessionContext && game.id === "iracing" && isIRacingSessionFrame(record.frame);
    const parsed = game.tryParse(record.frame, parserState, record.frameTimeMs);
    const packet = contextOnly ? null : parsed;
    if (contextOnly || packet) expectsSessionContext = false;
    if (packet) {
      applyFrameTime(packet, record.frameTimeMs);
      if (inContext) {
        // Completion context may finish the preceding lap, but never owns source records.
        if (lastOwnedPacket && (packet.LapNumber > lastOwnedPacket.LapNumber ||
            isDelayedFinishContext(lastOwnedPacket, packet))) {
          await detector.feed(packet, undefined, ordinal);
          unownedCompletionTail = true;
        }
      } else {
        segmentHasFrames = true;
        unownedCompletionTail = false;
        options.onOwnedPacket?.(packet);
        lastOwnedPacket = packet;
        options.observer?.ensure(packet);
        const byteOffset = record.prefixOffset ?? record.offset;
        ownedOrdinals.set(byteOffset, ordinal);
        const startingSession = !detector.session;
        await detector.feed(packet, byteOffset, ordinal);
        if (startingSession) detector.setCurrentLapByteOffset?.(byteOffset);
        options.observer?.observe(packet);
        recordClosedLaps();
      }
    }
    if (options.onFrameBatch && sourceOrdinal % batchSize === 0 && !(await options.onFrameBatch())) return null;
  }
  if (options.replayCompletionTail && source.buffer === undefined && source.rawFile.endsWith("manifest.json") && lastOwnedPacket) {
    // Native-wire manifests intentionally expose owned frames only. The final lap's
    // independently replayable artifact retains its real finish-line context.
    const manifest = await loadCaptureManifest(source.rawFile);
    const tail = manifest.chunks.findLast((chunk) => chunk.kind === "lap");
    if (tail && (tail.trailingContextFrameCount ?? 0) > 0) {
      const artifact = await resolveLapCaptureArtifact(source.rawFile, tail.id);
      let frames = 0;
      let trailing = 0;
      for await (const record of iterateSessionCaptureRecordsFromSource({ ...source, rawFile: artifact.path, artifact: artifact.artifact }, { strict: true })) {
        if (record.kind !== "frame" || record.offset < tail.ownedFrameByteOffset!) continue;
        if (frames++ < tail.ownedFrameCount!) continue;
        if (trailing++ >= (tail.trailingContextFrameCount ?? 0)) break;
        const packet = game.tryParse(record.frame, parserState, record.frameTimeMs);
        if (!packet) continue;
        applyFrameTime(packet, record.frameTimeMs);
        if (packet.LapNumber > lastOwnedPacket.LapNumber || isDelayedFinishContext(lastOwnedPacket, packet)) {
          await detector.feed(packet, undefined, sourceOrdinal++);
          unownedCompletionTail = true;
        }
      }
    }
  }
  if (!options.replayCompletionTail || !unownedCompletionTail) await detector.flushIncompleteLap?.();
  recordClosedLaps();
  return { detectorId: detector.detectorId, ownedCloseLaps };
}
