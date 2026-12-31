import { randomUUID } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { stat } from "node:fs/promises";
import { storedFileHasDecodedLength } from "@raceiq/capture-formats/session/stored-file";
import { cacheDelete } from "./telemetry-replay-storage";
import { clearSessionCaptureCache, loadCaptureManifest } from "../session-capture/source-loader";
import type { DownsampleCaptureBundle } from "../session-capture/downsample-bundles";
import { and, eq, isNotNull, or, inArray, sql } from "drizzle-orm";
import { db, readDb } from "@raceiq/db";
import { laps, sessions, lapMetrics, lapAnalyses, compareAnalyses, lineSpreadCache, dashboardSummaryState, sessionCaptureSplitJobs, liveCaptures, liveCaptureMembers, lapGuidReconciliation, originalActivitySourceLaps, timeAttackRuns } from "@raceiq/db/schema";
import type { RecordingFrequencyHz } from "@raceiq/shared/platform/runtime/recording-frequency";
import type { TelemetryVersionIdentity } from "@raceiq/shared/telemetry/version";
import type { Transaction } from "@libsql/client";
import { executeTransactionStatement } from "@raceiq/db/transaction-statements";
import { withDatabaseWrite } from "@raceiq/db/write-coordination";
import type { LapClassification } from "@raceiq/shared/racing/lap-classification";
import type { AnalysisStaleReason } from "@raceiq/shared/racing/laps/lap-reprocess";

const LAP_REDETECTED: AnalysisStaleReason = "lap-redetected";

const sameSectors = (a: readonly number[] | null, b: readonly number[] | null) =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const storedSectors = (value: unknown): number[] | null =>
  value == null ? null : JSON.parse(String(value)) as number[] | null;

async function markAnalysesStale(transaction: Transaction, ids: readonly number[]) {
  if (ids.length === 0) return;
  await executeTransactionStatement(transaction, db.update(lapAnalyses).set({ staleReason: LAP_REDETECTED }).where(inArray(lapAnalyses.lapId, ids)));
  await executeTransactionStatement(transaction, db.update(compareAnalyses).set({ staleReason: LAP_REDETECTED })
    .where(or(inArray(compareAnalyses.lapAId, ids), inArray(compareAnalyses.lapBId, ids))));
}

type DownsampleLapIndex = {
  lapId: number;
  expectedRawByteOffset: number;
  expectedRawFrameCount: number;
};
type DownsampleLapRewrite = DownsampleLapIndex & { rawByteOffset: number; rawFrameCount: number };

async function validateDownsampleReferences(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  oldRawFile: string,
  sessionIds: number[],
  expectedIndexes: readonly DownsampleLapIndex[],
): Promise<{ sessionIds: number[]; lapRows: Array<{ id: number; sessionId: number; rawByteOffset: number | null; rawFrameCount: number | null; isFavorite: boolean; experimentId: number | null }> }> {
  const resolvedOldPath = resolve(oldRawFile);
  const allSessions = await tx.select({
    id: sessions.id, rawFile: sessions.rawFile, isFavorite: sessions.isFavorite,
  }).from(sessions).where(isNotNull(sessions.rawFile)).all();
  const references = allSessions.filter((row) => row.rawFile !== null && resolve(row.rawFile) === resolvedOldPath);
  const actualIds = references.map(({ id }) => id).sort((a, b) => a - b);
  const requestedIds = [...sessionIds].sort((a, b) => a - b);
  if (actualIds.length === 0 || new Set(requestedIds).size !== requestedIds.length || actualIds.length !== requestedIds.length ||
      actualIds.some((id, index) => id !== requestedIds[index])) {
    throw new Error("Downsample publication references changed");
  }
  const lapRows = await tx.select({
    id: laps.id, sessionId: laps.sessionId, rawByteOffset: laps.rawByteOffset,
    rawFrameCount: laps.rawFrameCount, isFavorite: laps.isFavorite, experimentId: laps.experimentId,
  }).from(laps).where(inArray(laps.sessionId, actualIds)).all();
  if (references.some(({ isFavorite }) => isFavorite) || lapRows.some(({ isFavorite }) => isFavorite)) {
    throw new Error("Downsample publication includes favorite recording");
  }
  const indexedRows = lapRows.filter((row) => row.rawByteOffset !== null);
  if (indexedRows.some((row) => row.rawFrameCount === null || !Number.isSafeInteger(row.rawByteOffset) ||
      !Number.isSafeInteger(row.rawFrameCount) || row.rawByteOffset! < 0 || row.rawFrameCount! <= 0)) {
    throw new Error("Downsample publication found invalid lap index");
  }
  const actualIndexes = indexedRows.map((row) => [row.id, row.rawByteOffset!, row.rawFrameCount!]).sort((a, b) => a[0]! - b[0]!);
  const wantedIndexes = expectedIndexes.map((row) => [row.lapId, row.expectedRawByteOffset, row.expectedRawFrameCount]).sort((a, b) => a[0]! - b[0]!);
  if (expectedIndexes.some((row) => !Number.isSafeInteger(row.expectedRawByteOffset) || row.expectedRawByteOffset < 0 ||
      !Number.isSafeInteger(row.expectedRawFrameCount) || row.expectedRawFrameCount <= 0) ||
      new Set(wantedIndexes.map(([id]) => id)).size !== wantedIndexes.length ||
      actualIndexes.length !== wantedIndexes.length ||
      actualIndexes.some((row, index) => row.some((value, column) => value !== wantedIndexes[index]![column]))) {
    throw new Error("Downsample publication lap indexes changed");
  }
  return { sessionIds: actualIds, lapRows };
}

