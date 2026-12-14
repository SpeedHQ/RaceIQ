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

const mod = (value: number, length: number) => ((value % length) + length) % length;

function searchRange(hint: number, count: number) {
  return hint < 0 ? { from: 0, to: count - 1 } : { from: hint - 40, to: hint + 40 };
}

function segmentIntersection(origin: Point, dx: number, dz: number, a: Point, b: Point) {
  const ex = b.x - a.x, ez = b.z - a.z, den = dx * ez - dz * ex;
  if (Math.abs(den) < 1e-9) return null;
  const rx = a.x - origin.x, rz = a.z - origin.z;
  const t = (rx * ez - rz * ex) / den;
  const u = (rx * dz - rz * dx) / den;
  if (Math.abs(u - 0.5) > 0.5 + 1e-6) return null;
  return t;
}

function nearestSegmentHit(right: Point, mx: number, mz: number, dx: number, dz: number, game: Point[], from: number, to: number) {
  const count = game.length;
  let best = Infinity, bestT = 0.5, bestIndex = -1;
  for (let k = from; k <= to; k++) {
    const t = segmentIntersection(right, dx, dz, game[mod(k, count)], game[mod(k + 1, count)]);
    if (t === null) continue;
    const d = Math.hypot(right.x + t * dx - mx, right.z + t * dz - mz);
    if (d < best) { best = d; bestT = t; bestIndex = k; }
  }
  return { best, bestT, bestIndex };
}

