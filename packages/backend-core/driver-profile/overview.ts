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
import { isPaceLap } from "@raceiq/shared/racing/lap-classification";
import { ALL_DETECTOR_IDS, MAX_SEVERITY_WEIGHT, rankWeaknesses, rollUpDetectors, SEVERITY_WEIGHT } from "./detectors";
import {
  buildTraitFindings,
  collectFindingEvidence,
  inFamily,
  isUnavailable,
  sessionSpreads,
  trailBrakeZones,
  TRAIT_FINDINGS,
  type FindingEvidence,
  type OverviewLap,
  type OverviewLapScan,
  type OverviewRace,
  type TimedLap,
  type WindowLaps,
} from "./findings";
import { median, round4 } from "./math";
import { paceDirectionFor, relativePacePct } from "./trend";

const DAY_MS = 86_400_000;
const WINDOW_MS = 90 * DAY_MS;
const WEEK_MS = 7 * DAY_MS;
const WEEK_COUNT = Math.ceil((2 * WINDOW_MS) / WEEK_MS);
const MIN_PACE_LAPS = 10;
const MAX_FAULTS = 5;
const LAP_SAMPLING = { unit: "laps", minimum: { score: 10, week: 10 } } as const;

const TRAIT_SAMPLING: Record<DriverTraitId, { unit: DriverTrait["sampleUnit"]; minimum: DriverTrait["minimum"] }> = {
  braking: LAP_SAMPLING,
  "trail-braking": LAP_SAMPLING,
  throttle: LAP_SAMPLING,
  "tyre-management": LAP_SAMPLING,
  consistency: { unit: "sessions", minimum: { score: 3, week: 1 } },
  racecraft: { unit: "races", minimum: { score: 5, week: 5 } },
};

interface OverviewPaceBest {
  carId: string | null;
  trackId: string | null;
  lapTime: number;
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
  /** Detector ids the game can never supply, whatever a lap contains. */
  unsupportedDetectors: readonly string[];
}

interface Measurement extends DriverTraitWindow {
  unavailableReason: DriverTraitUnavailableReason | null;
  samplesNeeded: number | null;
  topDetector: DriverTrait["topDetector"];
}

/** SQLite `datetime('now')` values carry no zone but are UTC. */
export function instantMs(value: string): number {
  return Date.parse(/(?:z|[+-]\d\d:?\d\d)$/i.test(value) ? value : `${value.replace(" ", "T")}Z`);
}

function measured(samples: number, minimum: number, score: () => number, unanalysed = 0): Measurement {
  if (samples >= minimum) return { samples, score: Math.round(score()), unavailableReason: null, samplesNeeded: null, topDetector: null };
  const missing = minimum - samples - unanalysed;
  return missing > 0
    ? { samples, score: null, unavailableReason: "not-enough-evidence", samplesNeeded: missing, topDetector: null }
    : { samples, score: null, unavailableReason: "not-analysed", samplesNeeded: null, topDetector: null };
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

function faultTrait(window: WindowLaps, scans: DriverOverviewInput["scans"], families: readonly string[], minimum: number): Measurement {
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
  const result = measured(checked, minimum, () => 100 * (1 - penalty / checked), unanalysed);
  if (result.score === null) return result;
  result.topDetector = chooseTopDetector(found, traitScans);
  return result;
}

function trailBraking(window: WindowLaps, scans: DriverOverviewInput["scans"], minimum: number): Measurement {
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
    const ratio = trailBrakeZones(scan);
    if (!ratio) continue;
    samples++;
    trailZones += ratio.trailZones;
    brakeZones += ratio.brakeZones;
  }
  return measured(samples, minimum, () => (trailZones / brakeZones) * 100, unanalysed);
}

function consistency(window: WindowLaps, minimum: number): Measurement {
  const scores = sessionSpreads(window.laps).map((session) => session.consistency);
  return measured(scores.length, minimum, () => median(scores)!);
}

function racecraft({ races }: WindowLaps, minimum: number): Measurement {
  const held = races.filter((race) => race.finishingPosition <= race.gridPosition).length;
  return measured(races.length, minimum, () => (held / races.length) * 100);
}

function isUnsupported(id: DriverTraitId, input: DriverOverviewInput): boolean {
  if (id === "racecraft") return !input.supportsRacecraft;
  const needed = id === "trail-braking" ? ["driving-trail-brake"] : TRAIT_FINDINGS[id].scoring;
  return needed.every((detector) => input.unsupportedDetectors.some((family) => inFamily(detector, family)));
}

