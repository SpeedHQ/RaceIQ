import { eq, inArray } from "drizzle-orm";
import { db, readDb } from "@raceiq/db";
import { laps, lapSliceIndexes } from "@raceiq/db/schema";
import { withDatabaseWrite } from "@raceiq/db/write-coordination";
import type { LapSliceIndexKey } from "../session-capture/lap-slice-index";

export type StoredLapSliceIndex = LapSliceIndexKey & { payload: Buffer | null };

const keyColumns = {
  fileIdentity: lapSliceIndexes.fileIdentity,
  formatVersion: lapSliceIndexes.formatVersion,
  parserVersion: lapSliceIndexes.parserVersion,
  frameWindow: lapSliceIndexes.frameWindow,
};

export async function getLapSliceIndex(lapId: number): Promise<StoredLapSliceIndex | undefined> {
  return readDb.select({ ...keyColumns, payload: lapSliceIndexes.payload }).from(lapSliceIndexes).where(eq(lapSliceIndexes.lapId, lapId)).get();
}

/** Laps that still exist, each with what its index was built from, including laps recorded as failed. */
export async function getLapSliceIndexKeys(lapIds: readonly number[]): Promise<Map<number, LapSliceIndexKey | null>> {
  if (lapIds.length === 0) return new Map();
  const rows = await readDb.select({ lapId: laps.id, ...keyColumns })
    .from(laps)
    .leftJoin(lapSliceIndexes, eq(lapSliceIndexes.lapId, laps.id))
    .where(inArray(laps.id, [...lapIds]))
    .all();
  return new Map(rows.map(({ lapId, fileIdentity, formatVersion, parserVersion, frameWindow }) => [
    lapId,
    fileIdentity !== null && formatVersion !== null && parserVersion !== null && frameWindow !== null
      ? { fileIdentity, formatVersion, parserVersion, frameWindow } : null,
  ]));
}

/** A row without a payload records that the lap cannot be indexed, so it is not tried again until its key changes. */
export async function saveLapSliceIndex(lapId: number, key: LapSliceIndexKey, payload: Uint8Array | null, failure: string | null): Promise<void> {
  const values = { ...key, payload: payload && Buffer.from(payload), failure };
  await withDatabaseWrite(() => db.insert(lapSliceIndexes).values({ lapId, ...values })
    .onConflictDoUpdate({ target: lapSliceIndexes.lapId, set: values }).run());
}
