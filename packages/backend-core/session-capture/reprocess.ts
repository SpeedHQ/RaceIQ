/**
 * Session reprocessing: replay raw .bin frames through the current lap detector
 * to update lap boundaries after a lap detection algorithm change.
 */
import { logger } from "../runtime/logger";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import type { ServerGameAdapter } from "@raceiq/game-sdk/games/types";
import { CapturingDbAdapter, currentTelemetryVersionIdentity, type CapturedLap } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { SuspensionIdleTracker, type SuspensionIdle } from "@raceiq/shared/telemetry/suspension-idle";
import type { TelemetryVersionIdentity } from "@raceiq/shared/telemetry/version";
import { iterateImportedPackets, loadSessionSource, type LoadedSessionSource, type SessionCaptureSource } from "./source-loader";
import { RaceSourceAccumulator } from "../race-results/source";
import { publishSessionResult } from "../race-results/reconcile";
import { packetIndexToLegacyMotecOffset } from "../motec/source-archive";
import {
  getLapsForSession,
  updateLapRawIndex,
  replaceLapsForSession,
  type LapMetricsValues,
  type ReprocessLapReplacement,
  type SessionReprocessLap,
} from "../db/lap-reprocessing-queries";
import { laps, liveCaptures, originalActivitySourceLaps, sessions } from "@raceiq/db/schema";
import {
  claimOnlineRecordingSourceReprocess,
  completeOnlineRecordingSourceReprocess,
  readOnlineRecordingSource,
  releaseOnlineRecordingSourceReprocess,
} from "@raceiq/db/online-recording-source-queries";
import { and, eq, isNotNull } from "drizzle-orm";
import { client, db, readDb } from "@raceiq/db";
import { executeTransactionStatement } from "@raceiq/db/transaction-statements";
import { enqueueSessionCaptureSplit, saveSessionSuspensionIdle, updateSessionRawFile } from "../db/session-queries";
import { loadFullOriginalPortableCapture } from "./portable-identity";
import { beginSessionSourceMutation, SessionSourceMutationActiveError } from "./source-mutation-activity";
import { withSessionCaptureMaintenanceLock } from "./maintenance-lock";
import { invalidateClassificationMigrationSource } from "./classification-migration";
import { withDatabaseWrite } from "@raceiq/db/write-coordination";
import { raceStrategyRuntime, type StrategyRebuildPort } from "../telemetry/race-strategy-ports";
import type { LapDetectorCallbacks } from "@raceiq/game-sdk/lap-detection/types";
import { cacheDelete } from "../db/telemetry-replay-storage";
import type { StrategyHistoryUpdatedMessage } from "@raceiq/shared/racing/live/strategy";
import { detectCaptureLaps } from "./capture-lap-detection";
import { rebuildLapFiles } from "./recording-pass";
import { restoreUnpublishedSessionLaps } from "./direct-capture-repair";
import { awaitSessionCaptureClosed } from "./direct-recorder";
import { getSessionResult } from "@raceiq/db/session-result-queries";
import { RACE_RESULT_PROCESSOR_ID } from "../race-results/processor";
import type { Transaction } from "@libsql/client";

export interface ReprocessResult {
  sessionId: number;
  lapsDetected: number;
  lapsUpdated: number;
  strategy: "in-place" | "replace";
}

export class SessionRawFileMissingError extends Error {
  constructor(sessionId: number, rawFile?: string) {
    super(
      rawFile
        ? `Session ${sessionId} raw file not found: ${rawFile}`
        : `Session ${sessionId} has no raw file to reprocess`,
    );
    this.name = "SessionRawFileMissingError";
  }
}

export class SessionRecordingActiveError extends Error {
  constructor(sessionId: number) {
    super(`Session ${sessionId} is still recording; reprocess after the recording ends`);
    this.name = "SessionRecordingActiveError";
  }
}

export class SessionNotFoundError extends Error {
  constructor(sessionId: number) {
    super(`Session ${sessionId} not found`);
    this.name = "SessionNotFoundError";
  }
}

export class RecordingIncompleteError extends Error {
  constructor(sessionId: number, firstMissingLap: number, savedLaps: number) {
    super(`Session ${sessionId} recording ends before lap ${firstMissingLap}; preserving ${savedLaps} saved lap(s)`);
    this.name = "RecordingIncompleteError";
  }
}

type ReprocessSession = Pick<typeof sessions.$inferSelect,
  "rawFile" | "source" | "gameId" | "carId" | "trackId" | "ownership" | "createdAt" | "lapDetectorVersion" | "captureFormatVersion"
  | "originalActivityId" | "originalSourceRevision" | "nativeCaptureOrigin" | "ownerUserId"
>;

type OriginalCapture = NonNullable<Awaited<ReturnType<typeof loadFullOriginalPortableCapture>>>;
type OriginalCaptureWindow = OriginalCapture["sourceWindows"] extends ReadonlyMap<string, infer Window> ? Window : never;

interface OriginalReprocessSource {
  capture: OriginalCapture;
  /** Original laps already recorded in the retained ledger; a deleted one must not be resurrected. */
  publishedGuids: ReadonlySet<string>;
}

interface ReprocessContext {
  sessionId: number;
  session: ReprocessSession;
  gameId: GameId;
  serverGame: ServerGameAdapter;
  source: SessionCaptureSource;
  ibt: boolean;
  loaded: LoadedSessionSource | null;
  existingLaps: SessionReprocessLap[];
  original: OriginalReprocessSource | null;
}