function measureTrait(id: DriverTraitId, window: WindowLaps, input: DriverOverviewInput, minimum: number): Measurement {
  if (isUnsupported(id, input)) return { samples: 0, score: null, unavailableReason: "unsupported-by-game", samplesNeeded: null, topDetector: null };
  switch (id) {
    case "trail-braking":
      return trailBraking(window, input.scans, minimum);
    case "consistency":
      return consistency(window, minimum);
    case "racecraft":
      return racecraft(window, minimum);
    default:
      return faultTrait(window, input.scans, TRAIT_FINDINGS[id].scoring, minimum);
  }
}

interface WeekLaps extends WindowLaps {
  from: string;
}

function buildTrait(id: DriverTraitId, evidence: FindingEvidence, weeks: readonly WeekLaps[], input: DriverOverviewInput): DriverTrait {
  const { unit, minimum } = TRAIT_SAMPLING[id];
  const now = measureTrait(id, evidence.current, input, minimum.score);
  const before = measureTrait(id, evidence.previous, input, minimum.score);
  return {
    id,
    sampleUnit: unit,
    current: { score: now.score, samples: now.samples },
    previous: { score: before.score, samples: before.samples },
    delta: now.score === null || before.score === null ? null : now.score - before.score,
    unavailableReason: now.unavailableReason,
    topDetector: now.topDetector,
    minimum,
    samplesNeeded: now.samplesNeeded,
    weeks: weeks.map((week) => {
      const { score, samples } = measureTrait(id, week, input, minimum.week);
      return { from: week.from, score, samples };
    }),
    findings: now.unavailableReason === "unsupported-by-game" ? [] : buildTraitFindings(id, evidence, now.score !== null && before.score !== null),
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
    trait: DRIVER_TRAIT_IDS.find((trait) => TRAIT_FINDINGS[trait].scoring.some((family) => inFamily(stat.id, family))) ?? null,
    lapsAffected: stat.lapsAffected,
    lapsChecked: checked.get(stat.id)!,
    medianTimeLossS: stat.medianTimeLossS,
  }));
}

function buildPace(input: DriverOverviewInput, weeks: readonly WeekLaps[], current: WindowLaps, previous: WindowLaps): DriverPaceTrend {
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
  return {
    current: now,
    previous: before,
    paceDeltaPct,
    cleanRateDelta: now.cleanRate === null || before.cleanRate === null ? null : round4(now.cleanRate - before.cleanRate),
    paceDirection: paceDirectionFor(now.paceLaps >= MIN_PACE_LAPS && before.paceLaps >= MIN_PACE_LAPS ? paceDeltaPct : null),
    weeks: weeks.map((week) => ({ from: week.from, ...summarise(week.laps) })),
  };
}

function groupByWeek({ laps, races }: WindowLaps, nowMs: number): WeekLaps[] {
  const start = nowMs - WEEK_COUNT * WEEK_MS;
  const weeks = Array.from({ length: WEEK_COUNT }, (_, index) => ({
    from: new Date(start + index * WEEK_MS).toISOString(),
    laps: [] as WindowLaps["laps"][number][],
    races: [] as WindowLaps["races"][number][],
  }));
  for (const lap of laps) weeks[Math.floor((lap.atMs - start) / WEEK_MS)]!.laps.push(lap);
  for (const race of races) weeks[Math.floor((race.atMs - start) / WEEK_MS)]!.races.push(race);
  return weeks;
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
  const races = input.races.flatMap((race) => {
    const atMs = instantMs(race.createdAt);
    return within(atMs, previousFrom, nowMs) ? [{ ...race, atMs }] : [];
  });
  const windowLaps = (from: number, to: number): WindowLaps => ({
    laps: laps.filter((lap) => within(lap.atMs, from, to)),
    races: races.filter((race) => within(race.atMs, from, to)),
  });
  const current = windowLaps(currentFrom, nowMs);
  const previous = windowLaps(previousFrom, currentFrom);
  const weeks = groupByWeek({ laps, races }, nowMs);
  const evidence = collectFindingEvidence(current, previous, input.scans, input.laps);
  const traits = DRIVER_TRAIT_IDS.map((id) => buildTrait(id, evidence, weeks, input));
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
    pace: buildPace(input, weeks, current, previous),
  };
}
