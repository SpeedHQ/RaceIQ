import { isDeepStrictEqual } from "node:util";
import { cacheDelete } from "./telemetry-replay-storage";
import { Effect, Schedule } from "effect";
import type { Trip } from "../experiments/live-drive";
import { linkLapToRun, liveTripOf, type LapRunLink } from "../experiments/run-service";
import { and, eq, or, sql } from "drizzle-orm";
import { db } from "@raceiq/db";
import { sessions, laps, lapGuidReconciliation, originalActivitySourceLaps, lapMetrics, lapAnalyses, compareAnalyses } from "@raceiq/db/schema";
import { createLapGuid } from "@raceiq/db/lap-guid";
import { withDatabaseWrite } from "@raceiq/db/write-coordination";
import { deleteOrphanedRacingLines, getRacingLineKeysForLap, type RacingLineKey } from "@raceiq/db/racing-line-cache-queries";
import { removeRacingLineSvg } from "../racing-line/svg";
import { revokeUnreferencedLmuOpponentIndexes } from "./session-queries";
import { withSessionCaptureMaintenanceLock } from "../session-capture/maintenance-lock";
import type { TelemetryVersionIdentity } from "@raceiq/shared/telemetry/version";
import { isPaceLap, type LapClassification } from "@raceiq/shared/racing/lap-classification";
import type { DriverAttributionStint, LapDriverAttribution } from "@raceiq/shared/driver-attribution";
import { isWholeLapSelf } from "@raceiq/shared/driver-attribution";
import { getRecordingInstallationId } from "@raceiq/db/recording-origin";
import { fastestLapUpsert } from "@raceiq/db/online-fastest-lap-queries";

export async function updateLapNotes(id: number, notes: string | null): Promise<void> {
  await withDatabaseWrite(() => db.update(laps).set({ notes }).where(eq(laps.id, id)).run());
}


export async function updateLapValidity(id: number, isValid: boolean, invalidReason: string | null, sectors?: number[] | null): Promise<void> {
  const values: Record<string, unknown> = { isValid, invalidReason };
  if (sectors !== undefined) values.sectorTimes = sectors;
  await withDatabaseWrite(() => db.update(laps).set(values).where(eq(laps.id, id)).run());
}

/**
 * Flip a lap's `experimentExcluded` flag (Setup Engineer `set_lap_excluded` tool,
 * docs/architecture/setup-engineer.md, and the `/api/laps/:id/experiment-excluded`
 * REST route, §Phase 7). Returns the PRIOR value plus the lap's `experimentId`
 * so the caller can log an inverse via `recordAction` for undo.
 *
 * Stamps `experimentExcludedSource = 'manual'` in BOTH directions (excluding and
 * un-excluding) — docs/architecture/setup-engineer.md.
 * This pins the lap against the auto-exclude reconciliation pass
 * (packages/experiments/auto-exclude.ts) so a user's un-exclude click sticks instead of
 * the fastest-5 rule silently re-excluding it on the next lap save.
 */

export function insertLap(
  sessionId: number,
  lapNumber: number,
  lapTime: number,
  isValid: boolean,
  rawByteOffset: number | null,
  rawFrameCount: number,
  profileId: number | null = null,
  tuneId: number | null = null,
  invalidReason: string | null = null,
  sectors: number[] | null = null,
  classification: LapClassification | null = null,
  versionIdentity?: TelemetryVersionIdentity,
  nativeSectors: number[] | null = null,
  timingSource: "native" | "derived-boundary" | null = null,
  driverAttribution?: { stints: readonly DriverAttributionStint[]; attribution: LapDriverAttribution; source: { domain: string; startMs: number; endMs: number } },
): Promise<number> {
  const trip = liveTripOf(sessionId);
  return withDatabaseWrite(() => doInsertLap(trip, sessionId, lapNumber, lapTime, isValid, rawByteOffset, rawFrameCount, profileId, tuneId, invalidReason, sectors, classification, versionIdentity, nativeSectors, timingSource, driverAttribution), undefined, "lap.insert")
    .then(async ({ lapId, publishRun }) => {
      await publishRun?.().catch(reportRunFailure);
      return lapId;
    });
}

function reportRunFailure(error: unknown): undefined {
  console.error("[Lap] The lap was saved, but its experiment run was not updated:", error);
}

/** The lap is already stored, so a failure here must not reach a caller that would save the lap again. */
function recordLapInRun(runLink: LapRunLink, lapId: number): Promise<(() => Promise<void>) | undefined> {
  return Effect.runPromise(Effect.tryPromise({ try: () => runLink.record(lapId), catch: (error) => error }).pipe(
    Effect.retry({ times: 2, schedule: Schedule.exponential("100 millis") }),
    Effect.catch((error) => Effect.sync(() => reportRunFailure(error))),
  ));
}