type FrameInterval = (offset: number | null, count: number) => [number, number] | null;

interface ReplayRuntime {
  capturingDb: CapturingDbAdapter;
  strategyRebuild: StrategyRebuildPort;
  callbacks: LapDetectorCallbacks;
  accumulator: RaceSourceAccumulator;
  frameOrdinals: Map<number, number>;
  lastFrameOffset: number | null;
  observePacket: (packet: TelemetryPacket) => void;
}

interface ReprocessReplay {
  capturingDb: CapturingDbAdapter;
  strategyRebuild: StrategyRebuildPort;
  accumulator: RaceSourceAccumulator;
  packetCount: number;
  detectorId: string;
  packetIdentity: { carId: string; trackId: string } | null;
  suspensionIdle: SuspensionIdle | null;
  frameOrdinals: Map<number, number>;
  /** Null for imported packet sources, which are never cut short by a crash. */
  lastFrameOffset: number | null;
}

interface PersistReprocessInput {
  sessionId: number;
  session: ReprocessSession;
  gameId: GameId;
  carId: string;
  trackId: string;
  identityChanged: boolean;
  ibt: boolean;
  frameOrdinals: ReadonlyMap<number, number>;
  versionIdentity: TelemetryVersionIdentity;
  detectedLaps: readonly CapturedLap[];
  existingLaps: readonly SessionReprocessLap[];
  capturingDb: CapturingDbAdapter;
  strategyRebuild: StrategyRebuildPort;
  detectorId: string;
  preserveCurrentStrategy?: boolean;
  original: OriginalReprocessSource | null;
  originalGuidByDetectedLap: ReadonlyMap<CapturedLap, string>;
}

interface ReprocessSessionOptions {
  preserveCurrentStrategy?: boolean;
}

/** Only published chunks are replayable, so an open recording would silently lose its newest laps. */
async function requireClosedCapture(sessionId: number): Promise<void> {
  if (!await awaitSessionCaptureClosed(sessionId)) throw new SessionRecordingActiveError(sessionId);
}

/**
 * Replay a session's raw .bin file through the current lap detector.
 * Updates lap frame indexes and metadata in the DB.
 */
export async function reprocessSession(sessionId: number, options: ReprocessSessionOptions = {}): Promise<ReprocessResult> {
  await requireClosedCapture(sessionId);
  let releaseActivity: (() => void) | null = null;
  let token: string | null = null;
  try {
    const { claim, result } = await withSessionCaptureMaintenanceLock(async () => {
      // Queued maintenance ahead of this reprocess must not observe it as an active mutation.
      releaseActivity = beginSessionSourceMutation(sessionId);
      const observed = await readOnlineRecordingSource(sessionId);
      if (!observed) throw new SessionNotFoundError(sessionId);
      await restoreUnpublishedSessionLaps(sessionId);
      const ctx = await loadReprocessSession(sessionId);
      const claim = await claimOnlineRecordingSourceReprocess(sessionId, observed.generation, false);
      if (!claim) throw new SessionSourceMutationActiveError(sessionId);
      token = claim.token;
      const result = await reprocessLoadedSession(await withOriginalSource(ctx), false, options);
      await rebuildLapFiles(sessionId).catch((error) => {
        console.error(`[Reprocess] Session ${sessionId} has no lap files until the next recording pass:`, error);
      });
      return { claim, result };
    });
    const row = await readDb.select({ rawFile: sessions.rawFile }).from(sessions).where(eq(sessions.id, sessionId)).get();
    if (!row?.rawFile?.toLowerCase().endsWith(".ibt")) await enqueueSessionCaptureSplit(sessionId);
    if (!await completeOnlineRecordingSourceReprocess(sessionId, claim.token, claim.generation)) {
      throw new Error(`Recording source ${sessionId} changed during reprocessing`);
    }
    return result;
  } catch (error) {
    if (token) await releaseOnlineRecordingSourceReprocess(sessionId, token);
    throw error;
  } finally {
    (releaseActivity as (() => void) | null)?.();
  }
}

/** Reconstruct missing strategy evidence without updating or redetecting stored laps. */
export async function backfillSessionStrategy(sessionId: number): Promise<ReprocessResult | null> {
  await requireClosedCapture(sessionId);
  return withSessionCaptureMaintenanceLock(async () => {
    if (!await raceStrategyRuntime().needsBackfill(sessionId)) return null;
    await restoreUnpublishedSessionLaps(sessionId);
    return reprocessLoadedSession(await loadReprocessSession(sessionId), true);
  });
}

