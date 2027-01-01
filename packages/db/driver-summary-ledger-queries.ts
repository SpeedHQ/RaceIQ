import { eq } from "drizzle-orm";
import type { DriverAttributionStint } from "@raceiq/shared/driver-attribution";
import { db, readDb } from "./index";
import { laps, sessions } from "./schema";
import { withDatabaseWrite } from "./write-coordination";

type LapDriverAttribution = "Self" | "Other" | "Mixed" | "Unknown";

export async function replaceSessionDriverAttributionStints(
  sessionId: number,
  stints: readonly DriverAttributionStint[],
): Promise<void> {
  await withDatabaseWrite(() => db.update(sessions).set({ driverAttributionStints: [...stints] }).where(eq(sessions.id, sessionId)).run());
}

export async function listSessionDriverAttributionStints(sessionId: number): Promise<DriverAttributionStint[]> {
  const row = await readDb.select({ stints: sessions.driverAttributionStints }).from(sessions).where(eq(sessions.id, sessionId)).get();
  return row?.stints ?? [];
}

export async function setLapDriverAttribution(
  lapId: number,
  stints: readonly DriverAttributionStint[],
  attribution: LapDriverAttribution,
  source: { domain: string; startMs: number; endMs: number },
): Promise<void> {
  if (!source.domain || !Number.isFinite(source.startMs) || !Number.isFinite(source.endMs) || source.endMs <= source.startMs) {
    throw new Error("Lap source-clock range is invalid");
  }
  await withDatabaseWrite(() => db.update(laps).set({
    driverAttributionStints: [...stints], driverAttribution: attribution,
    sourceClockDomain: source.domain, sourceLapStartMs: source.startMs, sourceLapEndMs: source.endMs,
  }).where(eq(laps.id, lapId)).run());
}