async function doInsertLap(
  trip: Trip | undefined,
  sessionId: number,
  lapNumber: number,
  lapTime: number,
  isValid: boolean,
  rawByteOffset: number | null,
  rawFrameCount: number,
  profileId: number | null,
  tuneId: number | null,
  invalidReason: string | null,
  sectors: number[] | null,
  classification: LapClassification | null,
  versionIdentity?: TelemetryVersionIdentity,
  nativeSectors: number[] | null = null,
  timingSource: "native" | "derived-boundary" | null = null,
  driverAttribution?: { stints: readonly DriverAttributionStint[]; attribution: LapDriverAttribution; source: { domain: string; startMs: number; endMs: number } },
): Promise<{ lapId: number; publishRun: (() => Promise<void>) | undefined }> {
  const runLink = await linkLapToRun(sessionId, trip, { lapTime, isValid, invalidReason, classification });
  const lapId = await db.transaction(async (tx) => {
    const session = await tx.select({
      nativeCaptureOrigin: sessions.nativeCaptureOrigin, originalSourceRevision: sessions.originalSourceRevision,
      originalActivityId: sessions.originalActivityId, ownerUserId: sessions.ownerUserId,
      gameId: sessions.gameId, trackId: sessions.trackId, carId: sessions.carId,
      recordingOrigin: sessions.recordingOrigin, recordingInstallationId: sessions.recordingInstallationId,
    }).from(sessions).where(eq(sessions.id, sessionId)).get();
    if (!session) throw new Error(`Session ${sessionId} does not exist`);
    const lapGuid = session.nativeCaptureOrigin ? createLapGuid() : null;
    const result = await tx
      .insert(laps)
      .values({
        sessionId,
        lapNumber,
        lapTime,
        isValid,
        rawByteOffset,
        rawFrameCount,
        sectorTimes: sectors,
        nativeSectorTimes: nativeSectors,
        timingSource,
        classification,
        profileId,
        tuneId,
        invalidReason,
        lapGuid,
        ...runLink?.fields,
        onlineEvaluatedAt: invalidReason === "incomplete" ? null : new Date().toISOString(),
        ...(driverAttribution ? {
          driverAttributionStints: [...driverAttribution.stints],
          driverAttribution: driverAttribution.attribution,
          sourceClockDomain: driverAttribution.source.domain,
          sourceLapStartMs: driverAttribution.source.startMs,
          sourceLapEndMs: driverAttribution.source.endMs,
        } : {}),
        ...versionIdentity,
      })
      .returning({ id: laps.id })
      .get();
    await tx.insert(lapGuidReconciliation).values({
      lapId: result.id,
      lapGuid,
      sourceGuid: null,
      status: lapGuid ? "resolved" : "held_ambiguous",
    }).run();
    if (lapGuid) await tx.insert(originalActivitySourceLaps).values({
      lapGuid, originalActivityId: session.originalActivityId, ownerUserId: session.ownerUserId, sourceRevision: session.originalSourceRevision,
    }).run();
    const lapTimeMs = Math.round(lapTime * 1000);
    if (invalidReason !== "incomplete" && isValid && isPaceLap(classification) && Number.isSafeInteger(lapTimeMs) && lapTimeMs > 0 &&
        session.recordingOrigin === "native_capture" && session.recordingInstallationId === getRecordingInstallationId() &&
        session.gameId !== "" && session.trackId !== "" && session.trackId !== "-1" && session.carId !== "" && session.carId !== "-1" &&
        driverAttribution?.attribution === "Self" &&
        isWholeLapSelf(driverAttribution.stints, driverAttribution.source.startMs, driverAttribution.source.endMs, driverAttribution.source.domain)) {
      await tx.run(fastestLapUpsert(session.gameId, session.trackId, session.carId, result.id, lapTimeMs));
    }
    return result.id;
  });
  return { lapId, publishRun: runLink ? await recordLapInRun(runLink, lapId) : undefined };
}

