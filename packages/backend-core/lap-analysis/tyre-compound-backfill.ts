import { and, inArray, isNull, notInArray } from "drizzle-orm";
import { db, readDb } from "@raceiq/db";
import { laps, sessions } from "@raceiq/db/schema";
import { deriveTyreCompound, TYRE_COMPOUND_NONE } from "@raceiq/game-sdk/lap-analysis/lap-fuel-tyre";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { setLapTyreCompound } from "../db/lap-mutation-queries";
import { getLapsByIds } from "../db/lap-read-queries";

type LoadLaps = (ids: number[]) => Promise<{ id: number; telemetry: TelemetryPacket[] }[]>;

/** Games whose telemetry carries a compound channel (see deriveTyreCompound). */
const COMPOUND_GAMES: GameId[] = ["f1-2025", "acc", "ac-evo", "lmu"];
const BATCH_SIZE = 20;
let running: Promise<void> | null = null;

async function deriveMissing(loadLaps: LoadLaps): Promise<void> {
  const noChannelSessions = readDb.select({ id: sessions.id }).from(sessions).where(notInArray(sessions.gameId, COMPOUND_GAMES));
  await db.update(laps).set({ tyreCompound: TYRE_COMPOUND_NONE }).where(and(isNull(laps.tyreCompound), inArray(laps.sessionId, noChannelSessions))).run();

  const compoundSessions = readDb.select({ id: sessions.id }).from(sessions).where(inArray(sessions.gameId, COMPOUND_GAMES));
  const missing = await readDb
    .select({ id: laps.id })
    .from(laps)
    .where(and(isNull(laps.tyreCompound), inArray(laps.sessionId, compoundSessions)))
    .all();
  for (let start = 0; start < missing.length; start += BATCH_SIZE) {
    const loaded = await loadLaps(missing.slice(start, start + BATCH_SIZE).map(({ id }) => id));
    for (const lap of loaded) {
      // No telemetry yet (still processing, or capture missing): leave it underived so a later run can fill it.
      if (lap.telemetry.length === 0) continue;
      await setLapTyreCompound(lap.id, deriveTyreCompound(lap.telemetry) ?? TYRE_COMPOUND_NONE);
    }
  }
}

/**
 * Derive and store the tyre compound of every lap that predates the column.
 * Each lap pays the telemetry decode once; games without a compound channel
 * are marked without decoding. Concurrent calls share the run in progress.
 */
export function backfillTyreCompounds(loadLaps: LoadLaps = getLapsByIds): Promise<void> {
  running ??= deriveMissing(loadLaps).finally(() => { running = null; });
  return running;
}
