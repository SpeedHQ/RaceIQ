/**
 * Solver budget check: minimum-curvature line over every bundled ACC, AC Evo, FM 2023,
 * F1 25, AMS2 and LMU track that ships boundaries, plus AC Evo free-roam routes. Exits
 * non-zero when a corridor exceeds the time budget or the line leaves it.
 *
 * Usage: bun run tracks:racing-line-bench
 */

import { minimumCurvatureLine, type MinCurvatureLine } from "@raceiq/shared/racing/tracks/racing-line";
import { racingLineCorridors } from "./racing-line-corridors";

const BUDGET_MS = 2000;
const MARGIN = 1.2;

// The solver's per-station box already widens the margin for sections crossing an edge at an
// angle and centres the line where the road is too narrow for both margins; measure against it.
function maxViolation(line: MinCurvatureLine) {
  let worst = 0;
  for (let i = 0; i < line.points.length; i++) {
    const width = Math.hypot(line.left[i].x - line.right[i].x, line.left[i].z - line.right[i].z);
    const t = line.fractions[i];
    worst = Math.max(worst, (line.lower[i] - t) * width, (t - line.upper[i]) * width, -t * width, (t - 1) * width);
  }
  return worst;
}

// Free-roam routes join road segments at junctions whose notched edges can leave too little
// room for both margins there; they fail only when the line leaves the road itself.
const tolerance = (closed: boolean) => (closed ? 1e-6 : MARGIN);

let failures = 0;
const rows: { label: string; stations: number; ms: number; violation: number; tolerance: number }[] = [];
for (const corridor of racingLineCorridors()) {
  const started = performance.now();
  let line: MinCurvatureLine;
  try {
    line = minimumCurvatureLine(corridor.leftEdge, corridor.rightEdge, { margin: MARGIN, closed: corridor.closed });
  } catch (error) {
    console.log(`${corridor.gameId} ${corridor.key}: FAILED ${(error as Error).message}`);
    failures++;
    continue;
  }
  const ms = performance.now() - started;
  const violation = maxViolation(line);
  rows.push({ label: `${corridor.gameId}/${corridor.key}`, stations: line.points.length, ms, violation, tolerance: tolerance(corridor.closed) });
  if (ms > BUDGET_MS || violation > tolerance(corridor.closed)) failures++;
}

for (const row of rows) {
  const flag = row.ms > BUDGET_MS || row.violation > row.tolerance ? "  FAIL" : "";
  console.log(`${row.label.padEnd(48)} n=${String(row.stations).padStart(5)} ${row.ms.toFixed(0).padStart(6)} ms  violation ${row.violation.toExponential(1)} m${flag}`);
}
console.log(`\n${rows.length} corridors, ${failures} failing (budget ${BUDGET_MS} ms)`);
if (rows.length === 0) {
  console.log("FAILED: no tracks were benchmarked");
  failures++;
}
process.exit(failures > 0 ? 1 : 0);