async function loadReprocessSession(sessionId: number): Promise<ReprocessContext> {
  const sessionRows = await readDb.select({
    rawFile: sessions.rawFile, source: sessions.source, gameId: sessions.gameId,
    carId: sessions.carId, trackId: sessions.trackId, ownership: sessions.ownership,
    createdAt: sessions.createdAt, lapDetectorVersion: sessions.lapDetectorVersion,
    captureFormatVersion: sessions.captureFormatVersion, originalActivityId: sessions.originalActivityId,
    originalSourceRevision: sessions.originalSourceRevision, nativeCaptureOrigin: sessions.nativeCaptureOrigin,
    ownerUserId: sessions.ownerUserId,
  }).from(sessions).where(eq(sessions.id, sessionId)).all();
  const liveCapture = await readDb.select({ status: liveCaptures.status }).from(liveCaptures).where(eq(liveCaptures.sessionId, sessionId)).get();
  if (liveCapture && ["recording", "finalizing", "recovering"].includes(liveCapture.status)) {
    throw new SessionRecordingActiveError(sessionId);
  }
  const session = sessionRows[0];
  if (!session) throw new SessionNotFoundError(sessionId);
  if (session.source === "cloud-import") throw new Error("Cloud-imported laps use committed processing metadata and cannot be reprocessed");
  if (!session.rawFile) throw new SessionRawFileMissingError(sessionId);
  if (!(await Bun.file(session.rawFile).exists())) throw new SessionRawFileMissingError(sessionId, session.rawFile);

  const gameId = session.gameId as GameId;
  const serverGame = getServerGame(gameId);
  const source: SessionCaptureSource = {
    rawFile: session.rawFile, source: session.source, gameId,
    carId: session.carId, trackId: session.trackId, captureFormatVersion: session.captureFormatVersion,
  };
  const ibt = session.rawFile.toLowerCase().endsWith(".ibt");
  const loaded = session.rawFile.endsWith(".motec.zip") ? await loadSessionSource(source) : null;
  const existingLaps = await getLapsForSession(sessionId);
  return { sessionId, session: session as ReprocessSession, gameId, serverGame, source, ibt, loaded, existingLaps, original: null };
}

async function publishedOriginalGuids(sessionId: number, session: ReprocessSession, capture: OriginalCapture): Promise<Set<string>> {
  const published = new Set<string>();
  if (!session.originalActivityId) return published;
  const ledgerRows = await readDb.select({
    lapGuid: originalActivitySourceLaps.lapGuid, ownerUserId: originalActivitySourceLaps.ownerUserId,
    sourceRevision: originalActivitySourceLaps.sourceRevision,
  }).from(originalActivitySourceLaps).where(eq(originalActivitySourceLaps.originalActivityId, session.originalActivityId)).all();
  for (const row of ledgerRows) {
    if (row.ownerUserId !== session.ownerUserId || row.sourceRevision !== session.originalSourceRevision) {
      throw new Error(`Session ${sessionId} original lap GUID ledger conflicts with retained owner or source revision`);
    }
    published.add(row.lapGuid.toLowerCase());
  }
  for (const guid of published) {
    if (!capture.sourceWindows.has(guid)) throw new Error(`Session ${sessionId} retained original GUID ${guid} has no authoritative source window`);
  }
  return published;
}

async function hasPublishedOriginalSource(originalActivityId: string | null): Promise<boolean> {
  if (!originalActivityId) return false;
  const lap = await readDb.select({ lapGuid: originalActivitySourceLaps.lapGuid }).from(originalActivitySourceLaps)
    .where(and(eq(originalActivitySourceLaps.originalActivityId, originalActivityId), isNotNull(originalActivitySourceLaps.sourceRevision)))
    .limit(1).get();
  return lap !== undefined;
}

/** Original recordings replay their complete retained source, so every lap keeps its published GUID. */
async function withOriginalSource(ctx: ReprocessContext): Promise<ReprocessContext> {
  const { sessionId, session } = ctx;
  if (!session.nativeCaptureOrigin && session.originalActivityId === null && session.originalSourceRevision === null) return ctx;
  const capture = await loadFullOriginalPortableCapture(sessionId, { forReprocess: true });
  if (!capture) {
    // Interrupted recordings never bind a source revision, so no published original depends on their windows.
    if (session.nativeCaptureOrigin && session.originalSourceRevision === null
      && !(await hasPublishedOriginalSource(session.originalActivityId))) return ctx;
    throw new Error(`Session ${sessionId} cannot be reprocessed safely: authoritative original lapGuid-to-owned-frame-window map or matching source proof is unavailable`);
  }
  const publishedGuids = await publishedOriginalGuids(sessionId, session, capture);
  const existingLaps = ctx.existingLaps.map((lap) => {
    if (!lap.lapGuid) throw new Error(`Session ${sessionId} original lap ${lap.id} has no canonical lap GUID`);
    const window = capture.sourceWindows.get(lap.lapGuid.toLowerCase());
    if (!window) throw new Error(`Session ${sessionId} original lap ${lap.id} has no authoritative source window`);
    return { ...lap, rawByteOffset: window.rawByteOffset, rawFrameCount: window.rawFrameCount };
  });
  return { ...ctx, source: { ...ctx.source, buffer: capture.bytes }, existingLaps, original: { capture, publishedGuids } };
}

function assertCompleteReplay(
  sessionId: number,
  original: OriginalReprocessSource,
  localGuids: ReadonlySet<string>,
  matchedGuids: ReadonlySet<string>,
): void {
  for (const guid of localGuids) {
    if (!matchedGuids.has(guid)) throw new Error(`Session ${sessionId} replay omitted surviving original lap GUID ${guid}`);
  }
  for (const guid of original.capture.sourceWindows.keys()) {
    if (!original.publishedGuids.has(guid) && !matchedGuids.has(guid)) {
      throw new Error(`Session ${sessionId} replay omitted uncommitted original artifact GUID ${guid}`);
    }
  }
}