export async function commitSessionDownsample(input: {
  oldRawFile: string;
  newRawFile: string;
  sessionIds: number[];
  targetHz: RecordingFrequencyHz;
  lapIndexes: ReadonlyArray<DownsampleLapRewrite>;
  captureBundles?: readonly DownsampleCaptureBundle[];
}): Promise<void> {
  const bundles = input.captureBundles ?? [];
  if (new Set(bundles.map((bundle) => bundle.sessionId)).size !== bundles.length) {
    throw new Error("Downsample publication includes duplicate bundles");
  }
  for (const bundle of bundles) {
    const persisted = await loadCaptureManifest(bundle.manifestPath);
    if (persisted.version !== 3 || JSON.stringify(persisted) !== JSON.stringify(bundle.manifest)) {
      throw new Error("Downsample publication manifest changed");
    }
    for (const chunk of persisted.chunks) {
      const path = join(dirname(bundle.manifestPath), chunk.path);
      if (!(await stat(path)).isFile() || !await storedFileHasDecodedLength(path, chunk.byteLength)) throw new Error("Downsample publication chunk changed");
    }
  }
  await withDatabaseWrite(() => db.transaction(async (tx) => {
    const checked = await validateDownsampleReferences(tx, input.oldRawFile, input.sessionIds, input.lapIndexes);
    const rewriteById = new Map(input.lapIndexes.map((index) => [index.lapId, index]));
    if (rewriteById.size !== input.lapIndexes.length ||
        checked.lapRows.some((row) => (row.rawByteOffset !== null) !== rewriteById.has(row.id)) ||
        input.lapIndexes.some((index) => !Number.isSafeInteger(index.rawByteOffset) || index.rawByteOffset < 0 ||
          !Number.isSafeInteger(index.rawFrameCount) || index.rawFrameCount <= 0)) {
      throw new Error("Downsample publication lap set changed");
    }
    const newResolvedPath = resolve(input.newRawFile);
    const allPaths = await tx.select({ id: sessions.id, rawFile: sessions.rawFile }).from(sessions).where(isNotNull(sessions.rawFile)).all();
    if (allPaths.some(({ id, rawFile }) => rawFile !== null && resolve(rawFile) === newResolvedPath &&
        !checked.sessionIds.includes(id)) || resolve(input.oldRawFile) === newResolvedPath) {
      throw new Error("Downsample publication target conflicts");
    }
    const bundleBySession = new Map(bundles.map((bundle) => [bundle.sessionId, bundle]));
    if (bundles.some((bundle) => !checked.sessionIds.includes(bundle.sessionId))) {
      throw new Error("Downsample publication bundle session changed");
    }
    for (const id of checked.sessionIds) {
      const current = await tx.select().from(sessions).where(eq(sessions.id, id)).get();
      const currentLaps = await tx.select().from(laps).where(eq(laps.sessionId, id)).all();
      const bundle = bundleBySession.get(id);
      if (!bundle) {
        if (current?.captureLayoutVersion != null || current?.captureManifestFile || current?.captureArchiveFile || currentLaps.some((lap) => lap.captureChunkId !== null)) {
          throw new Error("Downsample publication requires rewritten replay bundle");
        }
        continue;
      }
      if (!current || current.captureManifestFile !== bundle.expectedManifestFile ||
          current.captureArchiveFile !== bundle.expectedArchiveFile || current.captureLayoutVersion !== bundle.expectedLayoutVersion ||
          current.gameId !== bundle.manifest.gameId) {
        throw new Error("Downsample publication bundle references changed");
      }
      const expectedLaps = new Map(bundle.expectedLaps.map((lap) => [lap.id, lap]));
      const chunks = bundle.manifest.chunks.filter((chunk) => chunk.lapId !== undefined);
      const chunksByLap = new Map(chunks.map((chunk) => [Number(chunk.lapId), chunk]));
      if (expectedLaps.size !== currentLaps.length || chunks.length !== currentLaps.length || chunksByLap.size !== chunks.length) {
        throw new Error("Downsample publication bundle lap set changed");
      }
      for (const lap of currentLaps) {
        const expected = expectedLaps.get(lap.id);
        const chunk = chunksByLap.get(lap.id);
        if (!expected || expected.captureChunkId !== lap.captureChunkId ||
            expected.sourceFrameStart !== lap.sourceFrameStart || expected.sourceFrameCount !== lap.sourceFrameCount ||
            !chunk || chunk.ownedFrameByteOffset === undefined || chunk.ownedFrameCount === undefined) {
          throw new Error("Downsample publication bundle lap references changed");
        }
        await tx.update(laps).set({
          captureChunkId: chunk.id, sourceFrameStart: null, sourceFrameCount: chunk.ownedFrameCount,
        }).where(eq(laps.id, lap.id));
      }
      await tx.update(sessions).set({
        captureLayoutVersion: 1, captureManifestFile: bundle.manifestPath, captureArchiveFile: null,
      }).where(eq(sessions.id, id));
    }
    await tx.delete(sessionCaptureSplitJobs).where(inArray(sessionCaptureSplitJobs.sessionId, checked.sessionIds));
    for (const id of checked.sessionIds) {
      await tx.update(sessions).set({
        rawFile: input.newRawFile,
        downsampledFrequencyHz: sql`CASE WHEN ${sessions.downsampledFrequencyHz} IS NULL OR ${sessions.downsampledFrequencyHz} > ${input.targetHz} THEN ${input.targetHz} ELSE ${sessions.downsampledFrequencyHz} END`,
      }).where(eq(sessions.id, id));
    }
    for (const index of input.lapIndexes) {
      await tx.update(laps).set({ rawByteOffset: index.rawByteOffset, rawFrameCount: index.rawFrameCount })
        .where(and(eq(laps.id, index.lapId), eq(laps.rawByteOffset, index.expectedRawByteOffset), eq(laps.rawFrameCount, index.expectedRawFrameCount)));
    }
    const ids = checked.lapRows.map(({ id }) => id);
    if (ids.length) {
      await tx.update(laps).set({ fuelPerLap: null, tyreWear: null, tyreCompound: null }).where(inArray(laps.id, ids));
      await tx.delete(lapMetrics).where(inArray(lapMetrics.lapId, ids));
      await tx.delete(lapAnalyses).where(inArray(lapAnalyses.lapId, ids));
      await tx.delete(compareAnalyses).where(or(inArray(compareAnalyses.lapAId, ids), inArray(compareAnalyses.lapBId, ids)));
    }
    for (const experimentId of new Set(checked.lapRows.flatMap((row) => row.experimentId === null ? [] : [row.experimentId]))) {
      await tx.delete(lineSpreadCache).where(eq(lineSpreadCache.experimentId, experimentId));
    }
    await tx.update(dashboardSummaryState).set({ captureDirty: 1, captureReady: 1 })
      .where(inArray(dashboardSummaryState.sessionId, checked.sessionIds));
  }));
}

