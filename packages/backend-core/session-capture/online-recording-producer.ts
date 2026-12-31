import { setImmediate as yieldToWorker } from "node:timers/promises";
import { isUploadOpen, uploadPayloadFingerprint, type PreparedOnlineLapUpload } from "@raceiq/online/server/payload";
import type { LeaderboardGameId } from "@raceiq/online/contracts/leaderboard";
import { getConfirmedLapSetup } from "@raceiq/db/online-upload-queries";
import { isWholeLapSelf } from "@raceiq/shared/driver-attribution";
import {
  iterateSessionCaptureRecords, type SessionCaptureRecord,
} from "@raceiq/capture-formats/session/framing";
import { processTelemetryBatch, type TelemetryBatchInput } from "@raceiq/telemetry-core/processor/batch";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import {
  readOnlineLapSource, iterateOnlineLapSourceRecords, OnlineLapSourceError,
  type OnlineLapSource, type OnlineLapSourceHoldReason,
} from "./online-source";
import {
  OnlineRecordingError, assertNativeOnlineDriver, compressNativeOnlineRecording,
  encodeNativeOnlineRecording, type OnlineRecordingErrorCode,
} from "./online-recording-codec";

import { restoreF1PacketSize } from "./f1-cut-packet";
import { readF1LapSetup } from "./f1-lap-setup";
import { assertF1ModeCounts } from "./f1-upload-mode";
import { createLapUploadCopy } from "./lap-upload-copy";
import { waitOnlineWorkerTestBarrier } from "../runtime/online-worker-test-hooks";
const SOURCE_HOLD_CODES: Record<OnlineLapSourceHoldReason, OnlineRecordingErrorCode> = {
  source_unavailable: "recording_not_ready",
  source_context_unavailable: "driver_identity_required",
  source_identity_unavailable: "activity_identity_ambiguous",
  driver_identity_required: "driver_identity_required",
  lap_identity_conflict: "lap_identity_conflict",
  lap_owner_conflict: "activity_owner_conflict",
  unsupported_game: "unsupported_recording_format",
  invalid_lap: "ineligible_lap",
};

class OnlineLapSourceHeldError extends OnlineRecordingError {
  constructor(readonly sourceReason: OnlineLapSourceHoldReason) {
    super(SOURCE_HOLD_CODES[sourceReason]);
    this.name = "OnlineLapSourceHeldError";
  }
}

interface LapFraming {
  clockAnchor: OnlineLapSource["clockAnchor"];
  sawNativeFrame: boolean;
  contextOpen: boolean;
  sawLap: boolean;
  sawTrailing: boolean;
  ownedFrames: number;
  trailingFrames: number;
}
type FrameScope = "context" | "lap" | "trailing_context";

/** The anchor to write for this source record, or null when the lap already has the same one. */
function acceptClockAnchor(framing: LapFraming, record: Extract<SessionCaptureRecord, { kind: "clock-anchor" }>): SessionCaptureRecord | null {
  const { clockAnchor } = framing;
  if (framing.sawNativeFrame || (clockAnchor &&
      record.utcTimeMs - record.frameTimeMs !== clockAnchor.utcTimeMs - clockAnchor.frameTimeMs)) {
    throw new OnlineRecordingError("unsupported_recording_format");
  }
  if (clockAnchor) return null;
  framing.clockAnchor = record;
  return record;
}

/** The anchor to write before this source record. Only frames and clock anchors may enter a public lap. */
function nextClockAnchor(framing: LapFraming, source: OnlineLapSource, record: SessionCaptureRecord): SessionCaptureRecord | null {
  if (record.kind === "clock-anchor") return acceptClockAnchor(framing, record);
  if (record.kind !== "frame") throw new OnlineRecordingError("unsupported_recording_format");
  framing.sawNativeFrame = true;
  if (framing.clockAnchor || source.frameClock !== "capture_utc") return null;
  if (record.frameTimeMs === undefined) throw new OnlineRecordingError("recording_not_ready");
  framing.clockAnchor = { frameTimeMs: record.frameTimeMs, utcTimeMs: record.frameTimeMs };
  return { kind: "clock-anchor", offset: 0, endOffset: 0, ...framing.clockAnchor };
}