function mapOriginalLaps(
  sessionId: number,
  original: OriginalReprocessSource,
  existingLaps: readonly SessionReprocessLap[],
  detectedLaps: readonly CapturedLap[],
  frameInterval: FrameInterval,
): Map<CapturedLap, string> {
  const localGuids = new Set(existingLaps.flatMap((lap) => lap.lapGuid ? [lap.lapGuid.toLowerCase()] : []));
  const matchedGuids = new Set<string>();
  const sourceWindows = [...original.capture.sourceWindows].map(([guid, window]) => ({
    guid, window: frameInterval(window.rawByteOffset, window.ownedFrameCount ?? window.rawFrameCount),
  }));
  const guidByLap = new Map<CapturedLap, string>();
  for (const detected of detectedLaps) {
    if (detected.rawByteOffset === null) throw new Error(`Session ${sessionId} replay produced a lap without an original source offset`);
    const detectedWindow = frameInterval(detected.rawByteOffset, detected.rawFrameCount);
    if (!detectedWindow) throw new Error(`Session ${sessionId} replay lap has no authoritative source frame interval`);
    const matches = sourceWindows.filter(({ window }) => window !== null && overlaps(detectedWindow, window));
    if (matches.length !== 1) throw new Error(`Session ${sessionId} replay lap does not map uniquely to an original lap GUID window`);
    const guid = matches[0]!.guid;
    if (matchedGuids.has(guid)) throw new Error(`Session ${sessionId} replay mapped multiple laps to original GUID ${guid}`);
    matchedGuids.add(guid);
    if (original.publishedGuids.has(guid) && !localGuids.has(guid)) continue;
    guidByLap.set(detected, guid);
  }
  assertCompleteReplay(sessionId, original, localGuids, matchedGuids);
  return guidByLap;
}

async function replayImportedSource(ctx: ReprocessContext, runtime: ReplayRuntime): Promise<string> {
  const detector = ctx.serverGame.createLapDetector({ db: runtime.capturingDb, bypassPacketRateFilter: true, callbacks: runtime.callbacks, logger });
  let index = 0;
  for await (const packet of iterateImportedPackets(ctx.source)) {
    runtime.strategyRebuild.ensure(packet);
    runtime.observePacket(packet);
    await detector.feed(packet, index++);
    runtime.strategyRebuild.observe(packet);
  }
  await detector.flushIncompleteLap?.();
  return detector.detectorId;
}

async function replayLoadedPackets(ctx: ReprocessContext, loaded: Extract<LoadedSessionSource, { kind: "packets" }>, runtime: ReplayRuntime): Promise<string> {
  const detector = ctx.serverGame.createLapDetector({ db: runtime.capturingDb, bypassPacketRateFilter: true, callbacks: runtime.callbacks, logger });
  for (let index = 0; index < loaded.packets.length; index++) {
    const packet = loaded.packets[index]!;
    const offset = loaded.offsetEncoding === "packet-index" ? index : packetIndexToLegacyMotecOffset(ctx.gameId, index);
    runtime.frameOrdinals.set(offset, index);
    runtime.strategyRebuild.ensure(packet);
    runtime.observePacket(packet);
    await detector.feed(packet, index);
    runtime.strategyRebuild.observe(packet);
  }
  await detector.flushIncompleteLap?.();
  return detector.detectorId;
}

async function replayCanonicalSource(ctx: ReprocessContext, runtime: ReplayRuntime): Promise<string> {
  const result = await detectCaptureLaps(ctx.source, ctx.serverGame, runtime.capturingDb, {
    callbacks: runtime.callbacks,
    observer: runtime.strategyRebuild,
    replayCompletionTail: true,
    onFrame: (offset, ordinal) => {
      runtime.frameOrdinals.set(offset, ordinal);
      runtime.lastFrameOffset = offset;
    },
    onOwnedPacket: runtime.observePacket,
  });
  return result!.detectorId;
}

async function replaySessionSource(ctx: ReprocessContext): Promise<ReprocessReplay> {
  const capturingDb = new CapturingDbAdapter();
  const createdAt = new Date(/[zZ]|[+-]\d\d:\d\d$/.test(ctx.session.createdAt) ? ctx.session.createdAt : `${ctx.session.createdAt}Z`).toISOString();
  const strategyRebuild = raceStrategyRuntime().createRebuild(
    ctx.sessionId,
    ctx.session.ownership === "mine" ? "local-player" : `unidentified-source:${ctx.sessionId}`,
    createdAt,
  );
  const callbacks: LapDetectorCallbacks = {
    onLapComplete: (event) => strategyRebuild.prepare(event),
    onLapSaved: (event) => strategyRebuild.saved(event, capturingDb.getCapturedLap(event.lapId)),
  };
  const accumulator = new RaceSourceAccumulator(ctx.gameId);
  let packetCount = 0;
  let packetIdentity: { carId: string; trackId: string } | null = null;
  const idleTracker = getServerGame(ctx.gameId).suspensionThresholds.calibrateFromIdle ? new SuspensionIdleTracker() : null;
  const frameOrdinals = new Map<number, number>();
  const observePacket = (packet: TelemetryPacket): void => {
    accumulator.add(packet);
    packetCount++;
    idleTracker?.observe(packet);
    if (!packetIdentity && packet.carId && packet.trackId) {
      packetIdentity = { carId: String(packet.carId), trackId: String(packet.trackId) };
    }
  };
  const runtime: ReplayRuntime = { capturingDb, strategyRebuild, callbacks, accumulator, frameOrdinals, lastFrameOffset: null, observePacket };
  let detectorId: string;
  if (ctx.ibt) detectorId = await replayImportedSource(ctx, runtime);
  else if (ctx.loaded?.kind === "packets") detectorId = await replayLoadedPackets(ctx, ctx.loaded, runtime);
  else detectorId = await replayCanonicalSource(ctx, runtime);
  return { capturingDb, strategyRebuild, accumulator, packetCount, detectorId, packetIdentity, suspensionIdle: idleTracker?.idle ?? null, frameOrdinals, lastFrameOffset: runtime.lastFrameOffset };
}