export async function commitSessionDownsampleCap(input: {
  oldRawFile: string;
  sessionIds: number[];
  targetHz: RecordingFrequencyHz;
  lapIndexes: ReadonlyArray<DownsampleLapIndex>;
}): Promise<void> {
  await withDatabaseWrite(() => db.transaction(async (tx) => {
    const checked = await validateDownsampleReferences(tx, input.oldRawFile, input.sessionIds, input.lapIndexes);
    for (const id of checked.sessionIds) {
      await tx.update(sessions).set({
        downsampledFrequencyHz: sql`CASE WHEN ${sessions.downsampledFrequencyHz} IS NULL OR ${sessions.downsampledFrequencyHz} > ${input.targetHz} THEN ${input.targetHz} ELSE ${sessions.downsampledFrequencyHz} END`,
      }).where(eq(sessions.id, id));
    }
  }));
}

export interface SessionReprocessLap {
  id: number; lapNumber: number; lapTime: number; isValid: boolean; isFavorite: boolean;
  notes: string | null; tuneId: number | null; lapGuid: string | null;
  rawByteOffset: number | null; rawFrameCount: number | null;
  sourceFinishedAt: string | null;
  sectorTimes: number[] | null;
}

export async function getLapsForSession(sessionId: number): Promise<SessionReprocessLap[]> {
  const rows = await readDb
    .select({
      id: laps.id,
      lapNumber: laps.lapNumber,
      lapTime: laps.lapTime,
      isValid: laps.isValid,
      isFavorite: laps.isFavorite,
      notes: laps.notes,
      tuneId: laps.tuneId,
      lapGuid: laps.lapGuid,
      rawByteOffset: laps.rawByteOffset,
      rawFrameCount: laps.rawFrameCount,
      sourceFinishedAt: laps.sourceFinishedAt,
      sectorTimes: laps.sectorTimes,
    })
    .from(laps)
    .where(eq(laps.sessionId, sessionId))
    .orderBy(laps.lapNumber)
    .all();
  return rows.map(r => ({ ...r, isValid: Boolean(r.isValid), isFavorite: Boolean(r.isFavorite) }));
}

