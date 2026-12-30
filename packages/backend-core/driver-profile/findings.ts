import { parseTrailBrakeDetail } from "@raceiq/analysis-core/racing/analysis/laps/insights/trail-brake-detail";
import type { LapInsight } from "@raceiq/analysis-core/racing/analysis/laps/insights/types";
import { repeatabilityStats } from "@raceiq/analysis-core/racing/laps/stint-stats";
import {
  DRIVER_FINDING_IDS,
  type DriverFindingCount,
  type DriverFindingId,
  type DriverTraitFinding,
  type DriverTraitId,
} from "@raceiq/shared/racing/driver-profile/overview";
import type { LapClassification } from "@raceiq/shared/racing/lap-classification";
import { DESCRIPTIVE_IDS, SEVERITY_WEIGHT } from "./detectors";
import { median, round4 } from "./math";

const MIN_SESSION_LAPS = 3;
const EARLY_STINT_LAPS = 4;
const MIN_STINT_LAPS = 10;
const MIN_STINT_DIFFERENCE_PCT = 6;
const TRAIL_BRAKE_ID = "driving-trail-brake";
const WHEELS = ["FL", "FR", "RL", "RR"] as const;

export const TRAIT_FINDINGS: Record<DriverTraitId, { scoring: readonly DriverFindingId[]; shown: readonly DriverFindingId[] }> = {
  braking: {
    scoring: ["tire-lockup", "driving-brake-traction-loss", "driving-late-braking-overshoot", "driving-coasting", "driving-brake-drag"],
    shown: ["driving-downshift-over-rev", "driving-over-slowing", "driving-abs-activation"],
  },
  "trail-braking": { scoring: ["score-trail-braking"], shown: ["driving-early-braking"] },
  throttle: {
    scoring: ["tire-spin", "driving-throttle-traction-loss", "driving-early-throttle", "driving-binary-throttle", "driving-throttle-micro-lifts"],
    shown: ["driving-delayed-throttle-pickup", "driving-rev-limiter", "driving-traction-control-activation", "driving-unused-drs", "mech-ers-depletion"],
  },
  consistency: {
    scoring: ["score-consistency"],
    shown: ["score-clean-laps", "driving-kerb-riding", "driving-steering-sawing", "driving-wheels-off-track", "driving-wheels-off-track-partial"],
  },
  "tyre-management": {
    scoring: ["tire-overheat", "tire-core-overheat", "tire-wear-imbalance", "driving-understeer-scrub", "driving-oversteer-slide"],
    shown: ["driving-counter-steer"],
  },
  racecraft: { scoring: ["score-racecraft"], shown: [] },
};

const DETECTOR_FINDINGS = DRIVER_FINDING_IDS.filter((id) => !id.startsWith("score-"));

const FINDING_BY_INSIGHT: ReadonlyMap<string, DriverFindingId> = new Map<string, DriverFindingId>(
  DETECTOR_FINDINGS.flatMap((id) => [[id, id] as const, ...WHEELS.map((wheel) => [`${id}-${wheel}`, id] as const)]),
);