/** The first saved lap that starts after the last recorded frame, which only happens when the recording was cut short. */
function firstLapBeyondRecording(existingLaps: readonly SessionReprocessLap[], lastFrameOffset: number | null): SessionReprocessLap | undefined {
  if (lastFrameOffset === null) return undefined;
  return existingLaps
    .filter((lap) => lap.rawByteOffset !== null && lap.rawByteOffset > lastFrameOffset)
    .sort((a, b) => a.rawByteOffset! - b.rawByteOffset!)[0];
}

/** Marks the session as replayed so startup does not retry it, without replacing a result derived from the whole recording. */
async function recordIncompleteReplay(ctx: ReprocessContext, replay: ReprocessReplay, versionIdentity: TelemetryVersionIdentity): Promise<void> {
  if (replay.suspensionIdle) await saveSessionSuspensionIdle(ctx.sessionId, replay.suspensionIdle, { onlyIfMissing: true });
  await updateSessionRawFile(ctx.sessionId, ctx.session.rawFile!, replay.detectorId, versionIdentity);
  const result = await getSessionResult(ctx.sessionId, ctx.gameId);
  if (result?.processorVersion === RACE_RESULT_PROCESSOR_ID) return;
  await publishSessionResult(ctx.sessionId, ctx.gameId, replay.accumulator, replay.packetCount, ["recording-incomplete"]);
}

function resolveReprocessIdentity(session: ReprocessSession, detectedSession: { carId?: string | null; trackId?: string | null } | null) {
  const identityChanged = Boolean(detectedSession &&
    ((detectedSession.carId && detectedSession.carId !== session.carId) ||
      (detectedSession.trackId && detectedSession.trackId !== session.trackId)));
  return { identityChanged, carId: detectedSession?.carId || session.carId, trackId: detectedSession?.trackId || session.trackId };
}

function createFrameInterval(ibt: boolean, frameOrdinals: ReadonlyMap<number, number>): FrameInterval {
  return (offset, count) => {
    if (offset == null || count <= 0) return null;
    const start = ibt ? offset : frameOrdinals.get(offset);
    return start == null ? null : [start, start + count];
  };
}

function overlaps(a: [number, number], b: [number, number]): boolean {
  return a[0] < b[1] && b[0] < a[1];
}

function sharedFrames(a: [number, number], b: [number, number]): number {
  return Math.min(a[1], b[1]) - Math.max(a[0], b[0]);
}

function findMatchingLap(detected: CapturedLap, candidatesLaps: readonly SessionReprocessLap[], frameInterval: FrameInterval): SessionReprocessLap | undefined {
  const detectedWindow = frameInterval(detected.rawByteOffset, detected.rawFrameCount);
  if (!detectedWindow) return undefined;
  const candidates = candidatesLaps
    .map((lap) => ({ lap, window: frameInterval(lap.rawByteOffset, lap.rawFrameCount ?? 0) }))
    .filter((candidate): candidate is { lap: SessionReprocessLap; window: [number, number] } =>
      candidate.window != null && overlaps(detectedWindow, candidate.window))
    .sort((a, b) => sharedFrames(detectedWindow, b.window) - sharedFrames(detectedWindow, a.window));
  return candidates[0]?.lap;
}

function sourceWindowFields(sourceWindow: OriginalCaptureWindow | undefined): Pick<ReprocessLapReplacement, "captureChunkId" | "sourceFrameStart" | "sourceFrameCount"> {
  if (!sourceWindow) return {};
  return {
    ...(sourceWindow.captureChunkId ? { captureChunkId: sourceWindow.captureChunkId } : {}),
    ...(sourceWindow.sourceFrameStart !== undefined ? { sourceFrameStart: sourceWindow.sourceFrameStart } : {}),
    ...(sourceWindow.sourceFrameCount !== undefined ? { sourceFrameCount: sourceWindow.sourceFrameCount } : {}),
  };
}