function gameFractions(left: Point[], right: Point[], game: Point[]) {
  const n = left.length, count = game.length, out = new Float64Array(n);
  let hint = -1;
  for (let i = 0; i < n; i++) {
    const mx = (left[i].x + right[i].x) / 2, mz = (left[i].z + right[i].z) / 2;
    const dx = left[i].x - right[i].x, dz = left[i].z - right[i].z;
    const { from, to } = searchRange(hint, count);
    const hit = nearestSegmentHit(right[i], mx, mz, dx, dz, game, from, to);
    if (hit.best === Infinity && hint >= 0) { i--; hint = -1; continue; }
    hint = mod(hit.bestIndex, count);
    out[i] = hit.bestT;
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

const sideOf = (fraction: number) => (fraction < 0.3 ? -1 : fraction > 0.7 ? 1 : 0);

function crossings(f: Float64Array) {
  const events: { at: number; dir: number }[] = [];
  let side = 0;
  for (let i = 0; i < f.length; i++) {
    const current = sideOf(f[i]);
    if (current === 0) continue;
    if (side * current < 0) events.push({ at: i, dir: current });
    side = current;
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

interface CorridorFit {
  lapTime: number;
  absSum: number;
  absN: number;
  totalGame: number;
  matched: number;
  extra: number;
  wrong: number;
  straightM: number;
  wrongRuns: number;
}

type CrossingEvent = { at: number; dir: number };

const nearPosition = (a: number, b: number, n: number) => Math.min(Math.abs(a - b), n - Math.abs(a - b)) < 40;

function hasCrossingMatch(event: CrossingEvent, others: readonly CrossingEvent[], n: number) {
  for (const other of others) {
    if (other.dir === event.dir && nearPosition(other.at, event.at, n)) return true;
  }
  return false;
}

function crossingMatchCount(events: readonly CrossingEvent[], others: readonly CrossingEvent[], n: number) {
  let count = 0;
  for (const event of events) if (hasCrossingMatch(event, others, n)) count++;
  return count;
}

function crossingStats(game: Float64Array, generated: Float64Array) {
  const n = generated.length, gameEvents = crossings(game), generatedEvents = crossings(generated);
  const matched = crossingMatchCount(gameEvents, generatedEvents, n);
  return { totalGame: gameEvents.length, matched, extra: generatedEvents.length - crossingMatchCount(generatedEvents, gameEvents, n) };
}

function outsideCount(g: Float64Array) {
  let outside = 0;
  for (const fraction of g) if (!(fraction > -0.15 && fraction < 1.15)) outside++;
  return outside;
}

function meanAbsGap(g: Float64Array, generated: Float64Array, left: Point[], right: Point[]) {
  let sum = 0;
  for (let i = 0; i < generated.length; i++) {
    const width = Math.hypot(left[i].x - right[i].x, left[i].z - right[i].z);
    sum += Math.abs(g[i] - generated[i]) * width;
  }
  return sum;
}

function straightStart(straight: readonly boolean[]) {
  let start = 0;
  while (start < straight.length && straight[start]) start++;
  return start;
}

function straightRunStarts(straight: readonly boolean[]) {
  const n = straight.length, start = straightStart(straight), starts: number[] = [];
  for (let k = 1; k <= n; k++) {
    const index = (start + k) % n;
    if (!straight[index] || straight[(index - 1 + n) % n]) continue;
    starts.push(index);
  }
  return starts;
}

function straightRunLength(straight: readonly boolean[], start: number) {
  const n = straight.length;
  let length = 0;
  while (length < n && straight[(start + length) % n]) length++;
  return length;
}

function straightWrongWeight(generated: Float64Array, game: Float64Array, start: number, length: number) {
  const n = generated.length;
  let weight = 0;
  for (let offset = 0; offset < length; offset++) {
    const index = (start + offset) % n;
    if ((generated[index] - 0.5) * (game[index] - 0.5) < 0 && Math.abs(generated[index] - game[index]) > 0.35) weight += 3;
  }
  return weight;
}

function straightWrongSide(left: Point[], right: Point[], generated: Float64Array, game: Float64Array) {
  const straight = straightFlags(left, right);
  let wrong = 0, straightM = 0, wrongRuns = 0;
  for (const start of straightRunStarts(straight)) {
    const length = straightRunLength(straight, start);
    if (length * 3 < 200) continue;
    const weight = straightWrongWeight(generated, game, start, length);
    wrong += weight;
    straightM += length * 3;
    if (weight > 60) wrongRuns++;
  }
  return { wrong, straightM, wrongRuns };
}

function corridorFit(corridor: Corridor, straightPenalty: StraightPenalty, costs: ReturnType<typeof lineCosts>): CorridorFit | null {
  const { leftEdge, rightEdge, game } = corridor;
  const line = minimumCurvatureLine(leftEdge, rightEdge, { margin: 1.2, closed: true, straightPenalty, costs });
  const g = gameFractions(line.left, line.right, game), c = line.fractions, n = c.length;
  if (outsideCount(g) > n * 0.05) return null;
  const crossingsFit = crossingStats(g, c), straightFit = straightWrongSide(line.left, line.right, c, g);
  return {
    lapTime: speedProfile(line.points).lapTime,
    absSum: meanAbsGap(g, c, line.left, line.right),
    absN: n,
    totalGame: crossingsFit.totalGame,
    matched: crossingsFit.matched,
    extra: crossingsFit.extra,
    ...straightFit,
  };
}

function lineCosts(axes: CostAxes) {
  const active = Math.max(axes.speedExponent, axes.lengthWeight, axes.exitGain) > 0;
  return active ? { limits: GT3_LIMITS, ...axes } : undefined;
}

function emptyFit(): CorridorFit {
  return { lapTime: 0, absSum: 0, absN: 0, totalGame: 0, matched: 0, extra: 0, wrong: 0, straightM: 0, wrongRuns: 0 };
}

function addFit(totals: CorridorFit, fit: CorridorFit): CorridorFit {
  return {
    lapTime: totals.lapTime + fit.lapTime,
    absSum: totals.absSum + fit.absSum,
    absN: totals.absN + fit.absN,
    totalGame: totals.totalGame + fit.totalGame,
    matched: totals.matched + fit.matched,
    extra: totals.extra + fit.extra,
    wrong: totals.wrong + fit.wrong,
    straightM: totals.straightM + fit.straightM,
    wrongRuns: totals.wrongRuns + fit.wrongRuns,
  };
}

function fitResult(totals: CorridorFit): Fit {
  const recall = totals.matched / totals.totalGame, precision = totals.matched / (totals.matched + totals.extra);
  const wrongSide = totals.wrong / totals.straightM;
  return {
    recall,
    precision,
    meanAbs: totals.absSum / totals.absN,
    wrongSide,
    wrongRuns: totals.wrongRuns,
    lapTime: totals.lapTime,
    score: (2 * recall * precision) / (recall + precision) - wrongSide,
  };
}

// One number to rank settings by: crossing F1 minus the share of long straight driven on
// the wrong half of the road, so both missed crossings and straight-line drift cost.
function evaluate(straightPenalty: StraightPenalty, axes: CostAxes): Fit {
  const costs = lineCosts(axes);
  let totals = emptyFit();
  for (const corridor of corridors) {
    const fit = corridorFit(corridor, straightPenalty, costs);
    if (!fit) continue;
    totals = addFit(totals, fit);
  }
  return fitResult(totals);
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