/** Even a frame-local source needs explicit complete-lap-start framing, so a lap without context opens one too. */
function openContext(framing: LapFraming, scope: FrameScope, offset: number): SessionCaptureRecord | null {
  if (scope === "context" ? framing.sawLap : scope !== "lap" && scope !== "trailing_context") {
    throw new OnlineRecordingError("unsupported_recording_format");
  }
  if (framing.sawLap || framing.contextOpen) return null;
  framing.contextOpen = true;
  return { kind: "segment-context", offset, endOffset: offset };
}

function closeContext(framing: LapFraming, scope: FrameScope, offset: number): SessionCaptureRecord | null {
  if (scope === "context" || framing.sawLap) return null;
  framing.contextOpen = false;
  return { kind: "segment-context-end", offset, endOffset: offset };
}

function countScopedFrame(framing: LapFraming, scope: FrameScope): void {
  if (scope === "context") return;
  if (scope === "lap") {
    if (framing.sawTrailing) throw new OnlineRecordingError("unsupported_recording_format");
    framing.sawLap = true;
    framing.ownedFrames++;
    return;
  }
  if (!framing.sawLap) throw new OnlineRecordingError("unsupported_recording_format");
  framing.sawTrailing = true;
  framing.trailingFrames++;
}

function assertWholeLap({ sawLap, contextOpen, ownedFrames, trailingFrames }: LapFraming, window: OnlineLapSource["window"]): void {
  if (!sawLap || contextOpen || ownedFrames !== window.frameCount || trailingFrames !== window.trailingContextFrameCount) {
    throw new OnlineRecordingError("unsupported_recording_format");
  }
}

/** Rewrap authoritative native context; no session scanning or lap slicing happens here. */
async function* onlineLapRecords(source: OnlineLapSource): AsyncGenerator<SessionCaptureRecord> {
  const framing: LapFraming = {
    clockAnchor: source.clockAnchor, sawNativeFrame: false, contextOpen: false, sawLap: false, sawTrailing: false, ownedFrames: 0, trailingFrames: 0,
  };
  if (framing.clockAnchor) yield { kind: "clock-anchor", offset: 0, endOffset: 0, ...framing.clockAnchor };
  for await (const { record, scope } of iterateOnlineLapSourceRecords(source)) {
    // The authoritative source iterator supplies only genuine native records.
    // Opaque local checkpoints and private metadata never enter a public lap.
    const clockAnchor = nextClockAnchor(framing, source, record);
    if (clockAnchor) yield clockAnchor;
    if (record.kind !== "frame") continue;
    const contextStart = openContext(framing, scope, record.offset);
    if (contextStart) yield contextStart;
    const contextEnd = closeContext(framing, scope, record.offset);
    if (contextEnd) yield contextEnd;
    countScopedFrame(framing, scope);
    // A genuine next-boundary frame closes the intended lap. It is not skipped
    // as decoder-only context and never changes its native time or participant.
    yield source.gameId === "f1-2025" ? { ...record, frame: restoreF1PacketSize(record.frame) } : record;
  }
  assertWholeLap(framing, source.window);
}

async function readLapBatchInputs(bytes: Buffer): Promise<TelemetryBatchInput[]> {
  const inputs: TelemetryBatchInput[] = [];
  let count = 0;
  for (const record of iterateSessionCaptureRecords(bytes, 12, { strict: true })) {
    if (record.kind === "frame") {
      inputs.push({ data: record.frame, rawByteOffset: record.offset, frameTimeMs: record.frameTimeMs,
        timestampMs: record.frameTimeMs });
    } else if (record.kind === "parser-bootstrap") {
      throw new OnlineRecordingError("unsupported_recording_format");
    } else if (record.kind === "segment-context") inputs.push({ type: "segment-context", completeLapStart: true });
    else if (record.kind === "segment-context-end") inputs.push({ type: "segment-context-end" });
    else if (record.kind === "segment-boundary") inputs.push({ type: "segment-boundary" });
    else if (record.kind === "clock-anchor") continue;
    else throw new OnlineRecordingError("unsupported_recording_format");
    if (++count % 256 === 0) await yieldToWorker();
  }
  return inputs;
}

