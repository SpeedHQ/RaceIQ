import type { Row, Transaction } from "@libsql/client";
import { supportsRaceRefueling } from "../contracts/race-rules";
import { client } from "@raceiq/backend-core/db/index";
import { getTireThresholdOverrides } from "@raceiq/backend-core/runtime/config/settings";
import { isRecordingSession } from "@raceiq/backend-core/telemetry/live-pipeline";
import { getTireThresholds } from "@raceiq/shared/racing/live/tire-thresholds";
import { RacePlanRecalculationInputSchema, RacePlanInputSchema, RacePlanSchema, type RacePlan, type RacePlanGeneration, type RacePlanInput, estimateRaceLaps } from "@raceiq/shared/racing/live/race-plan";
import { StintSummarySchema } from "@raceiq/shared/racing/live/strategy-schemas";
import type { StintSummary } from "@raceiq/shared/racing/live/strategy";
import type { RacePlanBaseline } from "@raceiq/shared/racing/live/race-plan";
import { aggregateRacePlanEvidence, classifyRacePlanWeather } from "@raceiq/shared/racing/live/race-plan-evidence";
import { InvalidRacePlanError, RacePlanNotFoundError, measuredRatesUsable, sameCarAndTrack, usableRate } from "./race-plan-queries";
import { generateRacePlanStints } from "../contracts/generate-race-plan";
import { planningRate } from "../contracts/planning-rate";

export class RacePlanEvidenceUnavailableError extends Error {}

type Candidate = { summary: StintSummary; createdAt: number; endedAt: number };
type Reader = Pick<Transaction, "execute">;
type SavedStint = RacePlan["stints"][number];
type PhaseSource = StintSummary | RacePlanBaseline;
type Phase = { compound: StintSummary["compounds"]; originalLaps: number; source: PhaseSource };

function timestamp(value: string): number {
  const normalized = value.includes("T") ? value : value.replace(" ", "T");
  return Date.parse(/[zZ]|[+-]\d{2}:\d{2}$/.test(normalized) ? normalized : `${normalized}Z`);
}

function sameCompounds(left: readonly (string | null)[], right: readonly (string | null)[]): boolean {
  return left.every((compound, index) => compound === right[index]);
}

async function loadSavedPlan(reader: Reader, id: string): Promise<RacePlan> {
  const plans = await reader.execute({ sql: "SELECT payload FROM race_plans WHERE id = ?", args: [id] });
  const payload = plans.rows[0]?.payload;
  if (payload == null) throw new RacePlanNotFoundError();
  try { return RacePlanSchema.parse(JSON.parse(String(payload))); }
  catch { throw new InvalidRacePlanError(); }
}

async function recentSessionIds(reader: Reader, saved: RacePlan): Promise<Set<number>> {
  const sessionResult = await reader.execute({
    sql: `SELECT s.id FROM sessions s WHERE s.game_id=? AND s.car_id=? AND s.track_id=? AND s.ownership='mine'
      AND (NOT EXISTS (SELECT 1 FROM live_captures c WHERE c.session_id=s.id)
        OR EXISTS (SELECT 1 FROM live_captures c WHERE c.session_id=s.id AND c.status='sealed'))
      ORDER BY s.created_at DESC,s.id DESC`,
    args: [saved.gameId, saved.carId, saved.trackId],
  });
  return new Set(sessionResult.rows.filter((row) => !isRecordingSession(Number(row.id))).slice(0, 5).map((row) => Number(row.id)));
}

function candidateRowMatches(summary: StintSummary, row: Row): boolean {
  return summary.id === String(row.id) && summary.sessionId === Number(row.session_id)
    && summary.status === row.status && summary.driverKey === row.driver_key
    && summary.status !== "active" && summary.driverKey === "local-player";
}

function candidateScopeMatches(summary: StintSummary, saved: RacePlan): boolean {
  if (saved.gameId === "fm-2023" && (saved.pi === null || summary.pi === null)) return false;
  return sameCarAndTrack(summary.gameId, summary.carId, summary.trackId, saved)
    && summary.fuelUnit === saved.fuelUnit && summary.pi === saved.pi;
}

