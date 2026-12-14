import { readAMS2DumpFrames } from "@raceiq/capture-formats/ams2/dump";
import { readFileSync } from "node:fs";
import { inArray } from "drizzle-orm";
import { db } from "@raceiq/db";
import { sessions } from "@raceiq/db/schema";
import { deleteRacingLineCache } from "@raceiq/db/racing-line-cache-queries";
import { removeRacingLineSvg } from "@raceiq/backend-core/racing-line/svg";
import { importSessionBin } from "@raceiq/backend-core/session-capture/import-capture";
import { deleteSession } from "@raceiq/backend-core/db/session-queries";
import { decompressIfGzipSync } from "@raceiq/capture-formats/session/framing";
import { createSessionAnalyseRoutes } from "@raceiq/session-analyse/server";
import { convertSeedFramesToSparse } from "@raceiq/tooling-data/data/seed-capture-conversion";
import type { GameId } from "@raceiq/shared/games/ids";
import type { PersonalRacingLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import { lapSetHash, loadRacingLineBuildInput, selectBasisLaps } from "@raceiq/backend-core/racing-line/build";
import type { RacingLineBuildInput } from "@raceiq/backend-core/racing-line/solve";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { setRacingLineBuildRunner } from "@raceiq/backend-core/racing-line/worker";
import { buildRacingLineOnPool } from "@raceiq/lap-replay/server/racing-line-job";
import { initServerGameAdapters } from "../../src/games/init";
import { seedCaptureFrames } from "./seed-capture";

initGameAdapters();
initServerGameAdapters();
setRacingLineBuildRunner(buildRacingLineOnPool);

const SESSIONS_DIR = "packages/test-fixtures/artifacts/sessions";

export const RACING_LINE_FIXTURES = {
  acc: { gameId: "acc", file: "acc-2026-04-23T16-42-16-158Z.bin.gz" },
  "ac-evo": { gameId: "ac-evo", file: "session-ac-evo-mid-2026-04-21T20-24-34-810Z.bin.gz" },
  "fm-2023": { gameId: "fm-2023", file: "fm-2023-2026-04-09T21-55-03-186Z.bin.gz" },
  "f1-2025": { gameId: "f1-2025", file: "f1-2025-2026-04-09T21-34-10-190Z.bin.gz" },
  ams2: { gameId: "ams2", file: "ams2-time-trial.bin.gz" },
} as const satisfies Record<string, { gameId: GameId; file: string }>;

export type RacingLineFixtureName = keyof typeof RACING_LINE_FIXTURES;

interface ImportedLap {
  lapId: number;
  sessionId: number;
  lapNumber: number;
  lapTime: number;
  isValid: boolean;
}

export interface ImportedFixture {
  gameId: GameId;
  trackId: string;
  carId: string;
  sessionIds: number[];
  laps: ImportedLap[];
  dispose(): Promise<void>;
}

const converted = new Map<string, Promise<{ path: string; cleanup(): void }>>();

function convertedFixture(name: RacingLineFixtureName) {
  let pending = converted.get(name);
  if (!pending) {
    const { gameId, file } = RACING_LINE_FIXTURES[name];
    const path = `${SESSIONS_DIR}/${file}`;
    const frames = gameId === "ams2" ? readAMS2DumpFrames(path) : seedCaptureFrames(decompressIfGzipSync(Buffer.from(readFileSync(path))));
    pending = convertSeedFramesToSparse(gameId, frames);
    process.once("exit", () => void pending?.then((value) => value.cleanup()));
    converted.set(name, pending);
  }
  return pending;
}

export async function clearRacingLineCache(gameId: GameId, trackId: string, carId: string): Promise<void> {
  const filePath = await deleteRacingLineCache({ gameId, trackId, carId });
  if (filePath) await removeRacingLineSvg(filePath);
}

export async function importRacingLineFixture(name: RacingLineFixtureName): Promise<ImportedFixture> {
  const { gameId } = RACING_LINE_FIXTURES[name];
  const { path } = await convertedFixture(name);
  const imported = await importSessionBin(readFileSync(path), gameId, { requireLaps: true, notifyDriverProfile: false });
  const sessionIds = [...new Set(imported.laps.map((lap) => lap.sessionId))];
  const rows = sessionIds.length ? await db.select({ id: sessions.id, trackId: sessions.trackId, carId: sessions.carId }).from(sessions).where(inArray(sessions.id, sessionIds)).all() : [];
  const first = rows[0];
  if (!first) throw new Error(`${name}: import produced no session`);
  const trackId = String(first.trackId);
  const carId = String(first.carId);
  return {
    gameId,
    trackId,
    carId,
    sessionIds,
    laps: imported.laps.map((lap) => ({ lapId: lap.lapId, sessionId: lap.sessionId, lapNumber: lap.lapNumber, lapTime: lap.lapTime, isValid: lap.isValid })),
    async dispose() {
      await clearRacingLineCache(gameId, trackId, carId);
      for (const id of sessionIds) await deleteSession(id);
    },
  };
}

const racingLineApp = createSessionAnalyseRoutes(async () => []);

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

export async function racingLineBuildInput(gameId: GameId, trackId: string, carId: string): Promise<RacingLineBuildInput> {
  const basis = await selectBasisLaps(gameId, trackId, carId);
  const input = await loadRacingLineBuildInput(gameId, trackId, basis.map((lap) => lap.id), lapSetHash(basis));
  if (!("lapIds" in input)) throw new Error(`no build input: ${JSON.stringify(input)}`);
  return input;
}