/** Complete the exact retained provisional row; never delete, remint, or infer a GUID. */
export async function updateCapturedLap(
  lapId: number, sessionId: number, lapNumber: number, lapTime: number, isValid: boolean,
  rawByteOffset: number | null, rawFrameCount: number, profileId: number | null,
  tuneId: number | null, invalidReason: string | null, sectors: number[] | null,
  classification: LapClassification | null,
  versionIdentity?: TelemetryVersionIdentity,
  nativeSectors: number[] | null = null,
  timingSource: "native" | "derived-boundary" | null = null,
  driverAttribution?: { stints: readonly DriverAttributionStint[]; attribution: LapDriverAttribution; source: { domain: string; startMs: number; endMs: number } },
): Promise<number> {
  const trip = liveTripOf(sessionId);
  let updatedLap = false;
  const publishRun = await withDatabaseWrite(async () => {
    // A completed lap joins the experiment run open now, as if its provisional row had been replaced.
    const runLink = await linkLapToRun(sessionId, trip, { lapTime, isValid, invalidReason, classification });
    await db.transaction(async (tx) => {
      const previous = await tx.select({
        sessionId: laps.sessionId, lapNumber: laps.lapNumber, rawByteOffset: laps.rawByteOffset,
        rawFrameCount: laps.rawFrameCount, isValid: laps.isValid, onlineEvaluatedAt: laps.onlineEvaluatedAt,
        lapTime: laps.lapTime, invalidReason: laps.invalidReason, driverAttribution: laps.driverAttribution,
        driverAttributionStints: laps.driverAttributionStints, sourceClockDomain: laps.sourceClockDomain,
        sourceLapStartMs: laps.sourceLapStartMs, sourceLapEndMs: laps.sourceLapEndMs,
      }).from(laps).where(eq(laps.id, lapId)).get();
      const session = await tx.select({
        gameId: sessions.gameId, trackId: sessions.trackId, carId: sessions.carId,
        recordingOrigin: sessions.recordingOrigin, recordingInstallationId: sessions.recordingInstallationId,
      }).from(sessions).where(eq(sessions.id, sessionId)).get();
      if (!session) throw new Error(`Session ${sessionId} does not exist`);
      if (!previous || previous.sessionId !== sessionId || previous.lapNumber !== lapNumber ||
          previous.rawByteOffset !== rawByteOffset || rawFrameCount < (previous.rawFrameCount ?? 0)) throw new Error("Provisional lap source window changed");
      if (previous.onlineEvaluatedAt !== null) {
        if (previous.rawFrameCount !== rawFrameCount || previous.lapTime !== lapTime ||
            previous.invalidReason !== invalidReason || previous.isValid !== isValid ||
            previous.driverAttribution !== (driverAttribution?.attribution ?? "Unknown") ||
            !isDeepStrictEqual(previous.driverAttributionStints, driverAttribution ? [...driverAttribution.stints] : null) ||
            previous.sourceClockDomain !== (driverAttribution?.source.domain ?? null) ||
            previous.sourceLapStartMs !== (driverAttribution?.source.startMs ?? null) ||
            previous.sourceLapEndMs !== (driverAttribution?.source.endMs ?? null)) throw new Error("Finalized lap source window changed");
        return;
      }
      updatedLap = true;
      const updated = await tx.update(laps).set({
        lapTime, isValid, rawByteOffset, rawFrameCount, profileId, tuneId, invalidReason, sectorTimes: sectors, nativeSectorTimes: nativeSectors, timingSource, classification,
        fuelPerLap: null, tyreWear: null, tyreCompound: null, captureChunkId: null, sourceFrameStart: null, sourceFrameCount: null,
        onlineEvaluatedAt: previous.onlineEvaluatedAt ?? new Date().toISOString(),
        driverAttribution: driverAttribution?.attribution ?? "Unknown",
        driverAttributionStints: driverAttribution ? [...driverAttribution.stints] : null,
        sourceClockDomain: driverAttribution?.source.domain ?? null,
        sourceLapStartMs: driverAttribution?.source.startMs ?? null,
        sourceLapEndMs: driverAttribution?.source.endMs ?? null,
        experimentId: null, experimentVersionId: null, experimentRunId: null, experimentOuting: null, ...runLink?.fields,
        ...versionIdentity,
      }).where(and(eq(laps.id, lapId), eq(laps.sessionId, sessionId), eq(laps.lapNumber, lapNumber),
        sql`${laps.rawByteOffset} IS ${rawByteOffset}`, eq(laps.isValid, false))).returning({ id: laps.id }).get();
      if (!updated) throw new Error("Provisional lap source window changed");
      const lapTimeMs = Math.round(lapTime * 1000);
      if (previous.onlineEvaluatedAt === null && isValid && isPaceLap(classification) && Number.isSafeInteger(lapTimeMs) && lapTimeMs > 0 &&
          session.recordingOrigin === "native_capture" && session.recordingInstallationId === getRecordingInstallationId() &&
          session.gameId !== "" && session.trackId !== "" && session.trackId !== "-1" && session.carId !== "" && session.carId !== "-1" &&
          driverAttribution?.attribution === "Self" &&
          isWholeLapSelf(driverAttribution.stints, driverAttribution.source.startMs, driverAttribution.source.endMs, driverAttribution.source.domain)) {
        await tx.run(fastestLapUpsert(session.gameId, session.trackId, session.carId, lapId, lapTimeMs));
      }
      await tx.delete(lapMetrics).where(eq(lapMetrics.lapId, lapId));
      await tx.delete(lapAnalyses).where(eq(lapAnalyses.lapId, lapId));
      await tx.delete(compareAnalyses).where(or(eq(compareAnalyses.lapAId, lapId), eq(compareAnalyses.lapBId, lapId)));
    });
    return updatedLap && runLink ? recordLapInRun(runLink, lapId) : undefined;
  });
  if (updatedLap) cacheDelete(lapId);
  await publishRun?.().catch(reportRunFailure);
  return lapId;
}
export async function updateLapCarSetup(lapId: number, carSetup: object | null): Promise<void> {
  await withDatabaseWrite(() => db.update(laps).set({ carSetup: carSetup ? JSON.stringify(carSetup) : null }).where(eq(laps.id, lapId)).run());
}