export interface LapMetricsValues {
  fuelPerLap: number | null;
  tyreWear: number | null;
  tyreCompound: string;
}

/** Update lap frame index and metadata after reprocessing. */
export async function updateLapRawIndex(
  lapId: number,
  rawByteOffset: number | null,
  rawFrameCount: number,
  lapTime: number,
  isValid: boolean,
  invalidReason: string | null,
  sectors: number[] | null,
  classification: LapClassification | null,
  versionIdentity: TelemetryVersionIdentity | undefined,
  nativeSectors: number[] | null,
  metrics: LapMetricsValues | undefined,
  transaction: Transaction,
): Promise<void> {
  const previous = (await transaction.execute({ sql: "SELECT lap_time, is_valid, sector_times FROM laps WHERE id = ?", args: [lapId] })).rows[0];
  await executeTransactionStatement(transaction, db.update(laps).set({
    rawByteOffset,
    rawFrameCount,
    lapTime,
    isValid,
    invalidReason,
    sectorTimes: sectors,
    nativeSectorTimes: nativeSectors,
    classification,
    ...metrics,
    ...versionIdentity,
  }).where(eq(laps.id, lapId)));
  if (previous && (Number(previous.lap_time) !== lapTime || Boolean(previous.is_valid) !== isValid || !sameSectors(storedSectors(previous.sector_times), sectors))) {
    await markAnalysesStale(transaction, [lapId]);
  }
}

export interface ReprocessLapReplacement {
  lapId: number | null;
  lapNumber: number;
  lapTime: number;
  isValid: boolean;
  isFavorite: boolean;
  rawByteOffset: number | null;
  rawFrameCount: number;
  tuneId: number | null;
  notes: string | null;
  invalidReason: string | null;
  sectors: number[] | null;
  nativeSectors?: number[] | null;
  classification: LapClassification | null;
  versionIdentity?: TelemetryVersionIdentity;
  metrics?: LapMetricsValues;
  lapGuid?: string | null;
  captureChunkId?: string | null;
  sourceFrameStart?: number | null;
  sourceFrameCount?: number | null;
  sourceFinishedAt?: string | null;
  /** AC EVO free-roam run for this lap: an object replaces its row, `null` removes it, omitted leaves it. */
  timeAttackRun?: { map: string; routeId: string; splitsMs: (number | null)[] } | null;
}

interface OriginalSourceBinding {
  relinkLiveMember(replacement: ReprocessLapReplacement, lapId: number): Promise<void>;
  bindOriginalGuid(lapId: number, sourceGuid: string): Promise<void>;
}

