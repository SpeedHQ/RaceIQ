/**
 * Solver budget check: minimum-curvature line over every bundled ACC, AC Evo and FM 2023
 * track that ships boundaries. Exits non-zero when a track exceeds the time budget or
 * leaves the corridor.
 *
 * Usage: bun run tracks:racing-line-bench
 */

import { getAcEvoTracks } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { getAccTracks } from "@raceiq/game-acc-metadata/racing/tracks/catalogs/acc";
import { fmTrackCatalog } from "@raceiq/game-fm-2023-metadata/racing/tracks/catalogs/fm";
import { getTrackBoundariesById } from "@raceiq/game-catalogs/racing/tracks/geometry/extracted";
import { minimumCurvatureLine } from "@raceiq/shared/racing/tracks/racing-line";

const BUDGET_MS = 2000;
const MARGIN = 1.2;

const trackIds: Record<string, string[]> = {
  acc: [...getAccTracks().keys()].map(String),
  "ac-evo": [...getAcEvoTracks().keys()],
  "fm-2023": [...fmTrackCatalog.keys()].map(String),
};

function maxViolation(line: ReturnType<typeof minimumCurvatureLine>) {
  let worst = 0;
  for (let i = 0; i < line.points.length; i++) {
    const width = Math.hypot(line.left[i].x - line.right[i].x, line.left[i].z - line.right[i].z);
    const slack = width > 2 * MARGIN ? MARGIN / width : 0.5;
    const t = line.fractions[i];
    worst = Math.max(worst, (slack - t) * width, (t - (1 - slack)) * width);
  }
  return worst;
}

let failures = 0;
const rows: { label: string; stations: number; ms: number; violation: number }[] = [];
for (const [gameId, ids] of Object.entries(trackIds)) {
  for (const trackId of ids) {
    const boundary = getTrackBoundariesById(trackId, gameId);
    if (!boundary || boundary.leftEdge.length < 10 || boundary.leftEdge.length !== boundary.rightEdge.length) continue;
    const started = performance.now();
    let line: ReturnType<typeof minimumCurvatureLine>;
    try {
      line = minimumCurvatureLine(boundary.leftEdge, boundary.rightEdge, { margin: MARGIN });
    } catch (error) {
      console.log(`${gameId} ${trackId}: FAILED ${(error as Error).message}`);
      failures++;
      continue;
    }
    const ms = performance.now() - started;
    const violation = maxViolation(line);
    rows.push({ label: `${gameId}/${trackId}`, stations: line.points.length, ms, violation });
    if (ms > BUDGET_MS || violation > 1e-6) failures++;
  }
}

for (const row of rows) {
  const flag = row.ms > BUDGET_MS || row.violation > 1e-6 ? "  FAIL" : "";
  console.log(`${row.label.padEnd(28)} n=${String(row.stations).padStart(5)} ${row.ms.toFixed(0).padStart(6)} ms  violation ${row.violation.toExponential(1)} m${flag}`);
}
console.log(`\n${rows.length} tracks, ${failures} failing (budget ${BUDGET_MS} ms)`);
if (rows.length === 0) {
  console.log("FAILED: no tracks were benchmarked");
  failures++;
}
process.exit(failures > 0 ? 1 : 0);
