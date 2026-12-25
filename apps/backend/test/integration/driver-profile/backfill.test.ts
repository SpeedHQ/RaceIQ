import { afterEach, expect, test } from "bun:test";
import { eq, inArray } from "drizzle-orm";
import { insertLap } from "@raceiq/backend-core/db/lap-mutation-queries";
import { deleteSession, insertSession, updateSessionRawFile } from "@raceiq/backend-core/db/session-queries";
import { cacheSet } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { backfillLapInsights } from "@raceiq/backend-core/lap-analysis/metrics-store";
import { db } from "@raceiq/db";
import { lapMetrics, laps } from "@raceiq/db/schema";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { initServerGameAdapters } from "../../../src/games/init";

const sessionIds: number[] = [];
afterEach(async () => {
  for (const id of sessionIds.splice(0)) await deleteSession(id);
});

async function seedLap(gameId: GameId, createdAt: string): Promise<number> {
  const sessionId = await insertSession("1", "2", gameId);
  sessionIds.push(sessionId);
  await updateSessionRawFile(sessionId, "/virtual/backfill-capture.bin", "test");
  const lapId = await insertLap(sessionId, 1, 90, true, 12, 60, null, null, null, null, null);
  await db.update(laps).set({ createdAt }).where(eq(laps.id, lapId)).run();
  cacheSet(lapId, Array.from({ length: 60 }, (_, i) => ({
    gameId, TimestampMS: i * 1000 / 30, IsRaceOn: 1,
    Speed: 25, Steer: 0, Accel: 0, Brake: 0, Clutch: 0, HandBrake: 0,
    Gear: 3, AccelerationX: 0, AngularVelocityY: 0,
  } as TelemetryPacket)));
  return lapId;
}

const analysed = async (lapIds: number[]) =>
  (await db.select({ lapId: lapMetrics.lapId }).from(lapMetrics).where(inArray(lapMetrics.lapId, lapIds)).all()).map((row) => row.lapId).sort((a, b) => a - b);

test("backfill pages only the requested game and period, then the unfiltered rest", async () => {
  initServerGameAdapters();
  const first = await seedLap("fm-2023", "2026-05-01 10:00:00");
  const tooOld = await seedLap("fm-2023", "2025-01-01T00:00:00.000Z");
  const otherGame = await seedLap("acc", "2026-05-01T10:00:00.000Z");
  const second = await seedLap("fm-2023", "2026-05-02T10:00:00.000Z");
  const all = [first, tooOld, otherGame, second];
  const filter = { gameId: "fm-2023" as const, since: "2026-01-01T00:00:00.000Z", limit: 1 };

  const pageOne = await backfillLapInsights({ ...filter, afterLapId: first - 1 });
  expect(pageOne).toMatchObject({ processed: 1, recomputed: 1, nextAfterLapId: first });
  const pageTwo = await backfillLapInsights({ ...filter, afterLapId: pageOne.nextAfterLapId! });
  expect(pageTwo.nextAfterLapId).toBe(second);
  expect((await backfillLapInsights({ ...filter, afterLapId: second })).nextAfterLapId).toBeNull();
  expect(await analysed(all)).toEqual([first, second]);

  const rest = await backfillLapInsights({ limit: 500, afterLapId: first - 1 });
  expect(rest.processed).toBe(2);
  expect(await analysed(all)).toEqual(all);
});
