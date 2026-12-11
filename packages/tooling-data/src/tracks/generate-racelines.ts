/**
 * Writes the minimum-curvature racing line for every bundled track and AC Evo free-roam route
 * the game ships no line for, to packages/shared/data/tracks/<game>/generated-racelines.json.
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
import type { Point } from "@raceiq/shared/racing/tracks/geometry/types";
import { racingLineCorridors } from "./racing-line-corridors";

const MARGIN = 1.2;
const SEARCH_BEHIND = 20;
const SEARCH_AHEAD = 80;

/**
 * Where the solved line crosses each edge station's cross-section, right edge 0 to left edge 1.
 * -1 marks a station the line never crosses (a section twisted by doubled-back edge data).
 */
function stationFractions(leftEdge: Point[], rightEdge: Point[], line: Point[], closed: boolean): number[] {
  const m = line.length;
  const segments = closed ? m : m - 1;
  const fractions: number[] = [];
  let cursor = -1;
  for (let i = 0; i < leftEdge.length; i++) {
    const r = rightEdge[i], l = leftEdge[i];
    const sx = l.x - r.x, sz = l.z - r.z;
    const widthSquared = sx * sx + sz * sz;
    // The solver pins open-route ends to mid-road, where the line has no segment to cross.
    if (!(widthSquared > 0) || (!closed && (i === 0 || i === leftEdge.length - 1))) {
      fractions.push(0.5);
      continue;
    }
    if (cursor < 0) {
      let best = Infinity;
      for (let k = 0; k < m; k++) {
        const d = Math.hypot(line[k].x - (r.x + l.x) / 2, line[k].z - (r.z + l.z) / 2);
        if (d < best) { best = d; cursor = k; }
      }
    }
    let found = -1, foundT = 0, foundGap = Infinity;
    for (let o = -SEARCH_BEHIND; o <= SEARCH_AHEAD; o++) {
      const k = closed ? (((cursor + o) % m) + m) % m : cursor + o;
      if (k < 0 || k >= segments) continue;
      const a = line[k], b = line[(k + 1) % m];
      const vx = b.x - a.x, vz = b.z - a.z;
      const denominator = sx * vz - sz * vx;
      if (Math.abs(denominator) < 1e-12) continue;
      const t = ((a.x - r.x) * vz - (a.z - r.z) * vx) / denominator;
      const u = ((a.x - r.x) * sz - (a.z - r.z) * sx) / denominator;
      if (t < 0 || t > 1 || u < 0 || u > 1) continue;
      if (Math.abs(o) < foundGap) { found = k; foundT = t; foundGap = Math.abs(o); }
    }
    if (found < 0) {
      let best = Infinity;
      for (let o = -SEARCH_BEHIND; o <= SEARCH_AHEAD; o++) {
        const k = closed ? (((cursor + o) % m) + m) % m : Math.min(m - 1, Math.max(0, cursor + o));
        const d = Math.hypot(line[k].x - (r.x + l.x) / 2, line[k].z - (r.z + l.z) / 2);
        if (d < best) { best = d; found = k; }
      }
      cursor = found;
      fractions.push(-1);
      continue;
    }
    cursor = found;
    fractions.push(foundT);
  }
  return fractions;
}

const files = new Map<string, GeneratedRacelines>();
let written = 0;
for (const corridor of racingLineCorridors()) {
  if (corridor.hasNativeLine) continue;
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