const nullableText = (value: unknown): string | null => value == null ? null : String(value);

type LiveSourceMember = { generation: number; lapGuid: string };

async function readLiveSourceMembers(transaction: Transaction, captureEpoch: string): Promise<Map<string, LiveSourceMember>> {
  const membersByChunkId = new Map<string, LiveSourceMember>();
  const members = await executeTransactionStatement(transaction, db.select({
    generation: liveCaptureMembers.generation, descriptor: liveCaptureMembers.descriptor,
  }).from(liveCaptureMembers).where(eq(liveCaptureMembers.captureEpoch, captureEpoch)));
  for (const row of members.rows) {
    const member: unknown = JSON.parse(String(row.descriptor));
    if (!member || typeof member !== "object") throw new Error("Live source member descriptor is invalid");
    const chunkId = "id" in member ? member.id : undefined;
    const lapGuid = "lapGuid" in member ? member.lapGuid : undefined;
    if (typeof chunkId !== "string" || typeof lapGuid !== "string") continue;
    if (membersByChunkId.has(chunkId)) throw new Error(`Live source chunk ${chunkId} is duplicated`);
    membersByChunkId.set(chunkId, { generation: Number(row.generation), lapGuid: lapGuid.toLowerCase() });
  }
  return membersByChunkId;
}

async function originalSourceBinding(
  transaction: Transaction,
  sessionId: number,
  replacements: readonly ReprocessLapReplacement[],
  options: { preserveOriginalSourceArtifacts?: boolean },
): Promise<OriginalSourceBinding> {
  const first = async (query: Parameters<typeof executeTransactionStatement>[1]) =>
    (await executeTransactionStatement(transaction, query)).rows[0];
  const sourceIdentity = replacements.some(({ lapGuid }) => lapGuid != null)
    ? await first(db.select({
      originalActivityId: sessions.originalActivityId, ownerUserId: sessions.ownerUserId,
      sourceRevision: sessions.originalSourceRevision,
    }).from(sessions).where(eq(sessions.id, sessionId)))
    : undefined;
  const originalActivityId = nullableText(sourceIdentity?.original_activity_id);
  const ownerUserId = nullableText(sourceIdentity?.owner_user_id);
  const sourceRevision = nullableText(sourceIdentity?.original_source_revision);
  const liveCapture = options.preserveOriginalSourceArtifacts
    ? await first(db.select({ captureEpoch: liveCaptures.captureEpoch }).from(liveCaptures).where(eq(liveCaptures.sessionId, sessionId)))
    : undefined;
  const captureEpoch = nullableText(liveCapture?.capture_epoch);
  const liveMemberByChunkId = captureEpoch === null
    ? new Map<string, LiveSourceMember>()
    : await readLiveSourceMembers(transaction, captureEpoch);
  const relinkLiveMember = async (replacement: ReprocessLapReplacement, lapId: number) => {
    if (captureEpoch === null || !replacement.captureChunkId || !replacement.lapGuid) return;
    const member = liveMemberByChunkId.get(replacement.captureChunkId);
    if (!member || member.lapGuid !== replacement.lapGuid.toLowerCase()) {
      throw new Error(`Live source chunk ${replacement.captureChunkId} does not match original lap GUID`);
    }
    await executeTransactionStatement(transaction, db.update(liveCaptureMembers).set({ lapId })
      .where(and(eq(liveCaptureMembers.captureEpoch, captureEpoch), eq(liveCaptureMembers.generation, member.generation))));
  };
  const bindSourceActivity = async (guid: string) => {
    const identity = await first(db.select().from(originalActivitySourceLaps).where(eq(originalActivitySourceLaps.lapGuid, guid)));
    const boundActivityId = nullableText(identity?.original_activity_id);
    const boundRevision = nullableText(identity?.source_revision);
    if (identity && (nullableText(identity.owner_user_id) !== ownerUserId ||
        (boundActivityId !== null && boundActivityId !== originalActivityId))) {
      throw new Error("Original lap belongs to another source or owner");
    }
    if (boundRevision !== null && boundRevision !== sourceRevision) {
      throw new Error("Original lap source revision conflicts with retained history");
    }
    if (!identity) {
      await executeTransactionStatement(transaction, db.insert(originalActivitySourceLaps).values({
        lapGuid: guid, originalActivityId, ownerUserId, sourceRevision,
      }));
    } else if (boundActivityId === null || boundRevision === null) {
      await executeTransactionStatement(transaction, db.update(originalActivitySourceLaps).set({
        originalActivityId: boundActivityId ?? originalActivityId,
        sourceRevision: boundRevision ?? sourceRevision,
      }).where(eq(originalActivitySourceLaps.lapGuid, guid)));
    }
  };
  const bindOriginalGuid = async (lapId: number, sourceGuid: string) => {
    const guid = sourceGuid.toLowerCase();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(guid)) {
      throw new Error("Authoritative lap GUID is not canonical UUID");
    }
    if (!originalActivityId || !sourceRevision) {
      throw new Error("Original lap GUID has no retained source identity");
    }
    const lap = await first(db.select({ lapGuid: laps.lapGuid }).from(laps).where(eq(laps.id, lapId)));
    if (!lap) throw new Error("Lap row is missing");
    const duplicateLap = await first(db.select({ id: laps.id }).from(laps)
      .where(and(sql`lower(${laps.lapGuid}) = ${guid}`, sql`${laps.id} <> ${lapId}`)));
    const duplicateMapping = await first(db.select({ id: lapGuidReconciliation.lapId }).from(lapGuidReconciliation)
      .where(and(sql`lower(${lapGuidReconciliation.lapGuid}) = ${guid}`, sql`${lapGuidReconciliation.lapId} <> ${lapId}`)));
    if (duplicateLap || duplicateMapping) throw new Error("Lap GUID identity conflicts with another original lap");
    const mapping = await first(db.select().from(lapGuidReconciliation).where(eq(lapGuidReconciliation.lapId, lapId)));
    const mappedSourceGuid = nullableText(mapping?.source_guid);
    if (mappedSourceGuid !== null && mappedSourceGuid.toLowerCase() !== guid) {
      throw new Error("Lap GUID provenance conflicts with existing source identity");
    }
    const existingGuid = nullableText(mapping?.lap_guid) ?? nullableText(lap.lap_guid);
    if (existingGuid !== null && existingGuid.toLowerCase() !== guid) {
      throw new Error("Lap GUID identity conflicts with existing original identity");
    }
    await executeTransactionStatement(transaction, db.update(laps).set({ lapGuid: guid }).where(eq(laps.id, lapId)));
    await executeTransactionStatement(transaction, db.insert(lapGuidReconciliation)
      .values({ lapId, lapGuid: guid, sourceGuid: guid, status: "resolved" })
      .onConflictDoUpdate({
        target: lapGuidReconciliation.lapId,
        set: { lapGuid: guid, sourceGuid: guid, status: "resolved" },
      }));
    await bindSourceActivity(guid);
  };
  return { relinkLiveMember, bindOriginalGuid };
}