function buildReplacement(
  detected: CapturedLap,
  preserved: SessionReprocessLap | undefined,
  versionIdentity: TelemetryVersionIdentity,
  metricsByCapturedLap: ReadonlyMap<number, LapMetricsValues>,
  runsByCapturedLap: ReadonlyMap<number, { map: string; routeId: string; splitsMs: (number | null)[] }>,
  originalGuid: string | null,
  sourceWindow: OriginalCaptureWindow | undefined,
): ReprocessLapReplacement {
  return {
    lapId: preserved?.id ?? null,
    lapNumber: detected.lapNumber,
    lapTime: detected.lapTime,
    isValid: detected.isValid,
    isFavorite: preserved?.isFavorite ?? false,
    rawByteOffset: detected.rawByteOffset,
    rawFrameCount: detected.rawFrameCount,
    tuneId: preserved?.tuneId ?? null,
    notes: preserved?.notes ?? null,
    invalidReason: detected.invalidReason,
    sectors: detected.sectors ? [...detected.sectors] : null,
    nativeSectors: detected.nativeSectors ?? null,
    classification: detected.classification,
    lapGuid: originalGuid,
    ...sourceWindowFields(sourceWindow),
    sourceFinishedAt: preserved?.sourceFinishedAt ?? null,
    versionIdentity,
    metrics: detected.id === undefined ? undefined : metricsByCapturedLap.get(detected.id),
    timeAttackRun: detected.id === undefined ? null : runsByCapturedLap.get(detected.id) ?? null,
  };
}

function overlappingReplacements(orphanWindow: [number, number], replacements: ReprocessLapReplacement[], frameInterval: FrameInterval): ReprocessLapReplacement[] {
  return replacements.filter((replacement) => {
    const window = frameInterval(replacement.rawByteOffset, replacement.rawFrameCount);
    return window != null && overlaps(orphanWindow, window);
  });
}

function closestReplacement(orphanWindow: [number, number], overlapping: ReprocessLapReplacement[], frameInterval: FrameInterval): ReprocessLapReplacement {
  const shared = (replacement: ReprocessLapReplacement) =>
    sharedFrames(orphanWindow, frameInterval(replacement.rawByteOffset, replacement.rawFrameCount)!);
  return overlapping.reduce((best, candidate) => shared(candidate) > shared(best) ? candidate : best);
}

function carryOrphanMetadata(target: ReprocessLapReplacement, orphan: SessionReprocessLap): void {
  const notes = orphan.notes;
  if (notes?.trim()) target.notes = target.notes?.trim() ? `${target.notes}\n\n${notes}` : notes;
  if (orphan.isFavorite) target.isFavorite = true;
  if (target.tuneId == null && orphan.tuneId != null) target.tuneId = orphan.tuneId;
}

function propagateOrphanMetadata(available: SessionReprocessLap[], replacements: ReprocessLapReplacement[], frameInterval: FrameInterval) {
  const unplacedNotes: string[] = [];
  const carriedOntoPreserved = new Set<ReprocessLapReplacement>();
  for (const orphan of available) {
    if (!(orphan.notes?.trim() || orphan.isFavorite || orphan.tuneId != null)) continue;
    const orphanWindow = frameInterval(orphan.rawByteOffset, orphan.rawFrameCount ?? 0);
    const overlapping = orphanWindow == null ? [] : overlappingReplacements(orphanWindow, replacements, frameInterval);
    if (overlapping.length === 0) {
      if (orphan.notes?.trim()) unplacedNotes.push(`Lap ${orphan.lapNumber}: ${orphan.notes}`);
      continue;
    }
    const target = closestReplacement(orphanWindow!, overlapping, frameInterval);
    carryOrphanMetadata(target, orphan);
    if (target.lapId !== null) carriedOntoPreserved.add(target);
  }
  return { carriedOntoPreserved, unplacedNotes };
}

async function appendUnplacedNotes(transaction: Transaction, sessionId: number, unplacedNotes: readonly string[]): Promise<void> {
  if (unplacedNotes.length === 0) return;
  const current = await executeTransactionStatement(transaction,
    db.select({ notes: sessions.notes }).from(sessions).where(eq(sessions.id, sessionId)));
  const currentNotes = current.rows[0]?.notes == null ? "" : String(current.rows[0].notes);
  const addition = unplacedNotes.join("\n\n");
  await executeTransactionStatement(transaction,
    db.update(sessions)
      .set({ notes: currentNotes.trim() ? `${currentNotes}\n\n${addition}` : addition })
      .where(eq(sessions.id, sessionId)));
}

async function persistCarriedMetadata(transaction: Transaction, carried: ReadonlySet<ReprocessLapReplacement>): Promise<void> {
  for (const target of carried) {
    await executeTransactionStatement(transaction,
      db.update(laps)
        .set({ notes: target.notes, isFavorite: target.isFavorite, tuneId: target.tuneId })
        .where(eq(laps.id, target.lapId!)));
  }
}

async function updateInPlaceLaps(
  input: PersistReprocessInput,
  transaction: Transaction,
  inPlaceMatches: readonly (SessionReprocessLap | undefined)[],
  metricsByCapturedLap: ReadonlyMap<number, LapMetricsValues>,
): Promise<{ lapsUpdated: number; afterCommit: Array<() => void> }> {
  let lapsUpdated = 0;
  const afterCommit: Array<() => void> = [];
  for (let index = 0; index < input.detectedLaps.length; index++) {
    const detected = input.detectedLaps[index]!;
    const existing = inPlaceMatches[index]!;
    const sectors = detected.sectors ? [...detected.sectors] : null;
    await updateLapRawIndex(
      existing.id, detected.rawByteOffset, detected.rawFrameCount, detected.lapTime, detected.isValid,
      detected.invalidReason, sectors, detected.classification, input.versionIdentity,
      detected.nativeSectors ?? null,
      detected.id === undefined ? undefined : metricsByCapturedLap.get(detected.id), transaction,
    );
    lapsUpdated++;
    afterCommit.push(() => cacheDelete(existing.id));
  }
  return { lapsUpdated, afterCommit };
}

