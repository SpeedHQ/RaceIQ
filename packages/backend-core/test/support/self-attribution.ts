import { eq } from "drizzle-orm";
import { db } from "@raceiq/db";
import { laps, sessions } from "@raceiq/db/schema";
import type { DriverAttributionStint } from "@raceiq/shared/driver-attribution";
import type { GameId } from "@raceiq/shared/games/ids";

/** Give a fixture session's laps the native evidence a bound driver's recording carries. */
export async function attributeSessionToSelf(sessionId: number): Promise<void> {
  const session = await db.select({ gameId: sessions.gameId }).from(sessions).where(eq(sessions.id, sessionId)).get();
  if (!session) throw new Error(`Missing fixture session ${sessionId}`);
  const gameId = session.gameId as GameId;
  const nativeSessionId = `fixture-session-${sessionId}`;
  const clockDomain = `fixture-clock-${sessionId}`;
  const stint = (startMs: number, endMs: number): DriverAttributionStint => ({
    gameId, source: "fixture-native", sessionId: nativeSessionId, clockDomain, startMs, endMs,
    evidenceValidUntilMs: endMs, attribution: "Self", bindingRevision: 1,
    actor: { gameId, source: "fixture-native", actorId: "fixture-self", bindingScope: "installation",
      sessionId: nativeSessionId, clockDomain, observedAtMs: startMs },
  });
  const rows = await db.select({ id: laps.id }).from(laps).where(eq(laps.sessionId, sessionId)).orderBy(laps.id).all();
  await db.update(sessions).set({ driverAttribution: "Self", driverAttributionStints: [stint(0, (rows.length + 1) * 100_000)] })
    .where(eq(sessions.id, sessionId)).run();
  for (const [index, row] of rows.entries()) {
    const evidence = stint((index + 1) * 100_000, (index + 2) * 100_000);
    await db.update(laps).set({
      driverAttribution: "Self", driverAttributionStints: [evidence], sourceClockDomain: clockDomain,
      sourceLapStartMs: evidence.startMs, sourceLapEndMs: evidence.endMs,
    }).where(eq(laps.id, row.id)).run();
  }
}