/** Stop publications of the old lap windows; a split job that still runs must not publish them. */
async function withdrawSplitPublications(transaction: Transaction, sessionId: number, lapIds: number[], keepArtifacts: boolean | undefined): Promise<void> {
  // Keep immutable original windows available for later retries and exact GUID-based source lookup.
  if (!keepArtifacts) {
    await executeTransactionStatement(transaction, db.delete(liveCaptureMembers).where(inArray(liveCaptureMembers.lapId, lapIds)));
    await executeTransactionStatement(transaction, db.update(sessions).set({ captureLayoutVersion: null, captureManifestFile: null, captureArchiveFile: null }).where(eq(sessions.id, sessionId)));
    await executeTransactionStatement(transaction, db.update(laps).set({ captureChunkId: null, sourceFrameStart: null, sourceFrameCount: null }).where(eq(laps.sessionId, sessionId)));
  }
  await executeTransactionStatement(transaction, db.update(sessionCaptureSplitJobs).set({
    jobId: randomUUID(), attemptId: sql`${sessionCaptureSplitJobs.attemptId} + 1`,
    status: "failed", sequence: sql`${sessionCaptureSplitJobs.sequence} + 1`,
    errorCode: "stale-publication", errorMessage: "Lap ownership changed during reprocessing",
    stagingPath: null, updatedAt: new Date().toISOString(),
  }).where(and(eq(sessionCaptureSplitJobs.sessionId, sessionId), or(
    eq(sessionCaptureSplitJobs.status, "queued"), eq(sessionCaptureSplitJobs.status, "splitting"),
    eq(sessionCaptureSplitJobs.status, "verifying"), eq(sessionCaptureSplitJobs.status, "publishing"),
    eq(sessionCaptureSplitJobs.status, "ready"),
  ))));
}