/**
 * Backfill car/track ordinals on a session that was created before shared
 * memory static data was populated (e.g. first frames of an imported .bin
 * capture where the recorder attached before the game wrote static state).
 */
/**
 * Persist the derived per-lap metrics (migration v32) onto the lap row so the
 * next read is a plain column fetch instead of decoding every telemetry frame.
 * Null args are stored as-is (a lap with telemetry but no usable fuel/tyre
 * channel stays null and simply isn't recomputed unless its telemetry changes).
 */

export async function setLapMetrics(lapId: number, fuelPerLap: number | null, tyreWear: number | null, tyreCompound?: string): Promise<void> {
  // An omitted compound leaves the stored one alone: the experiment metrics fill derives fuel and wear only.
  const values = tyreCompound === undefined ? { fuelPerLap, tyreWear } : { fuelPerLap, tyreWear, tyreCompound };
  await withDatabaseWrite(() => db.update(laps).set(values).where(eq(laps.id, lapId)).run());
}


/** Delete one transient lap row without deleting its still-active parent session. */
export async function deleteLapOnly(id: number): Promise<void> {
  const lines = await getRacingLineKeysForLap(id);
  await withDatabaseWrite(() => db.delete(laps).where(eq(laps.id, id)).run());
  cacheDelete(id);
  await removeOrphanedRacingLines(lines);
}

async function removeOrphanedRacingLines(keys: RacingLineKey[]): Promise<void> {
  for (const filePath of await deleteOrphanedRacingLines(keys)) await removeRacingLineSvg(filePath);
}

export async function deleteLap(id: number): Promise<boolean> {
  const visibility = sql`EXISTS (
    SELECT 1 FROM sessions s
    WHERE s.id = ${laps.sessionId}
      AND (s.ownership = 'mine' OR (s.ownership = 'others' AND s.cloud_import_origin IS NOT NULL))
  )`;
  const lines = await getRacingLineKeysForLap(id);
  const deletion = await withSessionCaptureMaintenanceLock(() => withDatabaseWrite(() =>
    db.transaction(async (tx) => {
      const lap = await tx.select({ sessionId: laps.sessionId }).from(laps)
        .where(and(eq(laps.id, id), visibility)).get();
      if (!lap) return null;
      const session = await tx.select({
        gameId: sessions.gameId,
        rawFile: sessions.rawFile,
        captureManifestFile: sessions.captureManifestFile,
      }).from(sessions).where(eq(sessions.id, lap.sessionId)).get();
      const result = await tx.delete(laps).where(and(eq(laps.id, id), visibility)).returning().all();
      if (!result.length) return null;
      const remaining = await tx.select({ id: laps.id }).from(laps).where(eq(laps.sessionId, lap.sessionId)).limit(1).all();
      let indexSourcePath: string | null = null;
      if (!remaining.length) {
        const deletedSession = await tx.delete(sessions).where(eq(sessions.id, lap.sessionId)).run();
        if (deletedSession.rowsAffected === 1 && session?.gameId === "lmu") {
          indexSourcePath = session.captureManifestFile ?? session.rawFile;
        }
      }
      return { indexSourcePath };
    }),
  ));
  if (!deletion) return false;
  cacheDelete(id);
  await removeOrphanedRacingLines(lines);
  if (deletion.indexSourcePath) await revokeUnreferencedLmuOpponentIndexes([deletion.indexSourcePath]);
  return true;
}
