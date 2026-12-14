/**
 * Calibration report: the generated minimum-curvature line against the game's own racing
 * line on every bundled track that ships one. Use it when tuning the solver's straight-road
 * sideways-travel penalty.
 *
 * - recall: game side-to-side crossings the generated line also makes (within ~120 m)
 * - precision: generated crossings the game line also makes
 * - meanAbs: mean lateral gap between the two lines in metres
 * - long-straight wrong-side: share of straight road (runs ≥ 200 m) where the generated
 *   line sits on the opposite half of the road from the game line, and runs with > 60 m of it
 *
 * Usage: bun run tracks:racing-line-compare            # current solver defaults
 *        bun run tracks:racing-line-compare --sweep    # grid over weight and minimum straight length, ranked by score
 *        bun run tracks:racing-line-compare --sweep --weights 0.0005,0.001 --lengths 250 \
 *          --skip-after-exit 0,50 --skip-before-entry 0,50   # any grid axis as a comma list
 *        bun run tracks:racing-line-compare --sweep --weights 0 --length-weights 0.001,0.01 --length-mode spare \
 *          --exit-gains 0,1 --speed-exponents 0   # speed-profile costs (LineCosts) on a GT3 profile;
 *          --length-mode all|spare|both picks length everywhere, only where grip is spare, or both
 *
 * score = crossing F1 (recall/precision) minus the long-straight wrong-side share.
 * lapTime: summed GT3 quasi-steady lap time over every scored line, a sanity check that a
 * better-matching line is not a slower one.
 */

import { acEvoTrackGeometry } from "@raceiq/game-ac-evo/track-geometry";
import { accTrackGeometry } from "@raceiq/game-acc/track-geometry";
import { forzaTrackGeometry } from "@raceiq/game-fm-2023/track-geometry";
import { f1TrackGeometry } from "@raceiq/game-f1-2025/track-geometry";
import { lmuTrackGeometry } from "@raceiq/game-lmu/track-geometry";
import type { Point } from "@raceiq/shared/racing/tracks/geometry/types";
import { DEFAULT_STRAIGHT_PENALTY, GT3_LIMITS, minimumCurvatureLine, speedProfile, type LineCosts, type StraightPenalty } from "@raceiq/shared/racing/tracks/racing-line";
import { racingLineCorridors } from "./racing-line-corridors";

const geometries: Record<string, { raceLine(id: string): Point[] | null }> = {
  acc: accTrackGeometry, "ac-evo": acEvoTrackGeometry, "fm-2023": forzaTrackGeometry, "f1-2025": f1TrackGeometry, lmu: lmuTrackGeometry,
};

function gameFractions(left: Point[], right: Point[], game: Point[]) {
  const n = left.length, m = game.length, out = new Float64Array(n);
  let hint = -1;
  for (let i = 0; i < n; i++) {
    const mx = (left[i].x + right[i].x) / 2, mz = (left[i].z + right[i].z) / 2;
    const dx = left[i].x - right[i].x, dz = left[i].z - right[i].z;
    let best = Infinity, bt = 0.5, bi = hint;
    const from = hint < 0 ? 0 : hint - 40, to = hint < 0 ? m - 1 : hint + 40;
    for (let k = from; k <= to; k++) {
      const a = game[((k % m) + m) % m], b = game[(((k + 1) % m) + m) % m];
      const ex = b.x - a.x, ez = b.z - a.z, den = dx * ez - dz * ex;
      if (Math.abs(den) < 1e-9) continue;
      const rx = a.x - right[i].x, rz = a.z - right[i].z;
      const t = (rx * ez - rz * ex) / den, u = (rx * dz - rz * dx) / den;
      if (u < -1e-6 || u > 1 + 1e-6) continue;
      const d = Math.hypot(right[i].x + t * dx - mx, right[i].z + t * dz - mz);
      if (d < best) { best = d; bt = t; bi = k; }
    }
    if (best === Infinity && hint >= 0) { i--; hint = -1; continue; }
    hint = ((bi % m) + m) % m;
    out[i] = bt;
  }
  return out;
}