function replacementValues(replacement: ReprocessLapReplacement) {
  return {
    lapNumber: replacement.lapNumber,
    lapTime: replacement.lapTime,
    isValid: replacement.isValid,
    rawByteOffset: replacement.rawByteOffset,
    rawFrameCount: replacement.rawFrameCount,
    invalidReason: replacement.invalidReason,
    sectorTimes: replacement.sectors,
    nativeSectorTimes: replacement.nativeSectors ?? null,
    classification: replacement.classification,
    ...(replacement.captureChunkId !== undefined ? { captureChunkId: replacement.captureChunkId } : {}),
    ...(replacement.sourceFrameStart !== undefined ? { sourceFrameStart: replacement.sourceFrameStart } : {}),
    ...(replacement.sourceFrameCount !== undefined ? { sourceFrameCount: replacement.sourceFrameCount } : {}),
    ...(replacement.sourceFinishedAt == null ? {} : { sourceFinishedAt: replacement.sourceFinishedAt }),
    ...replacement.metrics,
    ...replacement.versionIdentity,
  };
}

async function writeReplacementLap(
  transaction: Transaction,
  sessionId: number,
  previous: { rawByteOffset: number | null; rawFrameCount: number | null } | undefined,
  replacement: ReprocessLapReplacement,
): Promise<number> {
  const values = replacementValues(replacement);
  const { lapId } = replacement;
  if (lapId === null) {
    const inserted = await executeTransactionStatement(transaction, db.insert(laps).values({
      sessionId,
      ...values,
      isFavorite: replacement.isFavorite,
      tuneId: replacement.tuneId,
      notes: replacement.notes,
    }).returning({ id: laps.id }));
    return Number(inserted.rows[0]!.id);
  }
  if (!previous || previous.rawByteOffset !== replacement.rawByteOffset || previous.rawFrameCount !== replacement.rawFrameCount) {
    await executeTransactionStatement(transaction, db.update(laps).set({
      driverAttribution: "Unknown", driverAttributionStints: null,
      sourceClockDomain: null, sourceLapStartMs: null, sourceLapEndMs: null,
    }).where(eq(laps.id, lapId)));
  }
  await executeTransactionStatement(transaction, db.update(laps).set(values).where(eq(laps.id, lapId)));
  return lapId;
}

async function bindReplacementLap(transaction: Transaction, { relinkLiveMember, bindOriginalGuid }: OriginalSourceBinding, replacement: ReprocessLapReplacement, lapId: number): Promise<void> {
  if (replacement.lapGuid) {
    await bindOriginalGuid(lapId, replacement.lapGuid);
  } else if (replacement.lapId === null) {
    await executeTransactionStatement(transaction, db.insert(lapGuidReconciliation).values({
      lapId, lapGuid: null, sourceGuid: null, status: "held_ambiguous",
    }));
  }
  await relinkLiveMember(replacement, lapId);
}

async function writeTimeAttackRun(transaction: Transaction, lapId: number, run: NonNullable<ReprocessLapReplacement["timeAttackRun"]> | null): Promise<void> {
  await executeTransactionStatement(transaction, db.delete(timeAttackRuns).where(eq(timeAttackRuns.lapId, lapId)));
  if (run) await executeTransactionStatement(transaction, db.insert(timeAttackRuns).values({ ...run, lapId, splitsMs: JSON.stringify(run.splitsMs) }));
}

