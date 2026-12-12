import { accRecordingSupport } from "@raceiq/game-acc/test-support/recordings";
import { acEvoRecordingSupport } from "@raceiq/game-ac-evo/test-support/recordings";
import { f1RecordingSupport } from "@raceiq/game-f1-2025/test-support/recordings";
import { fmRecordingSupport } from "@raceiq/game-fm-2023/test-support/recordings";
import { iracingRecordingSupport } from "@raceiq/game-iracing/test-support/recordings";
import { lmuRecordingSupport } from "@raceiq/game-lmu/test-support/recordings";
/**
 * Usage: bun apps/backend/scripts/telemetry/recordings/probe-recording.ts <gameId> [path]
 *
 * If path is omitted, uses the latest recording for that game:
 *   bun apps/backend/scripts/telemetry/recordings/probe-recording.ts acc
 *   bun apps/backend/scripts/telemetry/recordings/probe-recording.ts f1-2025 packages/test-fixtures/artifacts/sessions/dump.bin
 */
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "../../../src/games/init";
import { parseDump } from "@raceiq/test-support/recordings/parse-dump";
import type { RecordingGameSupport } from "@raceiq/test-support/recordings/parse-dump";
import type { GameId } from "@raceiq/shared/games/ids";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

const recordingGames: Partial<Record<GameId, RecordingGameSupport>> = {
  "acc": accRecordingSupport,
  "ac-evo": acEvoRecordingSupport,
  "f1-2025": f1RecordingSupport,
  "fm-2023": fmRecordingSupport,
  "iracing": iracingRecordingSupport,
  "lmu": lmuRecordingSupport,
};

const gameId = process.argv[2] as GameId;
if (!gameId) {
  console.error("Usage: bun apps/backend/scripts/telemetry/recordings/probe-recording.ts <gameId> [path]");
  process.exit(1);
}

function latestForGame(gameId: string): string | null {
  if (gameId === "acc") {
    const dir = "packages/test-fixtures/artifacts/sessions";
    if (!existsSync(dir)) return null;
    const files = readdirSync(dir).filter((f) => f.endsWith(".riqdump") || f.endsWith(".bin")).sort().reverse();
    return files.length > 0 ? join(dir, files[0]) : null;
  }
  const dir = "packages/test-fixtures/artifacts/sessions";
  if (!existsSync(dir)) return null;
  const sessions = readdirSync(dir).sort().reverse();
  for (const session of sessions) {
    const p = join(dir, session, "dump.bin");
    if (existsSync(p)) return p;
  }
  return null;
}

const path = process.argv[3] ?? latestForGame(gameId);
if (!path || !existsSync(path)) {
  console.error(`No recording found for ${gameId}. Run: bun run dev:record:${gameId === "fm-2023" ? "fm" : gameId}`);
  process.exit(1);
}

console.error(`Probing: ${path}`);
initGameAdapters();
initServerGameAdapters();
const support = recordingGames[gameId];
if (!support) throw new Error(`No probe fixture support for ${gameId}; use native session replay.`);
const laps = await parseDump(support, path);
console.log(JSON.stringify(laps, null, 2));