function straightFlags(left: Point[], right: Point[]) {
  const n = left.length;
  const mid = right.map((p, i) => ({ x: (p.x + left[i].x) / 2, z: (p.z + left[i].z) / 2 }));
  const at = (k: number) => ((k % n) + n) % n;
  const heading = (k: number) => Math.atan2(mid[at(k + 1)].z - mid[at(k)].z, mid[at(k + 1)].x - mid[at(k)].x);
  return Array.from({ length: n }, (_, k) => {
    let arc = 0;
    for (let m = k - 10; m < k + 10; m++) arc += Math.hypot(mid[at(m)].x - mid[at(m + 1)].x, mid[at(m)].z - mid[at(m + 1)].z);
    const turn = heading(k + 10) - heading(k - 10);
    return Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn))) * 1500 < arc;
  });
}

function crossings(f: Float64Array) {
  const events: { at: number; dir: number }[] = [];
  let side = 0;
  for (let i = 0; i < f.length; i++) {
    const s = f[i] < 0.3 ? -1 : f[i] > 0.7 ? 1 : 0;
    if (s === 0) continue;
    if (side !== 0 && s !== side) events.push({ at: i, dir: s });
    side = s;
  }
  return events;
}

interface Corridor { label: string; leftEdge: Point[]; rightEdge: Point[]; game: Point[] }

const corridors: Corridor[] = [];
for (const corridor of racingLineCorridors()) {
  if (!corridor.hasNativeLine || !corridor.trackId) continue;
  const game = geometries[corridor.gameId]?.raceLine(corridor.trackId);
  if (game && game.length >= 10) corridors.push({ label: `${corridor.gameId}/${corridor.key}`, leftEdge: corridor.leftEdge, rightEdge: corridor.rightEdge, game });
}

interface Fit { recall: number; precision: number; meanAbs: number; wrongSide: number; wrongRuns: number; lapTime: number; score: number }

type CostAxes = Required<Omit<LineCosts, "limits">>;
const NO_COSTS: CostAxes = { speedExponent: 0, lengthWeight: 0, lengthWhereGripSpare: false, exitGain: 0 };

// One number to rank settings by: crossing F1 minus the share of long straight driven on
// the wrong half of the road, so both missed crossings and straight-line drift cost.
function evaluate(straightPenalty: StraightPenalty, axes: CostAxes): Fit {
  const active = axes.speedExponent > 0 || axes.lengthWeight > 0 || axes.exitGain > 0;
  const costs = active ? { limits: GT3_LIMITS, ...axes } : undefined;
  let totalGame = 0, matched = 0, extra = 0, absSum = 0, absN = 0, lapTime = 0;
  let wrong = 0, straightM = 0, wrongRuns = 0;
  for (const { leftEdge, rightEdge, game } of corridors) {
    const line = minimumCurvatureLine(leftEdge, rightEdge, { margin: 1.2, closed: true, straightPenalty, costs });
    const g = gameFractions(line.left, line.right, game), c = line.fractions, n = c.length;
    let outside = 0;
    for (let i = 0; i < n; i++) if (!(g[i] > -0.15 && g[i] < 1.15)) outside++;
    if (outside > n * 0.05) continue;
    lapTime += speedProfile(line.points).lapTime;
    const width = (i: number) => Math.hypot(line.left[i].x - line.right[i].x, line.left[i].z - line.right[i].z);
    for (let i = 0; i < n; i++) absSum += Math.abs(g[i] - c[i]) * width(i);
    absN += n;
    const near = (a: number, b: number) => Math.min(Math.abs(a - b), n - Math.abs(a - b));
    const ge = crossings(g), ce = crossings(c);
    totalGame += ge.length;
    matched += ge.filter((e) => ce.some((x) => x.dir === e.dir && near(x.at, e.at) < 40)).length;
    extra += ce.filter((x) => !ge.some((e) => e.dir === x.dir && near(x.at, e.at) < 40)).length;
    const straight = straightFlags(line.left, line.right);
    let start = 0;
    while (start < n && straight[start]) start++;
    for (let k = 1; k <= n; k++) {
      const i0 = (start + k) % n;
      if (!straight[i0] || straight[(i0 - 1 + n) % n]) continue;
      let len = 0;
      while (straight[(i0 + len) % n] && len < n) len++;
      if (len * 3 < 200) continue;
      let w = 0;
      for (let o = 0; o < len; o++) {
        const i = (i0 + o) % n;
        if ((c[i] - 0.5) * (g[i] - 0.5) < 0 && Math.abs(c[i] - g[i]) > 0.35) w += 3;
      }
      wrong += w; straightM += len * 3;
      if (w > 60) wrongRuns++;
    }
  }
  const recall = matched / totalGame, precision = matched / (matched + extra), wrongSide = wrong / straightM;
  return { recall, precision, meanAbs: absSum / absN, wrongSide, wrongRuns, lapTime, score: (2 * recall * precision) / (recall + precision) - wrongSide };
}

