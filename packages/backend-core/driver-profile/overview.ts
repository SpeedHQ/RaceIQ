import type { LapInsight } from "@raceiq/analysis-core/racing/analysis/laps/insights/types";
import { parseTrailBrakeDetail } from "@raceiq/analysis-core/racing/analysis/laps/insights/trail-brake-detail";
import { repeatabilityStats } from "@raceiq/analysis-core/racing/laps/stint-stats";
import type { GameId } from "@raceiq/shared/games/ids";
import {
  DRIVER_TRAIT_IDS,
  type DriverPaceTrend,
  type DriverPaceWindow,
  type DriverProfileCareer,
  type DriverProfileFault,
  type DriverProfileOverview,
  type DriverTrait,
  type DriverTraitId,
  type DriverTraitUnavailableReason,
  type DriverTraitWindow,
} from "@raceiq/shared/racing/driver-profile/overview";
import { isPaceLap, type LapClassification } from "@raceiq/shared/racing/lap-classification";
import { ALL_DETECTOR_IDS, MAX_SEVERITY_WEIGHT, rankWeaknesses, rollUpDetectors, SEVERITY_WEIGHT } from "./detectors";
import { median, round4 } from "./math";
import { paceDirectionFor, relativePacePct } from "./trend";

const DAY_MS = 86_400_000;
const WINDOW_MS = 90 * DAY_MS;
const WEEK_MS = 7 * DAY_MS;
const WEEK_COUNT = Math.ceil((2 * WINDOW_MS) / WEEK_MS);
const MIN_CHECKED_LAPS = 10;
const MIN_SESSIONS = 3;
const MIN_SESSION_LAPS = 3;
const MIN_RACES = 5;
const MIN_PACE_LAPS = 10;
const MAX_FAULTS = 5;
const TRAIL_BRAKE_ID = "driving-trail-brake";

type FaultTraitId = "braking" | "throttle" | "tyre-management";

/** A detector family covers its per-wheel ids, e.g. `tire-lockup` covers `tire-lockup-FL`. */
const TRAIT_DETECTORS: Record<FaultTraitId, readonly string[]> = {
  braking: ["tire-lockup", "driving-brake-traction-loss", "driving-late-braking-overshoot", "driving-coasting", "driving-brake-drag"],
  throttle: ["tire-spin", "driving-throttle-traction-loss", "driving-early-throttle", "driving-binary-throttle", "driving-throttle-micro-lifts"],
  "tyre-management": ["tire-overheat", "tire-core-overheat", "tire-wear-imbalance", "driving-understeer-scrub", "driving-oversteer-slide"],
};

export interface OverviewLap {
  id: number;
  sessionId: number;
  carId: string | null;
  trackId: string | null;
  lapTime: number;
  isValid: boolean;
  classification: LapClassification | null;
  createdAt: string;
}

export interface OverviewLapScan {
  insights: readonly LapInsight[];
  unavailableDetectors: readonly string[];
}

export interface OverviewPaceBest {
  carId: string | null;
  trackId: string | null;
  lapTime: number;
}

export interface OverviewRace {
  createdAt: string;
  finishingPosition: number;
  gridPosition: number;
}

export interface DriverOverviewInput {
  gameId: GameId;
  now: Date;
  career: DriverProfileCareer;
  laps: readonly OverviewLap[];
  /** Current-version cached scans by lap id; a missing entry means unanalysed. */
  scans: ReadonlyMap<number, OverviewLapScan>;
  paceBests: readonly OverviewPaceBest[];
  races: readonly OverviewRace[];
  supportsRacecraft: boolean;
}

interface TimedLap extends OverviewLap {
  atMs: number;
}

interface WindowLaps {
  laps: readonly TimedLap[];
  races: readonly OverviewRace[];
}

interface Measurement extends DriverTraitWindow {
  unavailableReason: DriverTraitUnavailableReason | null;
  topDetector: DriverTrait["topDetector"];
}

/** SQLite `datetime('now')` values carry no zone but are UTC. */
function instantMs(value: string): number {
  return Date.parse(/(?:z|[+-]\d\d:?\d\d)$/i.test(value) ? value : `${value.replace(" ", "T")}Z`);
}

