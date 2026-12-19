import { cacheDelete } from "./telemetry-replay-storage";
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
import { getActiveExperiment } from "@raceiq/db/active-experiment";
import { resolveActiveTestId } from "@raceiq/db/experiment-version-queries";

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
  return withDatabaseWrite(() => doInsertLap(sessionId, lapNumber, lapTime, isValid, rawByteOffset, rawFrameCount, profileId, tuneId, invalidReason, sectors, classification, versionIdentity, nativeSectors, timingSource), undefined, "lap.insert");
}

async function doInsertLap(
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
): Promise<number> {
  // Stamp the lap with the active tuning session (if any). This is the single
  // choke point every live lap-detector funnels through (via the DbAdapter), so
  // reading the in-memory active id here links laps to a tuning session
  // independent of race sessionId — a tuning session can span many race
  // sessions. Cheap, unconditional on game; null when no session is active.
  const activeExperimentId = getActiveExperiment();
  const activeExperimentVersionId =
    activeExperimentId != null ? await resolveActiveTestId(activeExperimentId) : null;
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
      experimentId: activeExperimentId,
      experimentVersionId: activeExperimentVersionId,
      ...versionIdentity,
    })
    .returning({ id: laps.id })
    .get();
  return result.id;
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

export async function setLapTyreCompound(lapId: number, tyreCompound: string): Promise<void> {
  await withDatabaseWrite(() => db.update(laps).set({ tyreCompound }).where(eq(laps.id, lapId)).run());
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
