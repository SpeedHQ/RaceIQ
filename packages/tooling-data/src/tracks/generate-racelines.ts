/**
 * Writes the minimum-curvature racing line for every bundled track, AMS2 layout and AC Evo
 * free-roam route, to packages/shared/data/tracks/<game>/generated-racelines.json.
 * Lines are stored as positions across the served edge stations, so rerun after any boundary
 * data change; the generated-racelines test fails while a corridor has no matching line.
 *
 * Usage: bun run tracks:racelines
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { bundledTrackDir } from "@raceiq/game-catalogs/racing/tracks/resolve-name";
import { GENERATED_RACELINES_FILE, type GeneratedRacelines } from "@raceiq/game-catalogs/racing/tracks/geometry/generated-raceline";
import { minimumCurvatureLine } from "@raceiq/shared/racing/tracks/racing-line";
import { racingLineCorridors } from "./racing-line-corridors";
import { stationFractions } from "./station-fractions";

const MARGIN = 1.2;

const files = new Map<string, GeneratedRacelines>();
let written = 0;
for (const corridor of racingLineCorridors()) {
  const solved = minimumCurvatureLine(corridor.leftEdge, corridor.rightEdge, { margin: MARGIN, closed: corridor.closed });
  const t = stationFractions(corridor.leftEdge, corridor.rightEdge, solved.points, corridor.closed).map((value) => (value < 0 ? -1 : Math.round(value * 1000)));
  let file = files.get(corridor.gameId);
  if (!file) files.set(corridor.gameId, (file = { margin: MARGIN, lines: {} }));
  file.lines[corridor.key] = { stations: corridor.leftEdge.length, t };
  written++;
}

for (const [gameId, file] of files) {
  const keys = Object.keys(file.lines).sort();
  const body = keys.map((key) => `    ${JSON.stringify(key)}: ${JSON.stringify(file.lines[key])}`).join(",\n");
  mkdirSync(bundledTrackDir(gameId), { recursive: true });
  writeFileSync(resolve(bundledTrackDir(gameId), GENERATED_RACELINES_FILE), `{\n  "margin": ${file.margin},\n  "lines": {\n${body}\n  }\n}\n`);
  console.log(`${gameId}: ${keys.length} lines`);
}
console.log(`${written} racing lines written`);