/** Uses the same native detector integration as service processing, not packet-count guesses. */
async function assertIntendedLap(gameId: LeaderboardGameId, bytes: Buffer, source: OnlineLapSource, lapTimeMs: number) {
  const inputs = await readLapBatchInputs(bytes);
  const parser = getServerGame(gameId);
  const result = await processTelemetryBatch(gameId, inputs, {
    parser,
    ...(parser.lapPolicy ? { policies: { [gameId]: parser.lapPolicy } } : {}),
  });
  if (result.logicalLapCount !== 1) throw new OnlineRecordingError("unsupported_recording_format");
  const complete = result.laps.filter(lap => lap.complete && lap.valid);
  if (complete.length !== 1) throw new OnlineRecordingError("unsupported_recording_format");
  const lap = complete[0];
  const session = result.sessions.find(candidate => candidate.sessionKey === lap.sessionKey);
  if (!session || session.gameId !== gameId || session.carId !== source.carId || session.trackId !== source.trackId ||
      lap.lapNumber !== source.lapNumber || Math.round(lap.lapTime * 1000) !== lapTimeMs ||
      !lap.sectors?.length || lap.sectors.length > 64 ||
      lap.sectors.some(sector => !Number.isFinite(sector) || !Number.isSafeInteger(Math.round(sector * 1000)) ||
        Math.round(sector * 1000) <= 0 || Math.round(sector * 1000) > lapTimeMs)) {
    throw new OnlineRecordingError("lap_identity_conflict");
  }
}

function sameSourceTiming(left: OnlineLapSource, right: OnlineLapSource): boolean {
  return left.frameClock === right.frameClock &&
    left.clockAnchor?.frameTimeMs === right.clockAnchor?.frameTimeMs &&
    left.clockAnchor?.utcTimeMs === right.clockAnchor?.utcTimeMs &&
    left.window.startByteOffset === right.window.startByteOffset &&
    left.window.frameCount === right.window.frameCount &&
    left.window.trailingContextFrameCount === right.window.trailingContextFrameCount &&
    left.sourceClock.domain === right.sourceClock.domain && left.sourceClock.startMs === right.sourceClock.startMs &&
    left.sourceClock.endMs === right.sourceClock.endMs;
}

function sameBinding(a: OnlineLapSource["capturedBinding"], b: OnlineLapSource["capturedBinding"]): boolean {
  return a.id === b.id && a.gameId === b.gameId && a.sourceKind === b.sourceKind &&
    a.nativeIdentity === b.nativeIdentity && a.confirmation === b.confirmation && a.revision === b.revision;
}

function sameSource(left: OnlineLapSource, right: OnlineLapSource) {
  return left.lapId === right.lapId && left.lapGuid === right.lapGuid &&
    left.sessionId === right.sessionId &&
    left.gameId === right.gameId && left.carId === right.carId && left.trackId === right.trackId &&
    left.sourceKind === right.sourceKind && left.ownerUserId === right.ownerUserId &&
    left.publicationIdentity === right.publicationIdentity && left.lapNumber === right.lapNumber &&
    left.lapTime === right.lapTime && left.totalTimeMs === right.totalTimeMs &&
    left.recordedAt === right.recordedAt && left.createdAt === right.createdAt &&
    sameSourceTiming(left, right) && sameBinding(left.capturedBinding, right.capturedBinding);
}

async function readReadySource(lapId: number): Promise<OnlineLapSource> {
  const loaded = await readOnlineLapSource(lapId);
  if (loaded.kind === "held") throw new OnlineLapSourceHeldError(loaded.reason);
  return loaded.source;
}