function isInPlaceReprocess(
  input: PersistReprocessInput,
  inPlaceMatches: readonly (SessionReprocessLap | undefined)[],
  uniqueInPlaceMatches: boolean,
): boolean {
  return input.detectedLaps.length === input.existingLaps.length && uniqueInPlaceMatches &&
    inPlaceMatches.every((lap, index) => lap?.lapNumber === input.detectedLaps[index]!.lapNumber &&
      lap.rawByteOffset === input.detectedLaps[index]!.rawByteOffset &&
      lap.rawFrameCount === input.detectedLaps[index]!.rawFrameCount) &&
    !input.identityChanged && input.session.lapDetectorVersion !== null;
}

function preservesSourceArtifacts(original: OriginalReprocessSource | null): boolean {
  return original !== null && [...original.capture.sourceWindows.values()].some((window) => window.captureChunkId !== undefined);
}

async function replaceLaps(
  input: PersistReprocessInput,
  transaction: Transaction,
  frameInterval: FrameInterval,
  metricsByCapturedLap: ReadonlyMap<number, LapMetricsValues>,
): Promise<{ lapsUpdated: number; afterCommit: () => void }> {
  const available = [...input.existingLaps];
  const runsByCapturedLap = new Map(input.capturingDb.timeAttackRuns.map(
    ({ lapId, map, routeId, splitsMs }) => [lapId, { map, routeId, splitsMs }] as const,
  ));
  const replacements = input.detectedLaps.map((detected) => {
    const originalGuid = input.originalGuidByDetectedLap.get(detected) ?? null;
    const preserved = originalGuid
      ? available.find((lap) => lap.lapGuid?.toLowerCase() === originalGuid)
      : findMatchingLap(detected, available, frameInterval);
    if (preserved) {
      const index = available.findIndex((lap) => lap.id === preserved.id);
      if (index >= 0) available.splice(index, 1);
    }
    return buildReplacement(detected, preserved, input.versionIdentity, metricsByCapturedLap, runsByCapturedLap,
      originalGuid, originalGuid ? input.original?.capture.sourceWindows.get(originalGuid) : undefined);
  });
  // Offsets in the rebuilt recording differ from those the recorder saved, also for a lap that did not move.
  for (const { lapId, rawByteOffset, rawFrameCount } of replacements) {
    if (lapId === null || input.original?.capture.windows.get(lapId)?.rawByteOffset !== rawByteOffset) continue;
    await transaction.execute({
      sql: "UPDATE laps SET raw_byte_offset = ? WHERE id = ? AND raw_frame_count = ?", args: [rawByteOffset, lapId, rawFrameCount],
    });
  }
  const { carriedOntoPreserved, unplacedNotes } = propagateOrphanMetadata(available, replacements, frameInterval);
  await appendUnplacedNotes(transaction, input.sessionId, unplacedNotes);
  const afterCommit = await replaceLapsForSession(
    input.sessionId, replacements, input.identityChanged ? { carId: input.carId, trackId: input.trackId } : undefined, transaction,
    { preserveOriginalSourceArtifacts: preservesSourceArtifacts(input.original) },
  );
  await persistCarriedMetadata(transaction, carriedOntoPreserved);
  return { lapsUpdated: input.detectedLaps.length, afterCommit };
}

