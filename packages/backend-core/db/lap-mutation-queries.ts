import { cacheDelete } from "./telemetry-replay-storage";
import { Effect, Schedule } from "effect";
import type { Trip } from "../experiments/live-drive";
import { linkLapToRun, liveTripOf, type LapRunLink } from "../experiments/run-service";
import { eq } from "drizzle-orm";
import { db } from "@raceiq/db";
import { laps, sessions } from "@raceiq/db/schema";
import { withDatabaseWrite } from "@raceiq/db/write-coordination";
import { deleteOrphanedRacingLines, getRacingLineKeysForLap, type RacingLineKey } from "@raceiq/db/racing-line-cache-queries";
import { removeRacingLineSvg } from "../racing-line/svg";
import { revokeUnreferencedLmuOpponentIndexes } from "./session-queries";
import { withSessionCaptureMaintenanceLock } from "../session-capture/maintenance-lock";
import type { TelemetryVersionIdentity } from "@raceiq/shared/telemetry/version";
import type { LapClassification } from "@raceiq/shared/racing/lap-classification";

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
  sectors: number[] | null,
  classification: LapClassification | null,
  versionIdentity?: TelemetryVersionIdentity,
  nativeSectors: number[] | null = null,
  timingSource: "native" | "derived-boundary" | null = null,
): Promise<number> {
  const trip = liveTripOf(sessionId);
  return withDatabaseWrite(() => doInsertLap(trip, sessionId, lapNumber, lapTime, isValid, rawByteOffset, rawFrameCount, profileId, tuneId, invalidReason, sectors, classification, versionIdentity, nativeSectors, timingSource), undefined, "lap.insert")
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
): Promise<{ lapId: number; publishRun: (() => Promise<void>) | undefined }> {
  const runLink = await linkLapToRun(sessionId, trip, { lapTime, isValid, invalidReason, classification });
  const result = await db
    .insert(laps)
    .values({
      sessionId,
      lapNumber,
      lapTime,
      isValid,
      rawByteOffset,
      rawFrameCount,
      profileId,
      sectorTimes: sectors,
      nativeSectorTimes: nativeSectors,
      timingSource,
      classification,
      tuneId,
      invalidReason,
      ...runLink?.fields,
      ...versionIdentity,
    })
    .returning({ id: laps.id })
    .get();
  return { lapId: result.id, publishRun: runLink ? await recordLapInRun(runLink, result.id) : undefined };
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
  const lines = await getRacingLineKeysForLap(id);
  const deletion = await withSessionCaptureMaintenanceLock(() => withDatabaseWrite(() =>
    db.transaction(async (tx) => {
      const lap = await tx.select({ sessionId: laps.sessionId }).from(laps).where(eq(laps.id, id)).get();
      if (!lap) return null;
      const session = await tx.select({
        gameId: sessions.gameId,
        rawFile: sessions.rawFile,
        captureManifestFile: sessions.captureManifestFile,
      }).from(sessions).where(eq(sessions.id, lap.sessionId)).get();
      const result = await tx.delete(laps).where(eq(laps.id, id)).returning().all();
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