function inFamily(detectorId: string, family: string): boolean {
  return detectorId === family || detectorId.startsWith(`${family}-`);
}

function isUnavailable(scan: OverviewLapScan, detectorId: string): boolean {
  return scan.unavailableDetectors.some((family) => inFamily(detectorId, family));
}

function measured(samples: number, minimum: number, score: () => number, missing: DriverTraitUnavailableReason = "not-enough-evidence"): Measurement {
  return samples >= minimum
    ? { samples, score: Math.round(score()), unavailableReason: null, topDetector: null }
    : { samples, score: null, unavailableReason: missing, topDetector: null };
}

function missingScanReason(samples: number, unanalysed: number, minimum: number): DriverTraitUnavailableReason {
  return unanalysed > 0 && samples + unanalysed >= minimum ? "not-analysed" : "not-enough-evidence";
}

interface DetectorTally {
  label: string;
  weight: number;
  lapsAffected: number;
}

function chooseTopDetector(found: ReadonlyMap<string, DetectorTally>, scans: readonly OverviewLapScan[]): Measurement["topDetector"] {
  const [top] = [...found].sort(([aId, a], [bId, b]) => b.weight - a.weight || b.lapsAffected - a.lapsAffected || aId.localeCompare(bId));
  if (!top) return null;
  const [id, { label, lapsAffected }] = top;
  return { id, label, lapsAffected, lapsChecked: scans.filter((scan) => !isUnavailable(scan, id)).length };
}

function faultTrait(window: WindowLaps, scans: DriverOverviewInput["scans"], families: readonly string[]): Measurement {
  let checked = 0;
  let unanalysed = 0;
  let penalty = 0;
  const found = new Map<string, DetectorTally>();
  const traitScans: OverviewLapScan[] = [];
  for (const lap of window.laps) {
    const scan = scans.get(lap.id);
    if (!scan) {
      unanalysed++;
      continue;
    }
    if (families.every((family) => scan.unavailableDetectors.includes(family))) continue;
    checked++;
    traitScans.push(scan);
    let worst = 0;
    for (const insight of scan.insights) {
      if (!families.some((family) => inFamily(insight.id, family)) || isUnavailable(scan, insight.id)) continue;
      const weight = SEVERITY_WEIGHT[insight.severity];
      worst = Math.max(worst, weight);
      const entry = found.get(insight.id) ?? { label: insight.label, weight: 0, lapsAffected: 0 };
      entry.weight += weight;
      entry.lapsAffected++;
      found.set(insight.id, entry);
    }
    penalty += worst / MAX_SEVERITY_WEIGHT;
  }
  const result = measured(checked, MIN_CHECKED_LAPS, () => 100 * (1 - penalty / checked), missingScanReason(checked, unanalysed, MIN_CHECKED_LAPS));
  if (result.score === null) return result;
  result.topDetector = chooseTopDetector(found, traitScans);
  return result;
}

function trailBraking(window: WindowLaps, scans: DriverOverviewInput["scans"]): Measurement {
  let samples = 0;
  let unanalysed = 0;
  let trailZones = 0;
  let brakeZones = 0;
  for (const lap of window.laps) {
    const scan = scans.get(lap.id);
    if (!scan) {
      unanalysed++;
      continue;
    }
    if (isUnavailable(scan, TRAIL_BRAKE_ID)) continue;
    const insight = scan.insights.find((candidate) => candidate.id === TRAIL_BRAKE_ID);
    const ratio = insight && parseTrailBrakeDetail(insight.detail);
    if (!ratio) continue;
    samples++;
    trailZones += ratio.trailZones;
    brakeZones += ratio.brakeZones;
  }
  return measured(samples, MIN_CHECKED_LAPS, () => (trailZones / brakeZones) * 100, missingScanReason(samples, unanalysed, MIN_CHECKED_LAPS));
}