const row = (p: StraightPenalty, a: CostAxes, f: Fit) =>
  `speed^${a.speedExponent}  length ${a.lengthWeight}${a.lengthWhereGripSpare ? " (spare grip)" : ""}  exit ${a.exitGain}  lapTime ${f.lapTime.toFixed(1)} s  weight ${String(p.weight).padEnd(7)} minLength ${String(p.minLength).padStart(4)} m  skipAfterExit ${String(p.skipAfterExit).padStart(3)} m  skipBeforeEntry ${String(p.skipBeforeEntry).padStart(3)} m  score ${f.score.toFixed(4)}  recall ${f.recall.toFixed(3)}  precision ${f.precision.toFixed(3)}  meanAbs ${f.meanAbs.toFixed(3)} m  wrong-side ${(f.wrongSide * 100).toFixed(2)}%  runs>60m ${f.wrongRuns}`;

if (!process.argv.includes("--sweep")) {
  console.log(row(DEFAULT_STRAIGHT_PENALTY, NO_COSTS, evaluate(DEFAULT_STRAIGHT_PENALTY, NO_COSTS)));
} else {
  const grid = (flag: string, fallback: number[]) => {
    const at = process.argv.indexOf(flag);
    return at < 0 ? fallback : process.argv[at + 1].split(",").map(Number);
  };
  const weights = grid("--weights", [0, 0.0001, 0.0002, 0.0003, 0.0005, 0.0007, 0.001, 0.0015, 0.002, 0.003]);
  const lengths = grid("--lengths", [0, 100, 150, 200, 250, 300, 400]);
  const afterExit = grid("--skip-after-exit", [0]);
  const beforeEntry = grid("--skip-before-entry", [0]);
  const axes: CostAxes[] = [];
  const modeAt = process.argv.indexOf("--length-mode");
  const mode = modeAt < 0 ? "all" : process.argv[modeAt + 1];
  const spareModes = mode === "both" ? [false, true] : [mode === "spare"];
  for (const speedExponent of grid("--speed-exponents", [0])) {
    for (const lengthWeight of grid("--length-weights", [0])) {
      for (const lengthWhereGripSpare of lengthWeight === 0 ? [false] : spareModes) {
        for (const exitGain of grid("--exit-gains", [0])) axes.push({ speedExponent, lengthWeight, lengthWhereGripSpare, exitGain });
      }
    }
  }
  const results: { penalty: StraightPenalty; costs: CostAxes; fit: Fit }[] = [];
  for (const costs of axes) for (const weight of weights) {
    for (const minLength of weight === 0 ? [0] : lengths) {
      for (const skipAfterExit of weight === 0 ? [0] : afterExit) {
        for (const skipBeforeEntry of weight === 0 ? [0] : beforeEntry) {
          const penalty = { weight, minLength, skipAfterExit, skipBeforeEntry };
          const fit = evaluate(penalty, costs);
          results.push({ penalty, costs, fit });
          console.log(row(penalty, costs, fit));
        }
      }
    }
  }
  results.sort((a, b) => b.fit.score - a.fit.score);
  console.log("\nBest by score:");
  for (const { penalty, costs, fit } of results.slice(0, 10)) console.log(row(penalty, costs, fit));
}