async function backfillStrategyOnly(params: {
  sessionId: number;
  gameId: GameId;
  session: ReprocessSession;
  identityChanged: boolean;
  strategyRebuild: StrategyRebuildPort;
}): Promise<void> {
  if (params.identityChanged) throw new Error(`Session ${params.sessionId} recording identity differs; preserving stored laps`);
  const changes = await withDatabaseWrite(async () => {
    const transaction = await client.transaction("write");
    try {
      const bindings = await transaction.execute({
        sql: "SELECT id, raw_byte_offset, raw_frame_count, lap_number FROM laps WHERE session_id = ?",
        args: [params.sessionId],
      });
      const changes = await params.strategyRebuild.activate(transaction,
        { gameId: params.gameId, carId: params.session.carId, trackId: params.session.trackId, ownership: params.session.ownership },
        bindings.rows);
      await transaction.commit();
      return changes;
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  });
  raceStrategyRuntime().publishHistory(changes);
}

async function persistReprocessedLaps(input: PersistReprocessInput): Promise<{
  strategy: "in-place" | "replace";
  lapsUpdated: number;
  afterCommit: Array<() => void>;
  historyChanges: StrategyHistoryUpdatedMessage[];
}> {
  const metricsByCapturedLap = new Map(input.capturingDb.lapMetrics.map(({ lapId, ...metrics }) => [lapId, metrics]));
  const frameInterval = createFrameInterval(input.ibt, input.frameOrdinals);
  const inPlaceMatches = input.detectedLaps.map((detected) => findMatchingLap(detected, input.existingLaps, frameInterval));
  const uniqueInPlaceMatches = new Set(inPlaceMatches.filter(Boolean).map((lap) => lap!.id)).size === inPlaceMatches.length;
  const inPlace = isInPlaceReprocess(input, inPlaceMatches, uniqueInPlaceMatches);
  const preserveStrategy = input.preserveCurrentStrategy === true
    && inPlace
    && !(await raceStrategyRuntime().needsBackfill(input.sessionId));
  const afterCommit: Array<() => void> = [];
  let lapsUpdated = 0;
  const historyChanges = await withDatabaseWrite(async () => {
    const transaction = await client.transaction("write");
    try {
      if (inPlace) {
        const updated = await updateInPlaceLaps(input, transaction, inPlaceMatches, metricsByCapturedLap);
        lapsUpdated = updated.lapsUpdated;
        afterCommit.push(...updated.afterCommit);
      } else {
        const replaced = await replaceLaps(input, transaction, frameInterval, metricsByCapturedLap);
        lapsUpdated = replaced.lapsUpdated;
        afterCommit.push(replaced.afterCommit);
      }
      await updateSessionRawFile(input.sessionId, input.session.rawFile!, input.detectorId, input.versionIdentity, transaction,
        { preserveCaptureArtifacts: preservesSourceArtifacts(input.original) });
      let changes: StrategyHistoryUpdatedMessage[] = [];
      if (!preserveStrategy) {
        const savedLaps = await transaction.execute({
          sql: "SELECT id, raw_byte_offset, raw_frame_count, lap_number FROM laps WHERE session_id = ?",
          args: [input.sessionId],
        });
        changes = await input.strategyRebuild.activate(transaction,
          { gameId: input.gameId, carId: input.carId, trackId: input.trackId, ownership: input.session.ownership },
          savedLaps.rows);
      }
      await transaction.commit();
      return changes;
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  });
  return { strategy: inPlace ? "in-place" : "replace", lapsUpdated, afterCommit, historyChanges };
}

async function reprocessLoadedSession(ctx: ReprocessContext, strategyOnly = false, options: ReprocessSessionOptions = {}): Promise<ReprocessResult> {
  const { sessionId } = ctx;
  const versionIdentity = currentTelemetryVersionIdentity(ctx.gameId);
  const replay = await replaySessionSource(ctx);
  const originalGuidByDetectedLap = ctx.original
    ? mapOriginalLaps(sessionId, ctx.original, ctx.existingLaps, replay.capturingDb.laps, createFrameInterval(ctx.ibt, replay.frameOrdinals))
    : new Map<CapturedLap, string>();
  const detectedLaps = ctx.original
    ? replay.capturingDb.laps.filter((lap) => originalGuidByDetectedLap.has(lap))
    : replay.capturingDb.laps;
  replay.strategyRebuild.finish();
  if (ctx.existingLaps.length > 0 && detectedLaps.length === 0) {
    // A session that already holds detected laps stays usable; record that the current pipeline replayed it so
    // startup reconciliation stops retrying. Never-detected sessions stay pending in case their capture is repaired.
    if (ctx.session.lapDetectorVersion !== null) {
      await updateSessionRawFile(sessionId, ctx.session.rawFile!, replay.detectorId, versionIdentity, undefined,
        { preserveCaptureArtifacts: preservesSourceArtifacts(ctx.original) });
      await publishSessionResult(sessionId, ctx.gameId, replay.accumulator, replay.packetCount);
    }
    throw new Error(`Session ${sessionId} replay detected no laps; preserving ${ctx.existingLaps.length} existing lap(s)`);
  }
  const missingLap = firstLapBeyondRecording(ctx.existingLaps, replay.lastFrameOffset);
  if (missingLap) {
    if (!strategyOnly) await recordIncompleteReplay(ctx, replay, versionIdentity);
    throw new RecordingIncompleteError(sessionId, missingLap.lapNumber, ctx.existingLaps.length);
  }
  const detectedSession = replay.capturingDb.sessions[0] ?? replay.packetIdentity;
  const identity = resolveReprocessIdentity(ctx.session, detectedSession);

  if (strategyOnly) {
    await backfillStrategyOnly({ sessionId, gameId: ctx.gameId, session: ctx.session, identityChanged: identity.identityChanged, strategyRebuild: replay.strategyRebuild });
    return { sessionId, lapsDetected: detectedLaps.length, lapsUpdated: 0, strategy: "in-place" };
  }

  if (replay.suspensionIdle) await saveSessionSuspensionIdle(sessionId, replay.suspensionIdle);
  const persisted = await persistReprocessedLaps({
    sessionId, session: ctx.session, gameId: ctx.gameId, carId: identity.carId, trackId: identity.trackId,
    identityChanged: identity.identityChanged, ibt: ctx.ibt, frameOrdinals: replay.frameOrdinals,
    versionIdentity, detectedLaps, existingLaps: ctx.existingLaps,
    capturingDb: replay.capturingDb, strategyRebuild: replay.strategyRebuild, detectorId: replay.detectorId,
    preserveCurrentStrategy: options.preserveCurrentStrategy,
    original: ctx.original, originalGuidByDetectedLap,
  });
  await invalidateClassificationMigrationSource(ctx.session.rawFile!);
  for (const publish of persisted.afterCommit) publish();
  raceStrategyRuntime().publishHistory(persisted.historyChanges);
  await publishSessionResult(sessionId, ctx.gameId, replay.accumulator, replay.packetCount);
  return { sessionId, lapsDetected: detectedLaps.length, lapsUpdated: persisted.lapsUpdated, strategy: persisted.strategy };
}