function consistency(window: WindowLaps): Measurement {
  const sessions = new Map<string, number[]>();
  for (const lap of window.laps) {
    if (!lap.isValid || !(lap.lapTime > 0)) continue;
    const key = JSON.stringify([lap.sessionId, lap.carId, lap.trackId]);
    const times = sessions.get(key);
    if (times) times.push(lap.lapTime);
    else sessions.set(key, [lap.lapTime]);
  }
  const scores: number[] = [];
  for (const times of sessions.values()) {
    if (times.length < MIN_SESSION_LAPS) continue;
    const score = repeatabilityStats(times).consistency;
    if (score !== null) scores.push(score);
  }
  return measured(scores.length, MIN_SESSIONS, () => median(scores)!);
}

function racecraft(window: WindowLaps, supported: boolean): Measurement {
  if (!supported) return { samples: 0, score: null, unavailableReason: "unsupported-by-game", topDetector: null };
  const held = window.races.filter((race) => race.finishingPosition <= race.gridPosition).length;
  return measured(window.races.length, MIN_RACES, () => (held / window.races.length) * 100);
}

function measureTrait(id: DriverTraitId, window: WindowLaps, input: DriverOverviewInput): Measurement {
  switch (id) {
    case "trail-braking":
      return trailBraking(window, input.scans);
    case "consistency":
      return consistency(window);
    case "racecraft":
      return racecraft(window, input.supportsRacecraft);
    default:
      return faultTrait(window, input.scans, TRAIT_DETECTORS[id]);
  }
}

function buildTrait(id: DriverTraitId, current: WindowLaps, previous: WindowLaps, input: DriverOverviewInput): DriverTrait {
  const now = measureTrait(id, current, input);
  const before = measureTrait(id, previous, input);
  return {
    id,
    sampleUnit: id === "consistency" ? "sessions" : id === "racecraft" ? "races" : "laps",
    current: { score: now.score, samples: now.samples },
    previous: { score: before.score, samples: before.samples },
    delta: now.score === null || before.score === null ? null : now.score - before.score,
    unavailableReason: now.unavailableReason,
    topDetector: now.topDetector,
  };
}

function strengthAndNext(traits: readonly DriverTrait[]): Pick<DriverProfileOverview, "strength" | "next"> {
  const candidates = traits.flatMap((trait) =>
    trait.id !== "trail-braking" && trait.current.score !== null ? [{ id: trait.id, score: trait.current.score }] : [],
  );
  let strength = candidates[0];
  let next = candidates[0];
  for (const candidate of candidates) {
    if (candidate.score > strength!.score) strength = candidate;
    if (candidate.score < next!.score) next = candidate;
  }
  if (candidates.length < 2 || strength!.score === next!.score) return { strength: null, next: null };
  return { strength: strength!.id, next: next!.id };
}

function buildFaults(window: WindowLaps, scans: DriverOverviewInput["scans"]): DriverProfileFault[] {
  const analysed = window.laps.flatMap((lap) => {
    const scan = scans.get(lap.id);
    return scan ? [{ id: lap.id, scan }] : [];
  });
  const known = new Set(ALL_DETECTOR_IDS);
  const insights = analysed.map(({ scan }) => scan.insights.filter((insight) => known.has(insight.id) && !isUnavailable(scan, insight.id)));
  const checked = new Map<string, number>();
  for (const id of new Set(insights.flat().map((insight) => insight.id))) {
    checked.set(id, analysed.filter(({ scan }) => !isUnavailable(scan, id)).length);
  }
  const { weaknesses, unquantifiedWeaknesses } = rankWeaknesses(rollUpDetectors(insights, analysed.map((lap) => lap.id), checked));
  return [...weaknesses, ...unquantifiedWeaknesses].slice(0, MAX_FAULTS).map((stat) => ({
    id: stat.id,
    trait: (Object.keys(TRAIT_DETECTORS) as FaultTraitId[]).find((trait) => TRAIT_DETECTORS[trait].some((family) => inFamily(stat.id, family))) ?? null,
    lapsAffected: stat.lapsAffected,
    lapsChecked: checked.get(stat.id)!,
    medianTimeLossS: stat.medianTimeLossS,
  }));
}

