import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { eq } from "drizzle-orm";
import {
  decompressIfGzipSync, iterateSessionCaptureRecords,
  SESSION_SEGMENT_BOUNDARY, SESSION_SEGMENT_CONTEXT, SESSION_SEGMENT_CONTEXT_END,
} from "@raceiq/capture-formats/session/framing";
import { importSessionBin } from "@raceiq/backend-core/session-capture/import-capture";
import { backfillSessionStrategy } from "@raceiq/backend-core/session-capture/reprocess";
import { client, readDb } from "@raceiq/db";
import { deleteSession } from "@raceiq/backend-core/db/session-queries";
import { laps } from "@raceiq/db/schema";
import { getStrategyLapMetrics } from "@raceiq/race-strategy/server";
import { convertSeedFramesToSparse } from "@raceiq/tooling-data/data/seed-capture-conversion";
import { initServerGameAdapters } from "../../src/games/init";

initServerGameAdapters();

/** Official F1 2025 recording whose first lap carries an untimed start-line lead-in. */
const FIXTURE = resolve(import.meta.dir, "../../../../packages/test-fixtures/artifacts/sessions/f1-2025-2026-04-22T11-42-43-029Z/f1-2025-2026-04-22T11-42-43-029Z.bin.gz");

function* captureFrames(path: string) {
  const bytes = decompressIfGzipSync(readFileSync(path));
  for (const record of iterateSessionCaptureRecords(bytes)) {
    if (record.kind === "frame") {
      yield record.frameTimeMs === undefined ? record.frame : { frame: record.frame, frameTimeMs: record.frameTimeMs };
    } else if (record.kind === "segment-boundary") yield SESSION_SEGMENT_BOUNDARY;
    else if (record.kind === "segment-context") yield SESSION_SEGMENT_CONTEXT;
    else yield SESSION_SEGMENT_CONTEXT_END;
  }
}

describe("F1 2025 lead-in lap association", () => {
  test("backfill associates the first lap whose stored window carries the untimed lead-in", async () => {
    const converted = await convertSeedFramesToSparse("f1-2025", captureFrames(FIXTURE));
    const imported = await importSessionBin(readFileSync(converted.path), "f1-2025", { notifyDriverProfile: false });
    const ownedSessionIds = [...new Set(imported.laps.map((lap) => lap.sessionId))];
    try {
      const sessionId = ownedSessionIds[0]!;
      expect(sessionId).toBeDefined();
      const sessionLaps = await readDb.select().from(laps).where(eq(laps.sessionId, sessionId)).all();
      expect(sessionLaps.length).toBeGreaterThanOrEqual(5);
      const storedFirst = sessionLaps.find((lap) => lap.lapNumber === 1);
      expect(storedFirst).toBeDefined();

      const rebuilt = await backfillSessionStrategy(sessionId);
      expect(rebuilt).not.toBeNull();

      const metrics = await getStrategyLapMetrics(sessionId);
      expect(metrics.map((metric) => metric.lapNumber)).toEqual([1, 2, 3, 4, 5]);
      expect(metrics[0]!.stintOrdinal).toBe(1);

      expect(await backfillSessionStrategy(sessionId)).toBeNull();
      // Simulate older strategy evidence so the normal version gate admits another rebuild.
      await client.execute({ sql: "UPDATE strategy_stints SET payload=json_set(payload, '$.algorithmVersion', 'previous') WHERE session_id=?", args: [sessionId] });
      // Corrupt only the disposable import. The next start still matches, but the end no longer does.
      await client.execute({ sql: "UPDATE laps SET raw_frame_count=raw_frame_count+1 WHERE id=?", args: [storedFirst!.id] });
      const evidence = async () => (await client.execute({
        sql: "SELECT s.payload AS stint, m.payload AS metric, m.lap_id FROM strategy_stints s JOIN strategy_lap_metrics m ON m.stint_id=s.id WHERE s.session_id=? ORDER BY m.lap_id",
        args: [sessionId],
      })).rows;
      const before = await evidence();
      expect(before.length).toBe(5);
      await expect(backfillSessionStrategy(sessionId)).rejects.toThrow(/could not associate recorded lap 1/);
      expect(await evidence()).toEqual(before);
      expect((await readDb.select().from(laps).where(eq(laps.id, storedFirst!.id)).get())?.rawFrameCount)
        .toBe(storedFirst!.rawFrameCount! + 1);
    } finally {
      for (const sessionId of ownedSessionIds) await deleteSession(sessionId);
      converted.cleanup();
    }
  }, { timeout: 240_000 });
});