/** Reconcile rows within the caller's transaction; return post-commit cache invalidation. */
export async function replaceLapsForSession(
  sessionId: number,
  replacements: ReadonlyArray<ReprocessLapReplacement>,
  sessionIdentity: { carId: string; trackId: string } | undefined,
  transaction: Transaction,
  options: { preserveOriginalSourceArtifacts?: boolean } = {},
): Promise<() => void> {
  const matchedIds = new Set(replacements.flatMap(({ lapId }) => lapId === null ? [] : [lapId]));
  const result = await transaction.execute({
    sql: "SELECT id, lap_number, raw_byte_offset, raw_frame_count, lap_time, is_valid, sector_times FROM laps WHERE session_id = ?",
    args: [sessionId],
  });
  const rows = result.rows.map((row) => ({
    id: Number(row.id), lapNumber: Number(row.lap_number),
    rawByteOffset: row.raw_byte_offset == null ? null : Number(row.raw_byte_offset),
    rawFrameCount: row.raw_frame_count == null ? null : Number(row.raw_frame_count),
    lapTime: Number(row.lap_time), isValid: Boolean(row.is_valid), sectorTimes: storedSectors(row.sector_times),
  }));
  const identityChanged = rows.length !== replacements.length || replacements.some((replacement) => {
    const previous = replacement.lapId === null ? undefined : rows.find(({ id }) => id === replacement.lapId);
    return !previous || previous.lapNumber !== replacement.lapNumber ||
      previous.rawByteOffset !== replacement.rawByteOffset || previous.rawFrameCount !== replacement.rawFrameCount;
  });
  const ownershipChanged = Boolean(sessionIdentity) || identityChanged;
  const deleted = rows.map(({ id }) => id).filter((id) => !matchedIds.has(id));
  const invalidated = [...matchedIds];
  const changedIds = replacements.flatMap((replacement) => {
    const previous = rows.find(({ id }) => id === replacement.lapId);
    return previous && (Boolean(sessionIdentity) || previous.lapNumber !== replacement.lapNumber ||
      previous.rawByteOffset !== replacement.rawByteOffset || previous.rawFrameCount !== replacement.rawFrameCount ||
      previous.lapTime !== replacement.lapTime || previous.isValid !== replacement.isValid ||
      !sameSectors(previous.sectorTimes, replacement.sectors)) ? [previous.id] : [];
  });
  if (ownershipChanged) await withdrawSplitPublications(transaction, sessionId, rows.map(({ id }) => id), options.preserveOriginalSourceArtifacts);
  const invalidate = async (ids: readonly number[]) => {
    for (const id of ids) {
      await executeTransactionStatement(transaction, db.delete(lapMetrics).where(eq(lapMetrics.lapId, id)));
    }
    if (deleted.length > 0) {
      await executeTransactionStatement(transaction, db.delete(lapAnalyses).where(inArray(lapAnalyses.lapId, deleted)));
      await executeTransactionStatement(transaction, db.delete(compareAnalyses).where(
        or(inArray(compareAnalyses.lapAId, deleted), inArray(compareAnalyses.lapBId, deleted)),
      ));
    }
    await markAnalysesStale(transaction, changedIds);
  };
  const affectedExperiments = await transaction.execute({
    sql: "SELECT DISTINCT experiment_id FROM laps WHERE session_id = ? AND experiment_id IS NOT NULL",
    args: [sessionId],
  });
  for (const row of affectedExperiments.rows) {
    await executeTransactionStatement(transaction, db.delete(lineSpreadCache).where(eq(lineSpreadCache.experimentId, Number(row.experiment_id))));
  }
  await invalidate(rows.map(({ id }) => id));
  if (identityChanged && rows.length > 0) {
    await executeTransactionStatement(transaction, db.update(lapGuidReconciliation).set({ status: "held_ambiguous" })
      .where(inArray(lapGuidReconciliation.lapId, rows.map(({ id }) => id))));
  }
  const sourceBinding = await originalSourceBinding(transaction, sessionId, replacements, options);
  for (const id of deleted) await executeTransactionStatement(transaction, db.delete(laps).where(eq(laps.id, id)));
  for (const replacement of replacements) {
    const lapId = await writeReplacementLap(transaction, sessionId, rows.find(({ id }) => id === replacement.lapId), replacement);
    if (replacement.lapId === null) invalidated.push(lapId);
    await bindReplacementLap(transaction, sourceBinding, replacement, lapId);
    if (replacement.timeAttackRun !== undefined) await writeTimeAttackRun(transaction, lapId, replacement.timeAttackRun);
  }
  if (sessionIdentity) {
    await executeTransactionStatement(transaction, db.update(sessions).set(sessionIdentity).where(eq(sessions.id, sessionId)));
  }
  return () => {
    for (const id of deleted) cacheDelete(id);
    for (const id of invalidated) cacheDelete(id);
    if (ownershipChanged) clearSessionCaptureCache();
  };
}


