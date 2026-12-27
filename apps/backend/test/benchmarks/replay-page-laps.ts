import { writeFile } from "node:fs/promises";
import { eq } from "drizzle-orm";
import { runUserCompressionNow } from "@raceiq/backend-core/session-capture/compressor";
import { db } from "@raceiq/db";
import { initDb } from "@raceiq/db/init";
import { laps } from "@raceiq/db/schema";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { GameId } from "@raceiq/shared/games/ids";
import { installWorkerPool } from "@raceiq/worker-pool/client";
import { initServerGameAdapters } from "../../src/games/init";
import { createBackendWorkerPool } from "../../src/worker-pool/create";
import { iracingFramesFromIbt } from "../support/session-capture/generated-frames";
import { recordCapture, recordingFrames, type CaptureFrame } from "../support/session-capture/record-capture";

/** Records one lap per game the way a live session does, for `apps/e2e/benchmarks/replay-page.bench.ts`. */
const SESSIONS = "packages/test-fixtures/artifacts/sessions";
interface Recording { game: GameId; lap?: number; frames: () => AsyncIterable<CaptureFrame> | Iterable<CaptureFrame> }
const RECORDINGS: readonly Recording[] = [
  { game: "f1-2025", frames: () => recordingFrames("f1-2025", `${SESSIONS}/f1-2025-2026-04-22T11-42-43-029Z/fixture.json`) },
  { game: "acc", frames: () => recordingFrames("acc", `${SESSIONS}/acc-2026-04-23T16-42-16-158Z/fixture.json`) },
  { game: "iracing", frames: () => iracingFramesFromIbt(`${SESSIONS}/iracing-navarra-mx5-2026-10-19.ibt`) },
  { game: "lmu", frames: () => recordingFrames("lmu", `${SESSIONS}/lmu-2026-10-22T21-59-41-929Z/fixture.json`) },
  // The first Forza lap of this recording is only a few seconds long.
  { game: "fm-2023", lap: 2, frames: () => recordingFrames("fm-2023", `${SESSIONS}/fm-2023-2026-04-09T21-55-03-186Z/fixture.json`) },
];

const output = process.argv[2];
if (!output) throw new Error("Pass the path of the JSON file to write");
await initDb();
initGameAdapters();
initServerGameAdapters();
const pool = createBackendWorkerPool({ size: 3 });
installWorkerPool(pool);
const recorded = [];
for (const { game, frames, lap: lapIndex = 0 } of RECORDINGS) {
  const capture = await recordCapture(game, frames(), { lapLimit: lapIndex + 1 });
  const { lapId } = capture.laps[lapIndex]!;
  const [lap] = await db.select({ sessionId: laps.sessionId }).from(laps).where(eq(laps.id, lapId));
  recorded.push({ game, sessionId: lap!.sessionId, lapId });
}
await runUserCompressionNow();
installWorkerPool(null);
await pool.close();
await writeFile(output, JSON.stringify(recorded));
process.exit(0);