function freezeSource(source: OnlineLapSource): OnlineLapSource {
  return Object.freeze({ ...source,
    sourceClock: Object.freeze({ ...source.sourceClock }),
    capturedBinding: Object.freeze({ ...source.capturedBinding }),
    window: Object.freeze({ ...source.window }),
    capture: Object.freeze({ ...source.capture }),
  });
}

function assertUploadableSource(source: OnlineLapSource, lapId: number): void {
  if (source.lapId !== lapId || !source.lapGuid || !source.originalActivityId || !source.sourceRevision ||
      (source.sourceKind !== "native_capture" && source.sourceKind !== "verified_portable")) {
    throw new OnlineRecordingError("activity_identity_ambiguous");
  }
  if (!source.ownerUserId) throw new OnlineRecordingError("activity_owner_conflict");
  if (!isWholeLapSelf(source.driverAttributionStints, source.sourceClock.startMs, source.sourceClock.endMs, source.sourceClock.domain)) {
    throw new OnlineRecordingError("mixed_driver_lap");
  }
  if (source.capturedBinding.gameId !== source.gameId) throw new OnlineRecordingError("driver_identity_required");
}

function readLapTimeMs(source: OnlineLapSource): number {
  const lapTimeMs = source.totalTimeMs !== null && source.totalTimeMs > 0
    ? source.totalTimeMs : Math.round(source.lapTime * 1000);
  if (!Number.isSafeInteger(lapTimeMs) || lapTimeMs <= 0) throw new OnlineRecordingError("lap_identity_conflict");
  return lapTimeMs;
}

/** Called in the dedicated worker only. */
export async function prepareOnlineLapRecording(lapId: number): Promise<PreparedOnlineLapUpload> {
  try {
    const source = freezeSource(await readReadySource(lapId));
    const { gameId } = source;
    if (!isUploadOpen(gameId)) throw new OnlineRecordingError("unsupported_recording_format");
    assertUploadableSource(source, lapId);
    const lapTimeMs = readLapTimeMs(source);
    const native = await encodeNativeOnlineRecording(onlineLapRecords(source));
    if (gameId === "f1-2025") assertF1ModeCounts(native);
    await assertNativeOnlineDriver(native, {
      carId: source.carId, trackId: source.trackId, capturedBinding: source.capturedBinding,
      sourceClockDomain: source.sourceClock.domain, sourceLapStartMs: source.sourceClock.startMs,
      sourceLapEndMs: source.sourceClock.endMs,
    });
    const copy = await createLapUploadCopy(gameId, native, source.window.frameCount);
    await assertIntendedLap(gameId, copy, source, lapTimeMs);
    const recording = await compressNativeOnlineRecording(copy);
    const fingerprint = await uploadPayloadFingerprint(recording);
    const setup = gameId === "f1-2025" ? readF1LapSetup(native) : await getConfirmedLapSetup(lapId);
    await yieldToWorker();
    const current = await readReadySource(lapId);
    if (current.ownerUserId !== source.ownerUserId) throw new OnlineRecordingError("activity_owner_conflict");
    if (!sameSource(source, current)) throw new OnlineRecordingError("lap_identity_conflict");
    return {
      gameId, trackId: source.trackId, carId: source.carId, lapId, lapTimeMs, recording, fingerprint, setup,
      lapGuid: source.lapGuid, originalActivityId: source.originalActivityId,
      sourceRevision: source.sourceRevision, sourceKind: source.sourceKind, ownerUserId: source.ownerUserId,
      async isSourceCurrent() {
        await waitOnlineWorkerTestBarrier("before_upload_transport");
        const latest = await readOnlineLapSource(lapId);
        return latest.kind === "ready" && sameSource(source, latest.source);
      },
    };
  } catch (cause) {
    if (cause instanceof OnlineRecordingError) throw cause;
    if (cause instanceof OnlineLapSourceError) throw new OnlineLapSourceHeldError(cause.code);
    throw new OnlineRecordingError("unsupported_recording_format");
  }
}
