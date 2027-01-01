import { afterAll, beforeAll } from "bun:test";
import { readFileSync } from "node:fs";
import { inArray } from "drizzle-orm";
import { db } from "@raceiq/db";
import { sessions } from "@raceiq/db/schema";
import { deleteRacingLineCache } from "@raceiq/db/racing-line-cache-queries";
import { removeRacingLineSvg } from "@raceiq/backend-core/racing-line/svg";
import { importSessionBin } from "@raceiq/backend-core/session-capture/import-capture";
import { deleteSession } from "@raceiq/backend-core/db/session-queries";
import { createSessionAnalyseRoutes } from "@raceiq/session-analyse/server";
import { computeReviewLineSpread } from "@raceiq/session-analyse/server/line-spread";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapClassification } from "@raceiq/shared/racing/lap-classification";
import type { PersonalRacingLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { setRacingLineBuildRunner } from "@raceiq/backend-core/racing-line/worker";
import { buildRacingLineOnPool } from "@raceiq/lap-replay/server/racing-line-job";
import { lapWorkerJobs } from "@raceiq/lap-replay/server/lap-worker-jobs";
import { runWorkerJobsInline } from "@raceiq/worker-pool/client";
import { initServerGameAdapters } from "../../src/games/init";
import { convertedRacingLineFixture, RACING_LINE_FIXTURES, type RacingLineFixtureName } from "./racing-line-captures";
import { attributeSessionToSelf } from "@raceiq/backend-core/test-support/self-attribution";

initGameAdapters();
initServerGameAdapters();

/** Each test file calls this itself: hooks at the top of a shared module only run for the first file that imports it. */
export function runRacingLineBuildsInline(): void {
  beforeAll(() => {
    setRacingLineBuildRunner(buildRacingLineOnPool);
    runWorkerJobsInline(lapWorkerJobs);
  });
  afterAll(() => runWorkerJobsInline(null));
}

interface ImportedLap {
  lapId: number;
  sessionId: number;
  lapNumber: number;
  lapTime: number;
  isValid: boolean;
  classification: LapClassification | null;
}

export interface ImportedFixture {
  gameId: GameId;
  trackId: string;
  carId: string;
  sessionIds: number[];
  laps: ImportedLap[];
  dispose(): Promise<void>;
}

export async function clearRacingLineCache(gameId: GameId, trackId: string, carId: string): Promise<void> {
  const filePath = await deleteRacingLineCache({ gameId, trackId, carId });
  if (filePath) await removeRacingLineSvg(filePath);
}

export async function importRacingLineFixture(name: RacingLineFixtureName): Promise<ImportedFixture> {
  const { gameId } = RACING_LINE_FIXTURES[name];
  const { path } = await convertedRacingLineFixture(name);
  const imported = await importSessionBin(readFileSync(path), gameId, { requireLaps: true, notifyDriverProfile: false });
  const sessionIds = [...new Set(imported.laps.map((lap) => lap.sessionId))];
  const rows = sessionIds.length ? await db.select({ id: sessions.id, trackId: sessions.trackId, carId: sessions.carId }).from(sessions).where(inArray(sessions.id, sessionIds)).all() : [];
  const first = rows[0];
  if (!first) throw new Error(`${name}: import produced no session`);
  for (const id of sessionIds) await attributeSessionToSelf(id);
  const trackId = String(first.trackId);
  const carId = String(first.carId);
  return {
    gameId,
    trackId,
    carId,
    sessionIds,
    laps: imported.laps.map((lap) => ({ lapId: lap.lapId, sessionId: lap.sessionId, lapNumber: lap.lapNumber, lapTime: lap.lapTime, isValid: lap.isValid, classification: lap.classification })),
    async dispose() {
      await clearRacingLineCache(gameId, trackId, carId);
      for (const id of sessionIds) await deleteSession(id);
    },
  };
}

const racingLineApp = createSessionAnalyseRoutes((input) => computeReviewLineSpread(input, async () => []));

export function getRacingLine(gameId: GameId | null, trackId: string, carId: string) {
  return racingLineApp.request(`/api/racing-line?trackId=${encodeURIComponent(trackId)}&carId=${encodeURIComponent(carId)}`, {
    headers: gameId ? { "X-Game-Id": gameId } : {},
  });
}

export async function fetchRacingLine(gameId: GameId, trackId: string, carId: string): Promise<PersonalRacingLine> {
  const response = await getRacingLine(gameId, trackId, carId);
  if (response.status !== 200) throw new Error(`racing-line ${response.status}`);
  return (await response.json()) as PersonalRacingLine;
}

export function getLapRacingLine(gameId: GameId | null, lapId: number | string) {
  return racingLineApp.request(`/api/laps/${lapId}/racing-line`, { headers: gameId ? { "X-Game-Id": gameId } : {} });
}

export async function pollRacingLine(
  gameId: GameId,
  trackId: string,
  carId: string,
  until: (line: PersonalRacingLine) => boolean = (line) => line.status !== "computing",
  timeoutMs = 60_000,
): Promise<PersonalRacingLine> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const line = await fetchRacingLine(gameId, trackId, carId);
    if (until(line)) return line;
    if (Date.now() > deadline) throw new Error(`racing line still ${line.status} after ${timeoutMs}ms`);
    // The build runs in a real worker thread; there is no event to await.
    await Bun.sleep(100);
  }
}