function candidateRatesUsable(summary: StintSummary, saved: RacePlan): boolean {
  if (summary.compounds.some((compound) => compound == null) || !measuredRatesUsable(summary, saved.fuelUnit)) return false;
  if (summary.averageLapSeconds == null || summary.averageLapSeconds <= 0 || summary.paceLaps < 1) return false;
  return saved.gameId !== "lmu" || usableRate(summary.virtualEnergy, "energyFraction/lap");
}

function recalculationCandidate(row: Row, saved: RacePlan): Candidate | null {
  let summary: StintSummary;
  try { summary = StintSummarySchema.parse(JSON.parse(String(row.payload))); }
  catch { return null; /* malformed historical evidence is ineligible */ }
  if (isRecordingSession(summary.sessionId)) return null;
  const createdAt = timestamp(String(row.created_at));
  const endedAt = timestamp(summary.endedAt ?? "");
  if (!Number.isFinite(createdAt) || !Number.isFinite(endedAt)) return null;
  const eligible = candidateRowMatches(summary, row) && candidateScopeMatches(summary, saved) && candidateRatesUsable(summary, saved);
  return eligible ? { summary, createdAt, endedAt } : null;
}

function newestFirst(a: Candidate, b: Candidate): number {
  return b.createdAt - a.createdAt || b.summary.sessionId - a.summary.sessionId ||
    b.endedAt - a.endedAt || b.summary.ordinal - a.summary.ordinal || a.summary.id.localeCompare(b.summary.id);
}

async function loadCandidates(reader: Reader, saved: RacePlan): Promise<Candidate[]> {
  const result = await reader.execute({
    sql: `SELECT s.id, s.session_id, s.payload, s.driver_key, s.ordinal, s.status, se.created_at, se.ownership, se.game_id, se.car_id, se.track_id
      FROM strategy_stints s JOIN sessions se ON se.id=s.session_id
      WHERE se.game_id=? AND se.car_id=? AND se.track_id=? AND se.ownership='mine'
        AND (NOT EXISTS (SELECT 1 FROM live_captures c WHERE c.session_id=se.id)
          OR EXISTS (SELECT 1 FROM live_captures c WHERE c.session_id=se.id AND c.status='sealed'))
        AND s.driver_key='local-player' AND s.status IN ('completed','interrupted')
      ORDER BY se.created_at DESC,se.id DESC,s.ordinal DESC,s.id ASC LIMIT 500`,
    args: [saved.gameId, saved.carId, saved.trackId],
  });
  const candidates = result.rows.map((row) => recalculationCandidate(row, saved)).filter((candidate) => candidate !== null);
  return candidates.sort(newestFirst);
}

function knownSemantics(original: PhaseSource, gameId: string): boolean {
  const compatibility = original.compatibility;
  if (gameId === "lmu" && compatibility.virtualEnergySemanticVersion == null) return false;
  return compatibility.fuelSemanticVersion !== null && compatibility.tireSemanticVersions.every((version) => version !== null);
}

function sameSemantics(summary: StintSummary, original: PhaseSource, gameId: string): boolean {
  const candidate = summary.compatibility;
  const reference = original.compatibility;
  if (candidate.setupKey !== reference.setupKey || candidate.fuelSemanticVersion !== reference.fuelSemanticVersion) return false;
  if (!candidate.tireSemanticVersions.every((version, index) => version !== null && version === reference.tireSemanticVersions[index])) return false;
  return gameId !== "lmu" || candidate.virtualEnergySemanticVersion !== null && candidate.virtualEnergySemanticVersion === reference.virtualEnergySemanticVersion;
}

function weatherMatches(summary: StintSummary, weather: RacePlan["weather"]): boolean {
  return (weather ?? "any") === "any" || classifyRacePlanWeather(summary.compatibility.conditions.weather) === weather;
}