export interface OverviewLap {
  id: number;
  sessionId: number;
  lapNumber: number;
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

export interface OverviewRace {
  sessionId: number;
  createdAt: string;
  finishingPosition: number;
  gridPosition: number;
}

export interface TimedLap extends OverviewLap {
  atMs: number;
}

export interface WindowLaps {
  laps: readonly TimedLap[];
  races: readonly (OverviewRace & { atMs: number })[];
}

/** A detector family covers its per-wheel ids, e.g. `tire-lockup` covers `tire-lockup-FL`. */
export function inFamily(detectorId: string, family: string): boolean {
  return detectorId.startsWith(family) && (detectorId.length === family.length || detectorId[family.length] === "-");
}

export function isUnavailable(scan: OverviewLapScan, detectorId: string): boolean {
  return scan.unavailableDetectors.some((family) => inFamily(detectorId, family));
}

export function trailBrakeZones(scan: OverviewLapScan): ReturnType<typeof parseTrailBrakeDetail> {
  if (isUnavailable(scan, TRAIL_BRAKE_ID)) return null;
  const insight = scan.insights.find((candidate) => candidate.id === TRAIL_BRAKE_ID);
  return insight ? parseTrailBrakeDetail(insight.detail) : null;
}

interface SessionSpread {
  sessionId: number;
  atMs: number;
  consistency: number;
  spreadS: number;
}

/** Lap-time repeatability of every session with enough valid laps. */
export function sessionSpreads(laps: readonly TimedLap[]): SessionSpread[] {
  const sessions = new Map<string, { sessionId: number; atMs: number; times: number[] }>();
  for (const lap of laps) {
    if (!lap.isValid || !(lap.lapTime > 0)) continue;
    const key = JSON.stringify([lap.sessionId, lap.carId, lap.trackId]);
    const session = sessions.get(key);
    if (session) {
      session.times.push(lap.lapTime);
      session.atMs = Math.max(session.atMs, lap.atMs);
    } else {
      sessions.set(key, { sessionId: lap.sessionId, atMs: lap.atMs, times: [lap.lapTime] });
    }
  }
  return [...sessions.values()].flatMap(({ sessionId, atMs, times }) => {
    if (times.length < MIN_SESSION_LAPS) return [];
    const { consistency, sd } = repeatabilityStats(times);
    return consistency === null || sd === null ? [] : [{ sessionId, atMs, consistency, spreadS: sd }];
  });
}

/** One-based position in the stint by lap id, from every recorded lap so in, out and pit laps can split stints. */
function stintPositions(laps: readonly OverviewLap[]): Map<number, number> {
  const positions = new Map<number, number>();
  const stints = new Map<number, { firstLap: number; previousLap: number }>();
  for (const { id, sessionId, lapNumber, classification } of [...laps].sort((a, b) => a.id - b.id)) {
    const stint = stints.get(sessionId);
    const continues = stint !== undefined && lapNumber > stint.previousLap;
    const firstLap = continues ? stint.firstLap : lapNumber;
    positions.set(id, lapNumber - firstLap + 1);
    const endsStint = classification !== null && classification !== "pace" && classification !== "caution";
    stints.set(sessionId, { firstLap: endsStint ? lapNumber + 1 : firstLap, previousLap: lapNumber });
  }
  return positions;
}

interface Example {
  sessionId: number;
  lapId: number | null;
  atMs: number;
  weight: number;
}

interface CountEvidence {
  previous: DriverFindingCount;
  early: DriverFindingCount;
  later: DriverFindingCount;
  /** The fields below cover the current window only. */
  severity: number;
  losses: number[];
  example: Example | null;
}

type Bucket = "previous" | "early" | "later";

export interface FindingEvidence {
  counts: ReadonlyMap<DriverFindingId, CountEvidence>;
  current: WindowLaps;
  previous: WindowLaps;
}

function worseExample(a: Example | null, b: Example): Example {
  if (!a) return b;
  const order = b.weight - a.weight || b.atMs - a.atMs || (b.lapId ?? b.sessionId) - (a.lapId ?? a.sessionId);
  return order > 0 ? b : a;
}

function addAffected(evidence: CountEvidence, bucket: Bucket, affected: number, example: Example): void {
  evidence[bucket].affected += affected;
  if (bucket === "previous") return;
  evidence.severity += example.weight;
  evidence.example = worseExample(evidence.example, example);
}

interface FoundInsight {
  weight: number;
  lossS: number | null;
}

/** The worst severity and the largest time loss of each finding on one lap. */
function worstInsights(scan: OverviewLapScan, missing: ReadonlySet<DriverFindingId>): Map<DriverFindingId, FoundInsight> {
  const found = new Map<DriverFindingId, FoundInsight>();
  for (const insight of scan.insights) {
    const id = FINDING_BY_INSIGHT.get(insight.id);
    if (!id || missing.has(id)) continue;
    const entry = found.get(id) ?? { weight: 0, lossS: null };
    entry.weight = Math.max(entry.weight, SEVERITY_WEIGHT[insight.severity]);
    if (insight.timeLossS !== undefined) entry.lossS = Math.max(entry.lossS ?? 0, insight.timeLossS);
    found.set(id, entry);
  }
  return found;
}

function addTrailBraking(trail: CountEvidence, bucket: Bucket, scan: OverviewLapScan, example: Example): void {
  const zones = trailBrakeZones(scan);
  if (!zones) return;
  trail[bucket].checked += zones.brakeZones;
  const untrailed = zones.brakeZones - zones.trailZones;
  if (untrailed > 0) addAffected(trail, bucket, untrailed, example);
}

function addScan(counts: FindingEvidence["counts"], bucket: Bucket, lap: TimedLap, scan: OverviewLapScan): void {
  const missing = new Set<DriverFindingId>();
  for (const id of DETECTOR_FINDINGS) {
    if (isUnavailable(scan, id)) missing.add(id);
    else counts.get(id)![bucket].checked++;
  }
  for (const [id, { weight, lossS }] of worstInsights(scan, missing)) {
    const evidence = counts.get(id)!;
    addAffected(evidence, bucket, 1, lapExample(lap, weight));
    if (lossS !== null && bucket !== "previous") evidence.losses.push(lossS);
  }
  addTrailBraking(counts.get("score-trail-braking")!, bucket, scan, lapExample(lap, SEVERITY_WEIGHT.info));
}

function lapExample(lap: TimedLap, weight: number): Example {
  return { sessionId: lap.sessionId, lapId: lap.id, atMs: lap.atMs, weight };
}

function addLap(counts: FindingEvidence["counts"], bucket: Bucket, lap: TimedLap, scan: OverviewLapScan | undefined): void {
  const cleanLaps = counts.get("score-clean-laps")!;
  cleanLaps[bucket].checked++;
  if (!lap.isValid) addAffected(cleanLaps, bucket, 1, lapExample(lap, SEVERITY_WEIGHT.info));
  if (scan) addScan(counts, bucket, lap, scan);
}

function addRace(racecraft: CountEvidence, bucket: Bucket, race: WindowLaps["races"][number]): void {
  racecraft[bucket].checked++;
  const placesLost = race.finishingPosition - race.gridPosition;
  if (placesLost > 0) addAffected(racecraft, bucket, 1, { sessionId: race.sessionId, lapId: null, atMs: race.atMs, weight: placesLost });
}

/** Reads every lap and race of both windows once. `recordedLaps` also holds the laps that are not pace laps. */
export function collectFindingEvidence(
  current: WindowLaps,
  previous: WindowLaps,
  scans: ReadonlyMap<number, OverviewLapScan>,
  recordedLaps: readonly OverviewLap[],
): FindingEvidence {
  const count = (): DriverFindingCount => ({ affected: 0, checked: 0 });
  const counts = new Map(DRIVER_FINDING_IDS.map((id): [DriverFindingId, CountEvidence] => [
    id, { previous: count(), early: count(), later: count(), severity: 0, losses: [], example: null },
  ]));
  const positions = stintPositions(recordedLaps);
  const racecraft = counts.get("score-racecraft")!;
  const stintBucket = (lap: TimedLap): Bucket => (positions.get(lap.id)! <= EARLY_STINT_LAPS ? "early" : "later");
  for (const lap of previous.laps) addLap(counts, "previous", lap, scans.get(lap.id));
  for (const race of previous.races) addRace(racecraft, "previous", race);
  for (const lap of current.laps) addLap(counts, stintBucket(lap), lap, scans.get(lap.id));
  for (const race of current.races) addRace(racecraft, "later", race);
  return { counts, current, previous };
}

function stintSplit(early: DriverFindingCount, later: DriverFindingCount): { early: DriverFindingCount; later: DriverFindingCount } | null {
  if (early.checked < MIN_STINT_LAPS || later.checked < MIN_STINT_LAPS) return null;
  const difference = Math.abs(early.affected * later.checked - later.affected * early.checked);
  return difference * 100 < MIN_STINT_DIFFERENCE_PCT * early.checked * later.checked ? null : { early, later };
}

function spreadFinding({ current, previous }: FindingEvidence, comparable: boolean): DriverTraitFinding | null {
  const sessions = sessionSpreads(current.laps);
  const currentS = round4(median(sessions.map((session) => session.spreadS)) ?? 0);
  if (currentS === 0) return null;
  const { sessionId } = sessions
    .map((session): Example => ({ sessionId: session.sessionId, lapId: null, atMs: session.atMs, weight: session.spreadS }))
    .reduce(worseExample);
  return {
    id: "score-consistency", affectsScore: true, judged: true, kind: "spread", currentS,
    previousS: comparable ? round4(median(sessionSpreads(previous.laps).map((session) => session.spreadS))!) : null,
    example: { sessionId, lapId: null },
  };
}

function countFinding(id: DriverFindingId, affectsScore: boolean, evidence: CountEvidence, comparable: boolean): DriverTraitFinding | null {
  const { early, later, previous, example } = evidence;
  if (!example) return null;
  const unit = id === "score-trail-braking" ? "braking-zones" : id === "score-racecraft" ? "races" : "laps";
  const loss = median(evidence.losses);
  return {
    id, affectsScore, judged: id !== "score-trail-braking" && !DESCRIPTIVE_IDS.has(id), kind: "count", unit,
    current: { affected: early.affected + later.affected, checked: early.checked + later.checked },
    previous: comparable && previous.checked > 0 ? previous : null,
    medianTimeLossS: loss === null ? null : round4(loss),
    stint: unit === "laps" ? stintSplit(early, later) : null,
    example: { sessionId: example.sessionId, lapId: example.lapId },
  };
}

/** `comparable`: both windows have enough samples to set one against the other. */
export function buildTraitFindings(trait: DriverTraitId, evidence: FindingEvidence, comparable: boolean): DriverTraitFinding[] {
  const { scoring, shown } = TRAIT_FINDINGS[trait];
  const severity = (finding: DriverTraitFinding) => evidence.counts.get(finding.id)!.severity;
  const affected = (finding: DriverTraitFinding) => (finding.kind === "count" ? finding.current.affected : 0);
  return [...scoring, ...shown]
    .flatMap((id) => {
      const finding = id === "score-consistency"
        ? spreadFinding(evidence, comparable)
        : countFinding(id, scoring.includes(id), evidence.counts.get(id)!, comparable);
      return finding ?? [];
    })
    .sort((a, b) =>
      Number(b.judged) - Number(a.judged) ||
      Number(b.affectsScore) - Number(a.affectsScore) ||
      severity(b) - severity(a) ||
      affected(b) - affected(a) ||
      a.id.localeCompare(b.id),
    );
}
