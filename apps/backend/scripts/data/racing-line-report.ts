#!/usr/bin/env bun
/**
 * Writes a self-contained HTML report comparing racing-line solver approaches with every
 * recorded lap: lines on the track map, brake / apex / full-throttle points, and per-corner
 * brake and throttle deltas between each lap and a chosen reference approach.
 *
 * Usage:
 *   bun apps/backend/scripts/data/racing-line-report.ts                       # all laps → data/racing-line-report.html
 *   bun apps/backend/scripts/data/racing-line-report.ts --ids 1,2,3 -o x.html # specific laps, custom output
 *
 * Speeds come from the personal grip envelope fitted to each car's basis laps on the
 * track when there is enough data, otherwise from GT3 limits. Every recorded lap is still
 * drawn; only basis laps chosen the same way the app chooses them fit the envelope. Tracks
 * without closed track edges get no solved lines; their laps are compared against the
 * fastest complete recorded lap instead.
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { getLapsByIds, getLapsRaw } from "@raceiq/backend-core/db/lap-read-queries";
import { buildRacingLineReport } from "@raceiq/backend-core/racing-line/report";
import { stopMaintenanceTasks } from "@raceiq/backend-core/telemetry/live-pipeline";
import { closeDb } from "@raceiq/db";
import { initDb } from "@raceiq/db/init";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "../../src/games/init";

initGameAdapters();
initServerGameAdapters();

const MIN_FRAMES = 30;

const args = process.argv.slice(2);
let ids: number[] | undefined;
let output = resolve(process.env.DATA_DIR ?? "data", "racing-line-report.html");
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--ids" && args[i + 1]) ids = args[++i].split(",").map(Number).filter((n) => !Number.isNaN(n));
  else if ((args[i] === "-o" || args[i] === "--output") && args[i + 1]) output = resolve(args[++i]);
}

let exitCode = 0;
try {
  await initDb();
  const laps = (await getLapsByIds(ids ?? (await getLapsRaw()).map((lap) => lap.id))).filter((lap) => lap.trackId && lap.telemetry.length >= MIN_FRAMES);
  const html = await buildRacingLineReport(laps);
  writeFileSync(output, html);
  console.log(`Wrote ${new Set(laps.map((lap) => `${lap.gameId}|${lap.trackId}|${lap.carId}`)).size} car/track entries → ${output}`);
} catch (e: unknown) {
  console.error(`Error: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
  exitCode = 1;
} finally {
  stopMaintenanceTasks();
  closeDb();
}
process.exitCode = exitCode;