function phaseCandidateMatches(summary: StintSummary, old: SavedStint, original: PhaseSource, saved: RacePlan, recentIds: Set<number>): boolean {
  if (old.baseline && !recentIds.has(summary.sessionId)) return false;
  if (!sameCompounds(summary.compounds, old.compounds) || summary.pi !== saved.pi || summary.fuelUnit !== saved.fuelUnit) return false;
  return sameSemantics(summary, original, saved.gameId) && weatherMatches(summary, saved.weather);
}

function refreshBaselinePhase(matching: readonly Candidate[], saved: RacePlan, known: boolean, picked: StintSummary[]): RacePlanBaseline {
  const refreshed = known ? aggregateRacePlanEvidence(matching.slice(0, 100).map((item) => item.summary), saved.weather ?? "any") : null;
  if (!refreshed) throw new RacePlanEvidenceUnavailableError();
  for (const summary of refreshed.sources) {
    if (!picked.some((item) => item.id === summary.id && item.sessionId === summary.sessionId)) picked.push(summary);
  }
  return refreshed;
}

function refreshStintPhase(matching: readonly Candidate[], known: boolean, picked: StintSummary[]): StintSummary {
  const match = known ? matching[0] : undefined;
  if (!match) throw new RacePlanEvidenceUnavailableError();
  if (!picked.some((item) => item.id === match.summary.id)) picked.push(match.summary);
  return match.summary;
}

/** Refreshes one compound phase from current evidence and records the sources it used. */
function refreshPhaseSource(saved: RacePlan, old: SavedStint, candidates: readonly Candidate[], recentIds: Set<number>, picked: StintSummary[]): PhaseSource {
  const original = old.baseline ?? old.evidence;
  if (!original) throw new RacePlanEvidenceUnavailableError();
  const known = knownSemantics(original, saved.gameId);
  const matching = candidates.filter((item) => phaseCandidateMatches(item.summary, old, original, saved, recentIds));
  return old.baseline ? refreshBaselinePhase(matching, saved, known, picked) : refreshStintPhase(matching, known, picked);
}

function buildPhases(saved: RacePlan, candidates: readonly Candidate[], recentIds: Set<number>): { phases: Phase[]; picked: StintSummary[] } {
  const phases: Phase[] = [];
  const picked: StintSummary[] = [];
  let previousCompound: StintSummary["compounds"] | null = null;
  let previousEnd = 0;
  for (const old of saved.stints) {
    if (previousCompound && sameCompounds(previousCompound, old.compounds)) {
      phases.at(-1)!.originalLaps += old.endLap - previousEnd;
    } else {
      const source = refreshPhaseSource(saved, old, candidates, recentIds, picked);
      phases.push({ compound: [...old.compounds] as StintSummary["compounds"], originalLaps: old.endLap - previousEnd, source });
      previousCompound = [...old.compounds] as StintSummary["compounds"];
    }
    previousEnd = old.endLap;
  }
  if (!phases.length) throw new RacePlanEvidenceUnavailableError();
  return { phases, picked };
}

function weightedPhasePace(phases: readonly Phase[]): number | null {
  if (!phases.every((phase) => phase.source.averageLapSeconds !== null)) return null;
  const originalLaps = phases.reduce((sum, phase) => sum + phase.originalLaps, 0);
  return phases.reduce((sum, phase) => sum + phase.originalLaps * phase.source.averageLapSeconds!, 0) / originalLaps;
}

function plannedTotalLaps(saved: RacePlan, phases: readonly Phase[], weightedPace: number | null): number {
  const raceLength = saved.raceLength ?? { mode: "laps" };
  let totalLaps: number | null = saved.totalLaps;
  if (raceLength.mode === "time") totalLaps = weightedPace === null ? null : estimateRaceLaps(raceLength.durationSeconds, weightedPace);
  const fixedLaps = phases.slice(0, -1).reduce((sum, phase) => sum + phase.originalLaps, 0);
  if (!totalLaps || totalLaps <= fixedLaps) throw new RacePlanEvidenceUnavailableError();
  return totalLaps;
}