function buildPace(input: DriverOverviewInput, laps: readonly TimedLap[], current: WindowLaps, previous: WindowLaps, nowMs: number): DriverPaceTrend {
  const contextKey = (carId: string | null, trackId: string | null) => JSON.stringify([carId, trackId]);
  const benchmarks = new Map(input.paceBests.map((best) => [contextKey(best.carId, best.trackId), best.lapTime]));
  const pacePct = (lap: TimedLap): number | null => {
    const benchmark = benchmarks.get(contextKey(lap.carId, lap.trackId));
    return benchmark !== undefined && lap.lapTime > 0 ? relativePacePct(lap.lapTime, benchmark) : null;
  };
  const summarise = (window: readonly TimedLap[]): { paceLaps: number; medianPacePct: number | null } => {
    const values = window.flatMap((lap) => pacePct(lap) ?? []);
    const middle = median(values);
    return { paceLaps: values.length, medianPacePct: middle === null ? null : round4(middle) };
  };
  const paceWindow = ({ laps: window }: WindowLaps): DriverPaceWindow => ({
    ...summarise(window),
    cleanRate: window.length === 0 ? null : round4(window.filter((lap) => lap.isValid).length / window.length),
  });
  const now = paceWindow(current);
  const before = paceWindow(previous);
  const paceDeltaPct = now.medianPacePct === null || before.medianPacePct === null ? null : round4(now.medianPacePct - before.medianPacePct);
  const weeksStart = nowMs - WEEK_COUNT * WEEK_MS;
  const weekLaps = Array.from({ length: WEEK_COUNT }, (): TimedLap[] => []);
  for (const lap of laps) weekLaps[Math.floor((lap.atMs - weeksStart) / WEEK_MS)]!.push(lap);
  return {
    current: now,
    previous: before,
    paceDeltaPct,
    cleanRateDelta: now.cleanRate === null || before.cleanRate === null ? null : round4(now.cleanRate - before.cleanRate),
    paceDirection: paceDirectionFor(now.paceLaps >= MIN_PACE_LAPS && before.paceLaps >= MIN_PACE_LAPS ? paceDeltaPct : null),
    weeks: weekLaps.map((week, index) => ({ from: new Date(weeksStart + index * WEEK_MS).toISOString(), ...summarise(week) })),
  };
}

/** Instants bounding the two comparison windows: `[previousFrom, currentFrom)` and `[currentFrom, now)`. */
export function driverOverviewWindows(now: Date): DriverProfileOverview["windows"] {
  const at = (offsetMs: number) => new Date(now.getTime() - offsetMs).toISOString();
  return {
    current: { from: at(WINDOW_MS), to: at(0) },
    previous: { from: at(2 * WINDOW_MS), to: at(WINDOW_MS) },
  };
}

export function buildDriverProfileOverview(input: DriverOverviewInput): DriverProfileOverview {
  const nowMs = input.now.getTime();
  const currentFrom = nowMs - WINDOW_MS;
  const previousFrom = currentFrom - WINDOW_MS;
  const within = (atMs: number, from: number, to: number) => atMs >= from && atMs < to;
  const laps = input.laps.flatMap((lap) => {
    const atMs = instantMs(lap.createdAt);
    return isPaceLap(lap.classification) && within(atMs, previousFrom, nowMs) ? [{ ...lap, atMs }] : [];
  });
  const windowLaps = (from: number, to: number): WindowLaps => ({
    laps: laps.filter((lap) => within(lap.atMs, from, to)),
    races: input.races.filter((race) => within(instantMs(race.createdAt), from, to)),
  });
  const current = windowLaps(currentFrom, nowMs);
  const previous = windowLaps(previousFrom, currentFrom);
  const traits = DRIVER_TRAIT_IDS.map((id) => buildTrait(id, current, previous, input));
  return {
    version: 1,
    gameId: input.gameId,
    career: input.career,
    windows: driverOverviewWindows(input.now),
    coverage: {
      eligibleLaps: laps.length,
      analysedLaps: laps.filter((lap) => input.scans.has(lap.id)).length,
      currentAnalysedLaps: current.laps.filter((lap) => input.scans.has(lap.id)).length,
    },
    traits,
    ...strengthAndNext(traits),
    faults: buildFaults(current, input.scans),
    pace: buildPace(input, laps, current, previous, nowMs),
  };
}