function phaseEnds(phases: readonly Phase[], totalLaps: number): number[] {
  let start = 0;
  return phases.map((phase, index) => {
    const end = index < phases.length - 1 ? start + phase.originalLaps : totalLaps;
    if (end <= start || end > totalLaps) throw new RacePlanEvidenceUnavailableError();
    start = end;
    return end;
  });
}

function generatePhaseStints(saved: RacePlan, phases: readonly Phase[], totalLaps: number, generation: RacePlanGeneration): RacePlanInput["stints"] {
  const thresholds = (compound: string) => getTireThresholds(getTireThresholdOverrides(), saved.gameId, compound);
  const supportsRefueling = supportsRaceRefueling(saved.gameId);
  const ends = phaseEnds(phases, totalLaps);
  const stints = [] as RacePlanInput["stints"];
  let remainingInitialFuel = generation.fuelCapacity;
  const margin = generation.safetyMarginFraction ?? 0;
  for (let index = 0; index < phases.length; index++) {
    const phase = phases[index]!;
    const phaseStart = index === 0 ? 0 : ends[index - 1]!;
    const laps = ends[index]! - phaseStart;
    const adjustedFuel = supportsRefueling ? generation.fuelCapacity : remainingInitialFuel;
    const generated = generateRacePlanStints(phase.source, laps, adjustedFuel, generation.fuelReserve, thresholds, generation.energyReserveFraction, margin);
    if (!generated) throw new RacePlanEvidenceUnavailableError();
    for (const stint of generated) stints.push({ ...stint, endLap: stint.endLap + phaseStart, compounds: [...phase.compound] });
    if (!supportsRefueling) remainingInitialFuel -= laps * (planningRate(phase.source, "fuel", margin) ?? phase.source.fuel.value!);
  }
  if (stints.length > 100 || stints.at(-1)?.endLap !== totalLaps) throw new RacePlanEvidenceUnavailableError();
  return stints;
}

type RecalculationEvidence = { saved: RacePlan; recentIds: Set<number>; candidates: Candidate[] };

async function loadRecalculationEvidence(id: string): Promise<RecalculationEvidence> {
  const tx = await client.transaction("read");
  try {
    const saved = await loadSavedPlan(tx, id);
    const recentIds = await recentSessionIds(tx, saved);
    const candidates = await loadCandidates(tx, saved);
    await tx.commit();
    return { saved, recentIds, candidates };
  } catch (error) { await tx.rollback(); throw error; }
}

export async function recalculateRacePlan(id: string, value: unknown) {
  const request = RacePlanRecalculationInputSchema.safeParse(value);
  if (!request.success) throw new InvalidRacePlanError();
  const { generation } = request.data;
  const { saved, recentIds, candidates } = await loadRecalculationEvidence(id);
  if (saved.fuelUnit === "tankFraction" && generation.fuelCapacity > 1) throw new InvalidRacePlanError();
  const hasAggregate = saved.stints.some((stint) => stint.baseline);
  if (hasAggregate && !recentIds.size) throw new RacePlanEvidenceUnavailableError();
  if (!candidates.length && !hasAggregate) throw new RacePlanEvidenceUnavailableError();
  const { phases, picked } = buildPhases(saved, candidates, recentIds);
  const weightedPace = weightedPhasePace(phases);
  const totalLaps = plannedTotalLaps(saved, phases, weightedPace);
  const stints = generatePhaseStints(saved, phases, totalLaps, generation);
  const raceLength = saved.raceLength ?? { mode: "laps" };
  const draft = RacePlanInputSchema.parse({ name: saved.name, gameId: saved.gameId, carId: saved.carId, trackId: saved.trackId, pi: saved.pi,
    totalLaps, raceLength: raceLength.mode === "time" && weightedPace !== null ? { ...raceLength, averageLapSeconds: weightedPace } : raceLength,
    weather: saved.weather ?? "any", fuelUnit: saved.fuelUnit, notes: saved.notes, generation, stints });
  return { draft, sources: picked };
}
