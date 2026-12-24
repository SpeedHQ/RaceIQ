import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueries } from "@tanstack/react-query";
import type { GameId } from "@raceiq/shared/games/ids";
import { getGame } from "@raceiq/shared/games/registry";
import { getTireCompoundOptions, getTireThresholds } from "@raceiq/shared/racing/live/tire-thresholds";
import type { TireThresholds } from "@raceiq/shared/racing/live/tire-thresholds";
import { estimateRaceLaps, type RacePlan, type RacePlanBaseline, type RacePlanInput, type RacePlanStintInput, type RacePlanLength } from "@raceiq/race-strategy-core/contracts/race-plan";
import type { RankedPlan, WetnessBucket } from "@raceiq/race-strategy-core/contracts/race-time-strategy";
import { compoundFeasibleForWetness, defaultMinPitStops } from "@raceiq/race-strategy-core/contracts/race-rules";
import type { StintSummary, StrategyFuelUnit } from "@raceiq/shared/racing/live/strategy";
import type { LapMeta, SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { StintsResponseSchema } from "@raceiq/race-strategy-core/contracts/strategy-schemas";
import { useSaveRacePlan, useSetActiveRacePlan, usePaceEvidence, OptimizeRacePlansResponseSchema } from "./race-plans";
import { strategyKeys } from "./stint-strategy";
import { useRaceStrategyHost } from "./host";
import { projectRacePlan, type StintForecast, type TireForecast } from "./race-plan-projection";
import { useCatalogLabels } from "./catalog-labels";
import { compoundLabel, formatLapSeconds, parseLapTime, useStrategyFormat } from "./strategy-format";
import { aggregateRacePlanEvidence } from "@raceiq/race-strategy-core/contracts/race-plan-evidence";
import type { RaceStrategyMessages } from "@raceiq/race-strategy-core/contracts";
import { NumberField } from "./NumberField";
import { PlanPreview } from "./PlanPreview";
import { derivePlanOverview, stintAlerts, wheels, worstTireOf } from "./plan-overview";
import { validDraft, validStintFuel } from "@raceiq/race-strategy-core/contracts/plan-validation";
import { draftHolds, emptyStint, withCarriedCompounds, withChangeTires, withFinalEnd, writeDraftChanges, type DraftChange } from "@raceiq/race-strategy-core/contracts/draft-ops";
import { StrategistPanel, type StrategistBridge, type StrategistEdit } from "./StrategistPanel";
import { plannerMessages } from "./planner-messages";
import { RacePlanOptions } from "./RacePlanOptions";
import { PaceEvidencePanel } from "./PaceEvidencePanel";
import { useLiveSessionId } from "./live-session";

type PlannerDraft = RacePlanInput & { id?: string };
type RetryAction = { type: "save" };
type TimedLength = Extract<RacePlanLength, { mode: "time" }>;
type SourceCandidate = { session: SessionMeta; stint: StintSummary };
type SourceLookup = (stint: RacePlanStintInput) => StintSummary | null;
type BaselineLookup = (stint: RacePlanStintInput) => RacePlanBaseline | undefined;

function sourceGroupKey(refs: RacePlanStintInput["sourceStints"]): string | null {
  return refs?.length ? refs.map(({ sessionId, stintId }) => `${sessionId}:${stintId}`).sort().join("|") : null;
}
function sourceKey(sourceSessionId: number | null, sourceStintId: string | null) {
  return `${sourceSessionId}:${sourceStintId}`;
}
function toDraft(plan: RacePlan): PlannerDraft {
  const { id, name, gameId, carId, trackId, pi, totalLaps, raceLength, fuelUnit, notes, generation, minPitStops, maxPitStops } = plan;
  return { id, name, gameId, carId, trackId, pi, totalLaps, raceLength: raceLength ?? { mode: "laps" }, weather: plan.weather, fuelUnit, notes, generation, minPitStops: minPitStops ?? (defaultMinPitStops(gameId, totalLaps) || undefined), maxPitStops, stints: plan.stints.map(({ evidence: _evidence, baseline: _baseline, ...stint }) => stint) };
}
function makeDraft(gameId: GameId, carId: string, trackId: string, pi: number | null): PlannerDraft {
  const fuelUnit = getGame(gameId).telemetry.fuel.packetUnit === "fraction" ? "tankFraction" : "L";
  return { name: "", gameId, carId, trackId, pi, totalLaps: 20, raceLength: { mode: "laps" }, fuelUnit, notes: "", minPitStops: defaultMinPitStops(gameId, 20) || undefined, stints: [emptyStint(20)] };
}

function draftKey(draft: PlannerDraft) {
  return JSON.stringify(draft);
}

type IssueField = "name" | "car" | "track" | "pi" | "totalLaps" | "duration" | "capacity" | "reserve" | "stintEnd" | "stintFuel" | "source" | "minPitStops" | "maxPitStops" | "compound";
interface DraftIssue { field: IssueField; stintIndex?: number; message: string }

function issueFor(issues: readonly DraftIssue[], field: IssueField, stintIndex?: number) {
  return issues.find((issue) => issue.field === field && issue.stintIndex === stintIndex);
}

function issueId(issue: DraftIssue) {
  return `race-plan-error-${issue.field}${issue.stintIndex == null ? "" : `-${issue.stintIndex}`}`;
}

function invalidProps(issue: DraftIssue | undefined): { "aria-invalid"?: boolean; "aria-describedby"?: string } {
  return issue ? { "aria-invalid": true, "aria-describedby": issueId(issue) } : {};
}

function FieldError({ issue }: { issue: DraftIssue | undefined }) {
  return issue ? <p id={issueId(issue)} className="mt-1 text-app-compact text-status-warning">{issue.message}</p> : null;
}

type IssueSpec = readonly [IssueField, string | false | null];

function collectIssues(specs: readonly IssueSpec[], stintIndex?: number): DraftIssue[] {
  return specs.flatMap(([field, message]) => message ? [stintIndex == null ? { field, message } : { field, stintIndex, message }] : []);
}

function nameIssues(name: string, m: RaceStrategyMessages): DraftIssue[] {
  return collectIssues([
    ["name", name.length === 0 && m.race_plan_error_name_required()],
    ["name", name.length > 120 && m.race_plan_error_name_long({ max: 120 })],
  ]);
}

function identityIssues(draft: PlannerDraft, m: RaceStrategyMessages): DraftIssue[] {
  return collectIssues([
    ["car", draft.carId.trim().length === 0 && m.race_plan_error_car_required()],
    ["track", draft.trackId.trim().length === 0 && m.race_plan_error_track_required()],
  ]);
}

function piIssues(draft: PlannerDraft, m: RaceStrategyMessages): DraftIssue[] {
  return collectIssues([["pi", draft.gameId === "fm-2023" && draft.pi == null && m.race_plan_error_pi_required()]]);
}

function pitStopLimitIssues(draft: PlannerDraft, m: RaceStrategyMessages): DraftIssue[] {
  const pm = plannerMessages(m);
  return collectIssues([
    ["minPitStops", draft.minPitStops != null && draft.maxPitStops != null && draft.minPitStops > draft.maxPitStops && pm.race_plan_error_min_above_max()],
  ]);
}

function pitStopLimitsValid(draft: PlannerDraft) {
  return draft.minPitStops == null || draft.maxPitStops == null || draft.minPitStops <= draft.maxPitStops;
}

function capacityValid(draft: PlannerDraft) {
  const capacity = draft.generation?.fuelCapacity;
  return capacity != null && Number.isFinite(capacity) && capacity > 0 && (draft.fuelUnit !== "tankFraction" || capacity <= 1);
}

function reserveValid(draft: PlannerDraft) {
  const reserve = draft.generation?.fuelReserve;
  const capacity = draft.generation?.fuelCapacity;
  return reserve != null && capacity != null && Number.isFinite(reserve) && reserve >= 0 && reserve < capacity;
}

function generationValid(draft: PlannerDraft) {
  return capacityValid(draft) && reserveValid(draft);
}

function generationIssues(draft: PlannerDraft, m: RaceStrategyMessages): DraftIssue[] {
  if (!capacityValid(draft)) return collectIssues([["capacity", m.race_plan_error_capacity_invalid()]]);
  const reserve = draft.generation?.fuelReserve;
  if (reserve == null || !Number.isFinite(reserve) || reserve < 0) return collectIssues([["reserve", m.race_plan_error_reserve_invalid()]]);
  if (!reserveValid(draft)) return collectIssues([["reserve", m.race_plan_error_reserve_too_high()]]);
  return [];
}

function compoundConditionsValid(draft: PlannerDraft) {
  return draft.stints.every((stint) => stint.compounds.every((compound) => compoundFeasibleForWetness(draft.gameId, compound, stint.expectedConditions ?? "unknown")));
}

function headerIssues(draft: PlannerDraft, m: RaceStrategyMessages): DraftIssue[] {
  return [...nameIssues(draft.name.trim(), m), ...identityIssues(draft, m), ...piIssues(draft, m), ...generationIssues(draft, m), ...pitStopLimitIssues(draft, m)];
}

function validTotalLaps(totalLaps: number) {
  return Number.isInteger(totalLaps) && totalLaps >= 1 && totalLaps <= 10_000;
}

function durationMessage(length: Extract<NonNullable<PlannerDraft["raceLength"]>, { mode: "time" }>, totalLaps: number, totalValid: boolean, m: RaceStrategyMessages) {
  return (!totalValid || estimateRaceLaps(length.durationSeconds, length.averageLapSeconds) !== totalLaps) && m.race_plan_error_time_laps();
}

function lengthIssues(draft: PlannerDraft, m: RaceStrategyMessages): DraftIssue[] {
  const totalValid = validTotalLaps(draft.totalLaps);
  const length = draft.raceLength;
  if (length?.mode === "time") return collectIssues([["duration", durationMessage(length, draft.totalLaps, totalValid, m)]]);
  return collectIssues([["totalLaps", !totalValid && m.race_plan_error_total_laps()]]);
}

function stintOrderMessage(previousEnd: number, stint: RacePlanStintInput, stintNumber: number, m: RaceStrategyMessages): string | null {
  return !Number.isInteger(stint.endLap) || stint.endLap <= previousEnd ? m.race_plan_error_stint_end_order({ stint: stintNumber }) : null;
}

function stintTotalMessage(draft: PlannerDraft, stint: RacePlanStintInput, index: number, m: RaceStrategyMessages): string | null {
  if (stint.endLap > draft.totalLaps) return m.race_plan_error_stint_end_total({ stint: index + 1, total: draft.totalLaps });
  if (index === draft.stints.length - 1 && stint.endLap !== draft.totalLaps) return m.race_plan_error_final_stint({ total: draft.totalLaps });
  return null;
}

function stintEndMessage(draft: PlannerDraft, stint: RacePlanStintInput, index: number, m: RaceStrategyMessages): string | null {
  return stintOrderMessage(draft.stints[index - 1]?.endLap ?? 0, stint, index + 1, m) ?? stintTotalMessage(draft, stint, index, m);
}

function negativeFuel(startFuel: number | null) {
  return startFuel == null || !Number.isFinite(startFuel) || startFuel < 0;
}

function stintFuelMessage(draft: PlannerDraft, startFuel: number | null, stintNumber: number, m: RaceStrategyMessages): string | null {
  if (validStintFuel(draft, startFuel)) return null;
  return negativeFuel(startFuel) ? m.race_plan_error_fuel_negative({ stint: stintNumber }) : m.race_plan_error_fuel_over({ stint: stintNumber });
}

function stintIssues(draft: PlannerDraft, stint: RacePlanStintInput, index: number, sourceAvailable: (stint: RacePlanStintInput) => boolean, m: RaceStrategyMessages): DraftIssue[] {
  const pm = plannerMessages(m);
  const conditions = stint.expectedConditions ?? "unknown";
  return collectIssues([
    ["stintEnd", stintEndMessage(draft, stint, index, m)],
    ["stintFuel", stintFuelMessage(draft, stint.startFuel, index + 1, m)],
    ["source", !sourceAvailable(stint) && m.race_plan_source_unavailable()],
    ["compound", stint.compounds.some((compound) => !compoundFeasibleForWetness(draft.gameId, compound, conditions)) && pm.race_plan_error_compound_conditions()],
  ], index);
}

function draftIssues(draft: PlannerDraft, sourceAvailable: (stint: RacePlanStintInput) => boolean, m: RaceStrategyMessages): DraftIssue[] {
  return [
    ...headerIssues(draft, m),
    ...lengthIssues(draft, m),
    ...draft.stints.flatMap((stint, index) => stintIssues(draft, stint, index, sourceAvailable, m)),
  ];
}

function planBaselines(stints: RacePlan["stints"]): Map<string, RacePlanBaseline> {
  return new Map(stints.flatMap((stint) => {
    const key = sourceGroupKey(stint.sourceStints);
    return key && stint.baseline ? [[key, stint.baseline] as const] : [];
  }));
}

/** Seeds each grouped-source stint with its saved baseline, else one aggregated from the supplied sources. */
function initialBaselines(initialPlan: RacePlan | undefined, initialDraft: RacePlanInput | undefined, initialSources: StintSummary[] | undefined, initialBaseline: RacePlanBaseline | undefined) {
  const baselines = initialPlan ? planBaselines(initialPlan.stints) : new Map<string, RacePlanBaseline>();
  const inputDraft = initialPlan ? toDraft(initialPlan) : initialDraft;
  for (const stint of inputDraft?.stints ?? []) {
    const key = sourceGroupKey(stint.sourceStints);
    if (!key || baselines.has(key)) continue;
    const refs = new Set(key.split("|"));
    const group = (initialSources ?? []).filter((source) => refs.has(`${source.sessionId}:${source.id}`));
    const baseline = aggregateRacePlanEvidence(group, inputDraft?.weather ?? "any") ?? initialBaseline;
    if (baseline) baselines.set(key, baseline);
  }
  return baselines;
}

function initialSnapshots(initialPlan: RacePlan | undefined, initialSources: StintSummary[] | undefined) {
  const planEvidence = initialPlan?.stints.flatMap((stint) => stint.evidence ? [stint.evidence] : []) ?? [];
  return new Map<string, StintSummary>([...planEvidence, ...(initialSources ?? [])].map((source) => [`${source.sessionId}:${source.id}`, source]));
}

function initialSelectedSession(initialPlan: RacePlan | undefined, initialDraft: RacePlanInput | undefined, sessionId: number | null | undefined): number | null {
  const planSession = initialPlan?.stints.find((stint) => stint.sourceSessionId != null)?.sourceSessionId;
  if (planSession != null) return planSession;
  const first = initialDraft?.stints[0];
  if (first?.sourceSessionId != null) return first.sourceSessionId;
  return first?.sourceStints?.length ? null : sessionId ?? null;
}

function initialPlannerDraft(props: { gameId: GameId; carId?: string | null; trackId?: string | null; pi?: number | null; initialPlan?: RacePlan; initialDraft?: RacePlanInput; cloneName?: string }, initialSession: SessionMeta | undefined): PlannerDraft {
  const { gameId, initialPlan, initialDraft, cloneName } = props;
  const input = initialPlan ? toDraft(initialPlan)
    : initialDraft ?? makeDraft(gameId, props.carId ?? initialSession?.carId ?? "", props.trackId ?? initialSession?.trackId ?? "", props.pi ?? null);
  return cloneName == null ? input : { ...input, id: undefined, name: cloneName };
}

function sameCarAndTrack(draft: PlannerDraft, source: { gameId: GameId; carId: string; trackId: string }) {
  return source.gameId === draft.gameId && source.carId === draft.carId && source.trackId === draft.trackId;
}

function usablePace(source: StintSummary | null, draft: PlannerDraft): source is StintSummary {
  if (source == null || !sameCarAndTrack(draft, source) || (draft.gameId === "fm-2023" && source.pi !== draft.pi)) return false;
  return source.paceLaps > 0 && source.averageLapSeconds != null && Number.isFinite(source.averageLapSeconds) && source.averageLapSeconds > 0;
}

function liveMatchesDraft(live: { simulator: string; carId: string | null; trackId: string | null; performanceIndex: number | null }, draft: PlannerDraft) {
  if (live.simulator !== draft.gameId || live.carId !== draft.carId || live.trackId !== draft.trackId) return false;
  return draft.gameId !== "fm-2023" || live.performanceIndex === draft.pi;
}

function livePaceSeconds(liveLaps: LapMeta[], sessionId: number | null | undefined): number | null {
  const pace = liveLaps.filter((lap) => lap.sessionId === sessionId && lap.isValid && lap.classification === "pace" && Number.isFinite(lap.lapTime) && lap.lapTime > 0);
  return pace.length ? pace.reduce((sum, lap) => sum + lap.lapTime, 0) / pace.length : null;
}

/** Baseline pace first, then an attached source stint, then this session's live pace laps. */
function measuredPaceFor(draft: PlannerDraft, baselineFor: BaselineLookup, sourceFor: SourceLookup, live: () => number | null): number | null {
  const baselinePace = draft.stints.map(baselineFor).find((baseline) => baseline?.averageLapSeconds != null)?.averageLapSeconds;
  if (baselinePace != null) return baselinePace;
  const paceSource = draft.stints.map(sourceFor).find((source) => usablePace(source, draft));
  return paceSource?.averageLapSeconds ?? live();
}

function withRaceLength(current: PlannerDraft, raceLength: RacePlanLength): PlannerDraft {
  const totalLaps = raceLength.mode === "time" ? estimateRaceLaps(raceLength.durationSeconds, raceLength.averageLapSeconds) : null;
  if (totalLaps == null) return { ...current, raceLength };
  return { ...current, raceLength, totalLaps, stints: withFinalEnd(current.stints, totalLaps) };
}

function attachedSourcesExcept(draft: PlannerDraft, targetIndex: number, sourceFor: SourceLookup): StintSummary[] {
  return draft.stints.flatMap((stint, row) => {
    if (row === targetIndex || stint.sourceSessionId == null || stint.sourceStintId == null) return [];
    const source = sourceFor(stint);
    return source ? [source] : [];
  });
}

function compatiblePi(draft: PlannerDraft, stint: StintSummary, attached: readonly StintSummary[]) {
  if (draft.gameId !== "fm-2023") return true;
  return draft.pi == null ? attached.every((source) => source.pi === stint.pi) : stint.pi === draft.pi;
}

function compatibleSourcesFor(draft: PlannerDraft, sources: readonly SourceCandidate[], selectedSessionId: number | null, targetIndex: number, sourceFor: SourceLookup): SourceCandidate[] {
  const attached = attachedSourcesExcept(draft, targetIndex, sourceFor);
  const planStint = draft.stints[targetIndex]!;
  return sources.filter(({ session, stint }) => {
    const sameIdentity = sameCarAndTrack(draft, stint) && compatiblePi(draft, stint, attached);
    const matches = sameIdentity && stint.fuelUnit === draft.fuelUnit && planStint.compounds.every((compound, index) => compound == null || compound === stint.compounds[index]);
    const selectedSession = selectedSessionId == null || session.id === selectedSessionId || planStint.sourceSessionId === session.id;
    const currentSource = planStint.sourceSessionId === session.id && planStint.sourceStintId === stint.id;
    return session.ownership === "mine" && selectedSession && (currentSource || matches);
  });
}

function sourceMatchesStint(draft: PlannerDraft, stint: RacePlanStintInput, source: StintSummary) {
  return sameCarAndTrack(draft, source) && (draft.gameId !== "fm-2023" || source.pi === draft.pi) && source.fuelUnit === draft.fuelUnit &&
    stint.compounds.every((compound, index) => compound === source.compounds[index]);
}

function stintSourceAvailable(draft: PlannerDraft, stint: RacePlanStintInput, sources: readonly SourceCandidate[]) {
  if (stint.sourceSessionId == null && stint.sourceStintId == null) return true;
  const source = sources.find(({ session, stint: item }) => session.ownership === "mine" && item.sessionId === stint.sourceSessionId && item.id === stint.sourceStintId);
  return source != null && sourceMatchesStint(draft, stint, source.stint);
}

function draftSourcesAvailable(draft: PlannerDraft, sources: readonly SourceCandidate[]) {
  return draft.stints.every((stint) => stintSourceAvailable(draft, stint, sources));
}

function parseSourceValue(value: string): { sessionId: string; stintId: string } {
  const separator = value.indexOf(":");
  if (separator === -1) return { sessionId: "", stintId: "" };
  return { sessionId: value.slice(0, separator), stintId: value.slice(separator + 1) };
}

function evidenceAgrees(source: StintSummary, attached: RacePlanStintInput, evidence: StintSummary) {
  return evidence.gameId === source.gameId && evidence.carId === source.carId && evidence.trackId === source.trackId &&
    evidence.pi === source.pi && evidence.fuelUnit === source.fuelUnit &&
    attached.compounds.every((compound, slot) => compound === evidence.compounds[slot]);
}

/** The first attached source sets the plan identity; later ones may only fill a missing PI they all agree on. */
function identityFromSource(current: PlannerDraft, index: number, source: StintSummary | undefined, sourceFor: SourceLookup): Partial<PlannerDraft> {
  if (!source) return {};
  const others = current.stints.flatMap((item, row) => {
    if (row === index || item.sourceSessionId == null || item.sourceStintId == null) return [];
    const evidence = sourceFor(item);
    return evidence ? [{ stint: item, evidence }] : [];
  });
  if (others.length === 0) return { carId: source.carId, trackId: source.trackId, pi: source.pi, fuelUnit: source.fuelUnit, generation: source.fuelUnit === current.fuelUnit ? current.generation : null };
  return current.pi == null && others.every(({ stint, evidence }) => evidenceAgrees(source, stint, evidence)) ? { pi: source.pi } : {};
}

function splittableIndex(stints: readonly RacePlanStintInput[]) {
  return stints.findIndex((stint, index) => stint.endLap - (stints[index - 1]?.endLap ?? 0) >= 2);
}

function splitStint(stints: RacePlanStintInput[], index: number): RacePlanStintInput[] {
  const previousEnd = stints[index - 1]?.endLap ?? 0;
  const stint = stints[index]!;
  const splitEnd = previousEnd + Math.floor((stint.endLap - previousEnd) / 2);
  return [...stints.slice(0, index), { ...stint, endLap: splitEnd }, emptyStint(stint.endLap), ...stints.slice(index + 1)];
}

function withoutStint(draft: PlannerDraft, index: number): RacePlanStintInput[] {
  return draft.stints.filter((_, row) => row !== index).map((item, row, all) => row === all.length - 1 ? { ...item, endLap: draft.totalLaps } : item);
}

function blankForecast(result: StintForecast): StintForecast {
  return { ...result, consumed: null, fuelEnd: null, fuelWarning: false, tires: result.tires.map((tire) => ({ ...tire, health: null })) };
}

function finiteNonnegative(value: number | null | undefined): value is number {
  return value != null && Number.isFinite(value) && value >= 0;
}

function refuelAmount(previousFuel: number | null | undefined, startFuel: number | null): number | null {
  if (!finiteNonnegative(previousFuel) || startFuel == null || !Number.isFinite(startFuel)) return null;
  return Math.max(0, startFuel - previousFuel);
}

function fuelInputValue(fuelUnit: StrategyFuelUnit, startFuel: number | null): number | null {
  if (startFuel == null) return null;
  return fuelUnit === "tankFraction" ? startFuel * 100 : startFuel;
}

function fuelFromInput(fuelUnit: StrategyFuelUnit, value: number): number {
  return fuelUnit === "tankFraction" ? value / 100 : value;
}

function tireWarningText(tire: TireForecast, m: RaceStrategyMessages): string {
  if (tire.health == null) return "";
  if (tire.health <= tire.deadPct) return ` · ${m.race_plan_dead_warning()}`;
  return tire.health <= tire.cliffPct ? ` · ${m.race_plan_cliff_warning()}` : "";
}

function tireLifeText(tire: TireForecast, m: RaceStrategyMessages): string {
  if (tire.zeroWear) return m.race_plan_tire_no_wear();
  if (tire.cliffLaps == null || tire.deadLaps == null) return m.strategy_unavailable();
  return m.race_plan_tire_life({ cliff: tire.cliffLaps.toFixed(1), dead: tire.deadLaps.toFixed(1) });
}

function usePlannerSources(gameId: GameId, sessions: SessionMeta[], selectedSessionId: number | null, draft: PlannerDraft) {
  const { api } = useRaceStrategyHost();
  const sourceSessionIds = [...new Set([selectedSessionId, ...draft.stints.map((stint) => stint.sourceSessionId)].filter((id): id is number => id != null && sessions.some((session) => session.id === id)))];
  const sourceSessions = sessions.filter((session) => sourceSessionIds.includes(session.id));
  const sourceQueries = useQueries({ queries: sourceSessions.map((session) => ({
    queryKey: strategyKeys.stints(gameId, session.id),
    queryFn: async () => StintsResponseSchema.parse(await api.stints(gameId, session.id)),
    refetchOnMount: "always" as const,
  })) });
  const sources: SourceCandidate[] = sourceQueries.flatMap((query, index) => (query.data?.stints ?? []).filter((stint) => stint.status === "completed" || stint.status === "interrupted").map((stint) => ({ session: sourceSessions[index]!, stint })));
  return { sourceQueries, sources };
}

type CatalogLabels = ReturnType<typeof useCatalogLabels>;

function sourceLabel(source: StintSummary, labels: CatalogLabels) {
  return `${new Date(source.endedAt ?? source.startedAt).toLocaleString()} · ${labels.carLabel(source.carId)} / ${labels.trackLabel(source.trackId)}`;
}

function BaselineSources({ draft, baselineFor, labels }: { draft: PlannerDraft; baselineFor: BaselineLookup; labels: CatalogLabels }) {
  const { m } = useRaceStrategyHost();
  const { weatherText } = useStrategyFormat();
  const baselines = [...new Map(draft.stints.flatMap((stint) => {
    const key = sourceGroupKey(stint.sourceStints), baseline = baselineFor(stint);
    return key && baseline ? [[key, baseline] as const] : [];
  })).values()];
  if (baselines.length === 0) return null;
  return <>{baselines.map((baseline) => <section key={sourceGroupKey(baseline.sources.map((source) => ({ sessionId: source.sessionId, stintId: source.id }))) ?? "sources"} aria-label={m.race_plan_sources_label()} className="rounded border border-app-border bg-app-bg p-3 text-app-detail text-app-text-muted">
    <h3 className="font-semibold">{m.race_plan_sources_count({ count: new Set(baseline.sources.map((source) => source.sessionId)).size })} · {weatherText(draft.weather ?? "any")}</h3>
    <ul>{baseline.sources.map((source) => <li key={`${source.sessionId}:${source.id}`}>{sourceLabel(source, labels)} · {m.review_session()} {source.sessionId} · {m.strategy_eligible_laps({ count: source.fuel.eligibleLaps })}</li>)}</ul>
  </section>)}</>;
}

function lapTimeText(seconds: number) {
  return seconds > 0 ? formatLapSeconds(seconds) : "";
}

function lapTimeValue(text: string) {
  return text.trim() === "" ? 0 : parseLapTime(text);
}

function LapTimeInput({ value, disabled, onCommit }: { value: number; disabled: boolean; onCommit(seconds: number): void }) {
  const { m, Input } = useRaceStrategyHost();
  const [text, setText] = useState(() => lapTimeText(value));
  useEffect(() => {
    if (lapTimeValue(text) !== value) setText(lapTimeText(value));
  }, [value]);
  const invalid = lapTimeValue(text) == null;
  return <div className="min-w-0">
    <label className="min-w-0 text-app-detail">{m.strategy_average_lap()}<Input className="mt-1 w-full bg-app-bg text-app-detail" disabled={disabled} inputMode="decimal" placeholder="m:ss.sss" value={text} aria-invalid={invalid || undefined} aria-describedby={invalid ? "race-plan-error-lap-time" : undefined} onChange={(event) => {
      setText(event.target.value);
      const parsed = lapTimeValue(event.target.value);
      if (parsed != null) onCommit(parsed);
    }} /></label>
    {invalid && <p id="race-plan-error-lap-time" className="mt-1 text-app-compact text-status-warning">{m.race_plan_error_lap_time()}</p>}
  </div>;
}

type DurationParts = { hours: number | null; minutes: number | null };

function splitDuration(seconds: number): DurationParts {
  if (seconds === 0) return { hours: null, minutes: null };
  const hours = Math.floor(seconds / 3600);
  return { hours, minutes: (seconds - hours * 3600) / 60 };
}

function joinDuration({ hours, minutes }: DurationParts) {
  return (hours ?? 0) * 3600 + (minutes ?? 0) * 60;
}

function TimedLengthFields({ timedLength, estimatedLaps, measuredPace, disabled, issue, onChange }: { timedLength: TimedLength; estimatedLaps: number | null; measuredPace: number | null; disabled: boolean; issue: DraftIssue | undefined; onChange(raceLength: RacePlanLength): void }) {
  const { m, Button } = useRaceStrategyHost();
  const [parts, setParts] = useState(() => splitDuration(timedLength.durationSeconds));
  useEffect(() => {
    if (joinDuration(parts) !== timedLength.durationSeconds) setParts(splitDuration(timedLength.durationSeconds));
  }, [timedLength.durationSeconds]);
  const commit = (next: DurationParts) => {
    setParts(next);
    onChange({ ...timedLength, durationSeconds: joinDuration(next) });
  };
  return <>
    <NumberField label={m.race_plan_duration_hours()} className="mt-1 w-full bg-app-bg text-app-detail" disabled={disabled} integer min={0} max={168} value={parts.hours} {...invalidProps(issue)} onCommit={(value) => commit({ ...parts, hours: value })} onClear={() => commit({ ...parts, hours: null })} />
    <NumberField label={m.race_plan_duration_mins()} className="mt-1 w-full bg-app-bg text-app-detail" disabled={disabled} min={0} value={parts.minutes} {...invalidProps(issue)} onCommit={(value) => commit({ ...parts, minutes: value })} onClear={() => commit({ ...parts, minutes: null })} />
    <div className="min-w-0 sm:col-span-2"><FieldError issue={issue} /></div>
    <LapTimeInput value={timedLength.averageLapSeconds} disabled={disabled} onCommit={(averageLapSeconds) => onChange({ ...timedLength, averageLapSeconds })} />
    <div className="min-w-0 text-app-detail sm:col-span-2">
      <p data-testid="race-time-estimate" role="status">{estimatedLaps == null ? m.race_plan_time_unavailable() : m.race_plan_time_estimate_lap({ laps: estimatedLaps, lap: formatLapSeconds(timedLength.averageLapSeconds) })}</p>
      <Button variant="app-ghost" type="button" className="mt-1" disabled={disabled || measuredPace == null} onClick={() => { if (measuredPace != null) onChange({ ...timedLength, averageLapSeconds: measuredPace }); }}>{measuredPace == null ? m.race_plan_use_measured_pace() : m.race_plan_use_measured_pace_value({ pace: formatLapSeconds(measuredPace) })}</Button>
    </div>
  </>;
}

type CatalogOption = { value: string; label: string };

function catalogOptions(ids: readonly string[], current: string, label: (id: string) => string): CatalogOption[] {
  const all = current && !ids.includes(current) ? [current, ...ids] : ids;
  return all.map((id) => ({ value: id, label: label(id) }));
}

export function useStableOptions(options: CatalogOption[]) {
  const previous = useRef(options);
  const unchanged = previous.current.length === options.length
    && previous.current.every((option, index) => option.value === options[index]!.value && option.label === options[index]!.label);
  if (!unchanged) previous.current = options;
  return previous.current;
}

function useCatalogOptions(ids: readonly string[], current: string, label: (id: string) => string) {
  return useStableOptions(catalogOptions(ids, current, label));
}

function SourceSessionField({ draft, sessions, labels, disabled, selectedSessionId, selectSession }: {
  draft: PlannerDraft; sessions: SessionMeta[]; labels: CatalogLabels; disabled: boolean; selectedSessionId: number | null; selectSession(value: string): void;
}) {
  const { m, Select } = useRaceStrategyHost();
  if (draft.stints.some((stint) => stint.sourceStints?.length)) return null;
  return <label className="min-w-0 text-app-detail">{m.race_plan_source_session()}<Select className="mt-1 w-full min-w-0 bg-app-bg text-app-detail" disabled={disabled} value={selectedSessionId ?? ""} onChange={(event) => selectSession(event.target.value)}><option value="">{m.race_plan_manual_source()}</option>{sessions.map((session) => <option key={session.id} value={session.id}>{new Date(session.createdAt).toLocaleString()} · {labels.carLabel(session.carId)} / {labels.trackLabel(session.trackId)} · {m.review_session()} {session.id}</option>)}</Select></label>;
}

function TotalLapsField({ draft, issue, disabled, update }: { draft: PlannerDraft; issue: DraftIssue | undefined; disabled: boolean; update(patch: Partial<PlannerDraft>): void }) {
  const { m } = useRaceStrategyHost();
  return <div className="min-w-0"><NumberField label={m.race_plan_total_laps()} className="mt-1 w-full bg-app-bg text-app-detail" disabled={disabled} integer min={1} max={10000} value={draft.totalLaps} invalidMessage={m.race_plan_error_total_laps()} {...invalidProps(issue)} onCommit={(totalLaps) => update({ totalLaps, stints: withFinalEnd(draft.stints, totalLaps) })} /><FieldError issue={issue} /></div>;
}

function PiField({ gameId, draft, issue, disabled, update }: { gameId: GameId; draft: PlannerDraft; issue: DraftIssue | undefined; disabled: boolean; update(patch: Partial<PlannerDraft>): void }) {
  const { m } = useRaceStrategyHost();
  if (gameId !== "fm-2023") return null;
  return <div className="min-w-0"><NumberField label={m.cars_pi()} className="mt-1 w-full bg-app-bg text-app-detail" disabled={disabled} integer min={0} value={draft.pi} {...invalidProps(issue)} onCommit={(pi) => update({ pi })} onClear={() => update({ pi: null })} /><FieldError issue={issue} /></div>;
}

function PlanFields({ gameId, draft, sessions, labels, issues, selectedSessionId, timedLength, estimatedLaps, measuredPace, disabled, update, setRaceLength, selectSession }: {
  gameId: GameId; draft: PlannerDraft; sessions: SessionMeta[]; labels: CatalogLabels; issues: readonly DraftIssue[]; selectedSessionId: number | null; timedLength: TimedLength | null; estimatedLaps: number | null; measuredPace: number | null; disabled: boolean;
  update(patch: Partial<PlannerDraft>): void; setRaceLength(raceLength: RacePlanLength): void; selectSession(value: string): void;
}) {
  const { m, Input, Select, Textarea, SearchSelect } = useRaceStrategyHost();
  const pm = plannerMessages(m);
  const nameIssue = issueFor(issues, "name"), carIssue = issueFor(issues, "car"), trackIssue = issueFor(issues, "track");
  const minStopsIssue = issueFor(issues, "minPitStops"), maxStopsIssue = issueFor(issues, "maxPitStops");
  const capacityIssue = issueFor(issues, "capacity"), reserveIssue = issueFor(issues, "reserve");
  const fractional = draft.fuelUnit === "tankFraction";
  const scale = fractional ? 100 : 1;
  const capacityValue = draft.generation == null ? null : draft.generation.fuelCapacity * scale;
  const reserveValue = draft.generation == null ? null : draft.generation.fuelReserve * scale;
  const setCapacity = (value: number) => {
    const fuelCapacity = value / scale;
    const existing = draft.generation;
    update({ generation: existing ? { ...existing, fuelCapacity } : { fuelCapacity, fuelReserve: 0, energyReserveFraction: 0 } });
  };
  const setReserve = (value: number) => {
    if (draft.generation) update({ generation: { ...draft.generation, fuelReserve: value / scale } });
  };
  const carOptions = useCatalogOptions(labels.cars, draft.carId, labels.carLabel);
  const trackOptions = useCatalogOptions(labels.tracks, draft.trackId, labels.trackLabel);
  return <div className="grid min-w-0 gap-3 sm:grid-cols-2">
    <div className="min-w-0"><label className="min-w-0 text-app-detail">{m.race_plan_name()}<Input className="mt-1 w-full min-w-0 bg-app-bg text-app-detail" disabled={disabled} value={draft.name} {...invalidProps(nameIssue)} onChange={(event) => update({ name: event.target.value })} /></label><FieldError issue={nameIssue} /></div>
    <SourceSessionField draft={draft} sessions={sessions} labels={labels} disabled={disabled} selectedSessionId={selectedSessionId} selectSession={selectSession} />
    <label className="min-w-0 text-app-detail">{m.race_plan_length_mode()}<Select aria-label={m.race_plan_length_mode()} className="mt-1 w-full bg-app-bg text-app-detail" disabled={disabled} value={timedLength ? "time" : "laps"} onChange={(event) => setRaceLength(event.target.value === "time" ? { mode: "time", durationSeconds: 0, averageLapSeconds: measuredPace ?? 0 } : { mode: "laps" })}><option value="laps">{m.label_laps()}</option><option value="time">{m.race_plan_time()}</option></Select></label>
    {timedLength ? <TimedLengthFields timedLength={timedLength} estimatedLaps={estimatedLaps} measuredPace={measuredPace} disabled={disabled} issue={issueFor(issues, "duration")} onChange={setRaceLength} />
      : <TotalLapsField draft={draft} issue={issueFor(issues, "totalLaps")} disabled={disabled} update={update} />}
    <label className="min-w-0 text-app-detail">{m.race_plan_fuel_unit()}<Select className="mt-1 w-full bg-app-bg text-app-detail" disabled={disabled} value={draft.fuelUnit} onChange={(event) => update({ fuelUnit: event.target.value as StrategyFuelUnit, generation: null })}><option value="L">{m.race_plan_unit_litres()}</option><option value="tankFraction">{m.race_plan_tank_fraction()}</option></Select></label>
    <div className="min-w-0 text-app-detail"><span className="block">{m.analyse_car_label()}</span><SearchSelect className="mt-1 w-full min-w-0" value={draft.carId} options={carOptions} placeholder={m.race_plan_select_car()} ariaLabel={m.analyse_car_label()} disabled={disabled} {...invalidProps(carIssue)} onChange={(carId) => update({ carId })} /><FieldError issue={carIssue} /></div>
    <div className="min-w-0 text-app-detail"><span className="block">{m.analyse_track_label()}</span><SearchSelect className="mt-1 w-full min-w-0" value={draft.trackId} options={trackOptions} placeholder={m.race_plan_select_track()} ariaLabel={m.analyse_track_label()} disabled={disabled} {...invalidProps(trackIssue)} onChange={(trackId) => update({ trackId })} /><FieldError issue={trackIssue} /></div>
    <PiField gameId={gameId} draft={draft} issue={issueFor(issues, "pi")} disabled={disabled} update={update} />
    <div className="min-w-0"><NumberField label={`${m.race_plan_capacity()} (${fractional ? "%" : "L"})`} className="mt-1 w-full bg-app-bg text-app-detail" disabled={disabled} min={0.001} max={fractional ? 100 : undefined} value={capacityValue} {...invalidProps(capacityIssue)} onCommit={setCapacity} onClear={() => update({ generation: null })} /><FieldError issue={capacityIssue} /></div>
    <div className="min-w-0"><NumberField label={`${m.race_plan_reserve()} (${fractional ? "%" : "L"})`} className="mt-1 w-full bg-app-bg text-app-detail" disabled={disabled || draft.generation == null} min={0} max={fractional ? 100 : undefined} value={reserveValue} {...invalidProps(reserveIssue)} onCommit={setReserve} onClear={() => draft.generation && update({ generation: { ...draft.generation, fuelReserve: 0 } })} /><FieldError issue={reserveIssue} /></div>
    <div className="min-w-0"><NumberField label={pm.race_plan_min_pit_stops()} className="mt-1 w-full bg-app-bg text-app-detail" disabled={disabled} integer min={0} max={10000} value={draft.minPitStops ?? null} invalidMessage={pm.race_plan_error_pit_stops_invalid()} {...invalidProps(minStopsIssue)} onCommit={(minPitStops) => update({ minPitStops })} onClear={() => update({ minPitStops: undefined })} /><FieldError issue={minStopsIssue} /></div>
    <div className="min-w-0"><NumberField label={pm.race_plan_max_pit_stops()} className="mt-1 w-full bg-app-bg text-app-detail" disabled={disabled} integer min={0} max={10000} value={draft.maxPitStops ?? null} invalidMessage={pm.race_plan_error_pit_stops_invalid()} {...invalidProps(maxStopsIssue)} onCommit={(maxPitStops) => update({ maxPitStops })} onClear={() => update({ maxPitStops: undefined })} /><FieldError issue={maxStopsIssue} /></div>
    <label className="min-w-0 text-app-detail sm:col-span-2">{m.race_plan_notes()}<Textarea className="mt-1 w-full min-w-0 bg-app-bg text-app-detail" disabled={disabled} maxLength={4000} rows={2} value={draft.notes} onChange={(event) => update({ notes: event.target.value })} /></label>
  </div>;
}

interface StintEditorContext {
  gameId: GameId;
  draft: PlannerDraft;
  disabled: boolean;
  timed: boolean;
  forecasts: StintForecast[];
  labels: CatalogLabels;
  issues: readonly DraftIssue[];
  sourceFor: SourceLookup;
  baselineFor: BaselineLookup;
  compatibleSources(index: number): SourceCandidate[];
  chooseSource(index: number, value: string): void;
  setStint(index: number, patch: Partial<RacePlanStintInput>): void;
  setChangeTires(index: number, change: boolean): void;
  conditionsSourceAt(index: number): "forecast" | "driver" | "default" | undefined;
  setExpectedConditions(index: number, conditions: WetnessBucket | undefined): void;
  removeStint(index: number): void;
  fuelText(value: number): string;
  anchorId(index: number): string;
}

function SourceSelect({ ctx, index, stint }: { ctx: StintEditorContext; index: number; stint: RacePlanStintInput }) {
  const { m, Select } = useRaceStrategyHost();
  const compatible = ctx.compatibleSources(index);
  const sourceValue = stint.sourceSessionId == null || stint.sourceStintId == null ? "" : `${stint.sourceSessionId}:${stint.sourceStintId}`;
  const missing = sourceValue && !compatible.some(({ stint: source }) => source.id === stint.sourceStintId);
  const issue = issueFor(ctx.issues, "source", index);
  return <div className="min-w-0"><label className="min-w-0 text-app-detail">{m.race_plan_evidence()}<Select className="mt-1 w-full min-w-0 bg-app-bg text-app-detail" disabled={ctx.disabled} value={sourceValue} {...invalidProps(issue)} onChange={(event) => ctx.chooseSource(index, event.target.value)}><option value="">{m.race_plan_manual_source()}</option>{missing && <option value={sourceValue}>{m.race_plan_source_unavailable()}</option>}{compatible.map(({ session, stint: source }) => <option key={`${session.id}:${source.id}`} value={`${session.id}:${source.id}`}>{sourceLabel(source, ctx.labels)} · {m.strategy_stint({ ordinal: source.ordinal })} · {m.review_session()} {session.id}</option>)}</Select></label><FieldError issue={issue} /></div>;
}

function ExpectedConditionsSelect({ ctx, index, stint }: { ctx: StintEditorContext; index: number; stint: RacePlanStintInput }) {
  const { m, Select } = useRaceStrategyHost();
  const pm = plannerMessages(m);
  if (ctx.gameId === "fm-2023" || ctx.gameId === "ac-evo") return null;
  const issue = issueFor(ctx.issues, "compound", index);
  const source = ctx.conditionsSourceAt(index);
  const value = stint.expectedConditions ?? "";
  return <div className="min-w-0 space-y-1">
    <label className="min-w-0 text-app-detail">{pm.race_plan_conditions()}<Select className="mt-1 w-full bg-app-bg text-app-detail" disabled={ctx.disabled} value={value} {...invalidProps(issue)} onChange={(event) => ctx.setExpectedConditions(index, event.target.value === "" ? undefined : event.target.value as WetnessBucket)}><option value="">{pm.race_plan_conditions_default()}</option><option value="dry">{pm.race_plan_condition_dry()}</option><option value="damp">{pm.race_plan_condition_damp()}</option><option value="wet">{pm.race_plan_condition_wet()}</option><option value="very-wet">{pm.race_plan_condition_very_wet()}</option></Select></label>
    {source === "forecast" && <p data-testid="conditions-from-forecast" className="text-app-compact text-app-text-muted">{pm.race_plan_conditions_from_forecast()}</p>}
    <FieldError issue={issue} />
  </div>;
}

function CompoundSelects({ ctx, index, stint }: { ctx: StintEditorContext; index: number; stint: RacePlanStintInput }) {
  const { m, Select, Button } = useRaceStrategyHost();
  const compoundOptions = [...new Set([...getTireCompoundOptions(ctx.gameId), ...stint.compounds.filter((value): value is string => value != null)])];
  const locked = ctx.disabled || (index > 0 && stint.changeTires === false);
  const previous = ctx.draft.stints[index - 1];
  const setCompounds = (compounds: RacePlanStintInput["compounds"]) => ctx.setStint(index, { compounds, sourceStints: undefined });
  const setCompound = (wheelIndex: number, value: string) => setCompounds(stint.compounds.map((current, slot) => slot === wheelIndex ? value || null : current) as RacePlanStintInput["compounds"]);
  return <div className="space-y-2">
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{wheels.map((wheel, wheelIndex) => <label key={wheel} className="min-w-0 text-app-detail">{wheel} {m.label_tires()}<Select aria-label={`${wheel} ${m.label_tires()}`} className="mt-1 w-full min-w-0 bg-app-bg text-app-detail" disabled={locked} value={stint.compounds[wheelIndex] ?? ""} onChange={(event) => { setCompound(wheelIndex, event.target.value); }}><option value="">{m.strategy_unknown()}</option>{compoundOptions.map((compound) => <option key={compound} value={compound}>{compoundLabel(compound, m)}</option>)}</Select></label>)}</div>
    <div className="flex flex-wrap gap-2">
      <Button variant="app-outline" size="app-sm" type="button" disabled={locked} onClick={() => { const first = stint.compounds[0]; setCompounds([first, first, first, first]); }}>{m.race_plan_apply_fl_all()}</Button>
      {previous && <Button variant="app-outline" size="app-sm" type="button" disabled={locked} onClick={() => setCompounds([...previous.compounds])}>{m.race_plan_copy_previous_stint()}</Button>}
    </div>
  </div>;
}

function StintEvidence({ ctx, stint }: { ctx: StintEditorContext; stint: RacePlanStintInput }) {
  const { m } = useRaceStrategyHost();
  const { weatherText, stintStatusText } = useStrategyFormat();
  const evidence = ctx.sourceFor(stint);
  const baseline = stint.sourceStints?.length ? ctx.baselineFor(stint) : undefined;
  if (evidence) return <div className="space-y-1 border-t border-app-border pt-2 text-app-compact text-app-text-muted"><p>{m.race_plan_snapshot({ session: evidence.sessionId, stint: evidence.ordinal, laps: evidence.completedLaps, fuelLaps: evidence.fuel.eligibleLaps, tireLaps: evidence.tires.map((rate) => rate.eligibleLaps).join("/") })}</p><p>{m.race_plan_source_details({ date: sourceLabel(evidence, ctx.labels), status: stintStatusText(evidence.status), setup: evidence.compatibility.setupKey ?? m.strategy_unknown(), conditions: weatherText(evidence.compatibility.conditions.weather) })}</p></div>;
  if (baseline) return <ul className="border-t border-app-border pt-2 text-app-compact text-app-text-muted">{baseline.sources.map((source) => <li key={`${source.sessionId}:${source.id}`}>{sourceLabel(source, ctx.labels)} · {m.review_session()} {source.sessionId} · {m.strategy_eligible_laps({ count: source.fuel.eligibleLaps })}</li>)}</ul>;
  return <p className="text-app-compact text-app-text-muted">{m.race_plan_no_evidence()}</p>;
}

function FuelForecast({ draft, forecast, m }: { draft: PlannerDraft; forecast: StintForecast; m: RaceStrategyMessages }) {
  const fraction = draft.fuelUnit === "tankFraction";
  const used = forecast.consumed == null ? m.race_plan_projection_unavailable()
    : m.race_plan_fuel_used({ value: fraction ? (forecast.consumed * 100).toFixed(1) : forecast.consumed.toFixed(1), unit: fraction ? m.race_plan_unit_percent() : m.race_plan_unit_litres() });
  const end = forecast.fuelEnd == null ? m.race_plan_fuel_end_unknown()
    : m.race_plan_fuel_end({ value: planFuelText(draft.fuelUnit, forecast.fuelEnd, m) });
  return <><br />{used} · {end}{forecast.fuelWarning && <strong className="block text-status-danger">{m.race_plan_fuel_short()}</strong>}</>;
}

function TireDetails({ stint, forecast }: { stint: RacePlanStintInput; forecast: StintForecast }) {
  const { m } = useRaceStrategyHost();
  const worst = worstTireOf(forecast);
  const alerts = stintAlerts(forecast);
  return <details open={alerts.tireDead || alerts.tireCliff} className="min-w-0 text-app-detail text-app-text-muted tabular-nums">
    <summary className="cursor-pointer text-app-text max-sm:min-h-11 max-sm:py-2"><span className="font-medium">{m.race_plan_tire_details()}</span> · {worst ? m.race_plan_tire_digest({ wheel: worst.wheel, value: worst.health.toFixed(1) }) : m.race_plan_projection_unavailable()}</summary>
    <div className="mt-1 space-y-1">{forecast.tires.map((tire, wheelIndex) => <div key={wheels[wheelIndex]}>
      <p>{wheels[wheelIndex]} · {tire.health == null ? m.race_plan_projection_unavailable() : `${tire.health.toFixed(1)}%`} · {m.pit_cliff()} {tire.cliffPct}% · {m.pit_dead()} {tire.deadPct}%{tireWarningText(tire, m)}</p>
      <p data-testid="race-plan-tire-life">{compoundLabel(stint.compounds[wheelIndex] ?? null, m)} · {tireLifeText(tire, m)}</p>
    </div>)}</div>
  </details>;
}

function StintForecastView({ ctx, stint, forecast }: { ctx: StintEditorContext; stint: RacePlanStintInput; forecast: StintForecast }) {
  const { m } = useRaceStrategyHost();
  return <div className="grid min-w-0 gap-2 sm:grid-cols-2">
    <p className="break-words text-app-detail tabular-nums">{m.race_plan_duration({ laps: forecast.laps })}<FuelForecast draft={ctx.draft} forecast={forecast} m={m} /></p>
    <div className="min-w-0 space-y-1 text-app-detail text-app-text-muted tabular-nums"><p>{forecast.tiresFresh ? m.race_plan_fresh_tires() : m.race_plan_tires_carried()}</p>
      <TireDetails stint={stint} forecast={forecast} />
    </div>
  </div>;
}

function StintResources({ ctx, index, stint, forecast }: { ctx: StintEditorContext; index: number; stint: RacePlanStintInput; forecast: StintForecast }) {
  const { m } = useRaceStrategyHost();
  const fuelToAdd = refuelAmount(ctx.forecasts[index - 1]?.fuelEnd, stint.startFuel);
  return <>
    <p data-testid="race-plan-required-fuel" className="text-app-detail font-semibold tabular-nums">{m.race_plan_required_fuel({ value: forecast.consumed == null ? m.strategy_unavailable() : ctx.fuelText(forecast.consumed) })}</p>
    {ctx.draft.gameId === "lmu" && <div className="space-y-1 text-app-detail tabular-nums">
      <p data-testid="race-plan-required-energy">{m.race_plan_energy_required({ value: forecast.virtualEnergyUsed == null ? m.strategy_unavailable() : (forecast.virtualEnergyUsed * 100).toFixed(1) })}</p>
      <p className="text-app-text-muted">{m.race_plan_energy_assumption()}</p>
    </div>}
    {index > 0 && <p data-testid="race-plan-refuel" className="text-app-detail">{fuelToAdd == null ? m.race_plan_refuel_unavailable() : m.race_plan_refuel({ value: ctx.fuelText(fuelToAdd) })}</p>}
  </>;
}

function StintEditor({ ctx, index, stint }: { ctx: StintEditorContext; index: number; stint: RacePlanStintInput }) {
  const { m, Button } = useRaceStrategyHost();
  const { draft, disabled } = ctx;
  const forecast = ctx.forecasts[index]!;
  const lastTimed = ctx.timed && index === draft.stints.length - 1;
  const endIssue = issueFor(ctx.issues, "stintEnd", index), fuelIssue = issueFor(ctx.issues, "stintFuel", index);
  const fuelUnitText = draft.fuelUnit === "tankFraction" ? m.race_plan_unit_percent() : m.race_plan_unit_litres();
  return <fieldset id={ctx.anchorId(index)} tabIndex={-1} className="min-w-0 space-y-3 rounded border border-app-border p-3 focus-visible:outline-2 focus-visible:outline-app-accent">
    <legend className="px-1 text-app-detail font-medium">{m.race_plan_stint({ ordinal: index + 1 })}</legend>
    <div className="grid min-w-0 gap-3 sm:grid-cols-2">
      <div className="min-w-0"><NumberField label={m.race_plan_end_lap()} className="mt-1 w-full bg-app-bg text-app-detail" disabled={disabled || lastTimed} integer min={0} value={stint.endLap} invalidMessage={m.race_plan_error_stint_end_order({ stint: index + 1 })} {...invalidProps(endIssue)} onCommit={(endLap) => ctx.setStint(index, { endLap })} /><FieldError issue={endIssue} /></div>
      {!stint.sourceStints?.length && <SourceSelect ctx={ctx} index={index} stint={stint} />}
      <div className="min-w-0"><NumberField label={`${m.race_plan_start_fuel()} (${fuelUnitText})`} className="mt-1 w-full bg-app-bg text-app-detail" disabled={disabled} min={0} value={fuelInputValue(draft.fuelUnit, stint.startFuel)} {...invalidProps(fuelIssue)} onCommit={(value) => ctx.setStint(index, { startFuel: fuelFromInput(draft.fuelUnit, value) })} onClear={() => ctx.setStint(index, { startFuel: null })} /><FieldError issue={fuelIssue} /></div>
    </div>
    {index > 0 && <label className="flex items-center gap-2 text-app-detail"><input type="checkbox" checked={stint.changeTires !== false} disabled={disabled} onChange={(event) => ctx.setChangeTires(index, event.target.checked)} />{m.race_plan_change_tires()}</label>}
    <ExpectedConditionsSelect ctx={ctx} index={index} stint={stint} />
    <CompoundSelects ctx={ctx} index={index} stint={stint} />
    <StintEvidence ctx={ctx} stint={stint} />
    <StintForecastView ctx={ctx} stint={stint} forecast={forecast} />
    <StintResources ctx={ctx} index={index} stint={stint} forecast={forecast} />
    {draft.stints.length > 1 && <Button variant="app-outline" type="button" disabled={disabled} onClick={() => ctx.removeStint(index)}>{m.race_plan_remove_stint()}</Button>}
  </fieldset>;
}

function saveLabel(pending: boolean, existing: boolean, m: RaceStrategyMessages) {
  if (pending) return m.common_loading();
  return existing ? m.race_plan_save_changes() : m.race_plan_save();
}

function PlannerMessages({ error, notice, retryable, onRetry, onDismiss }: { error: string | null; notice: string | null; retryable: boolean; onRetry(): void; onDismiss(): void }) {
  const { m, Button } = useRaceStrategyHost();
  return <>{error && <p role="alert" className="text-app-detail text-status-danger">{error} <Button variant="app-ghost" type="button" onClick={() => { if (retryable) onRetry(); else onDismiss(); }}>{retryable ? m.race_plan_retry() : m.race_plan_draft_retained()}</Button></p>}{notice && <p role="status" className="text-app-detail text-app-text-muted">{notice}</p>}</>;
}

function lookupSource(snapshots: Map<string, StintSummary>, sources: readonly SourceCandidate[], stint: RacePlanStintInput): StintSummary | null {
  const snapshot = snapshots.get(sourceKey(stint.sourceSessionId, stint.sourceStintId));
  if (snapshot) return snapshot;
  return sources.find(({ session, stint: source }) => source.sessionId === stint.sourceSessionId && source.id === stint.sourceStintId && session.ownership === "mine")?.stint ?? null;
}

/** Undefined means the chosen value no longer names a compatible source; null means manual entry. */
function resolveSourceChoice(value: string, sources: readonly SourceCandidate[], compatible: () => SourceCandidate[]): StintSummary | null | undefined {
  const { sessionId, stintId } = parseSourceValue(value);
  const candidate = sources.find(({ session, stint }) => String(session.id) === sessionId && stint.id === stintId);
  if (!value) return candidate?.stint ?? null;
  if (!candidate) return undefined;
  const isCompatible = compatible().some(({ session, stint }) => session.id === candidate.session.id && stint.id === candidate.stint.id);
  return isCompatible ? candidate.stint : undefined;
}

function stintsWithSource(stints: RacePlanStintInput[], index: number, source: StintSummary | null): RacePlanStintInput[] {
  return stints.map((item, row) => row === index ? {
    ...item,
    sourceSessionId: source?.sessionId ?? null,
    sourceStintId: source?.id ?? null,
    compounds: source ? source.compounds : [null, null, null, null] as RacePlanStintInput["compounds"],
  } : item);
}

function draftForSession(current: PlannerDraft, selected: SessionMeta | undefined): PlannerDraft {
  if (!selected) return current;
  const samePair = current.carId === selected.carId && current.trackId === selected.trackId;
  return { ...current, carId: selected.carId, trackId: selected.trackId, pi: samePair ? current.pi : null };
}

function savedSnapshots(saved: RacePlan) {
  return saved.stints.flatMap((stint) => stint.evidence ? [[sourceKey(stint.sourceSessionId, stint.sourceStintId), stint.evidence] as const] : []);
}

function forecastPlan(draft: PlannerDraft, baselineFor: BaselineLookup, sourceFor: SourceLookup, thresholds: (compound: string) => TireThresholds, blank: boolean): StintForecast[] {
  const results = projectRacePlan(draft, (stint) => baselineFor(stint) ?? sourceFor(stint), thresholds);
  return blank ? results.map(blankForecast) : results;
}

function usePlannerMessages() {
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [retryAction, setRetryAction] = useState<RetryAction | null>(null);
  const clearMessages = () => { setError(null); setNotice(null); };
  return { error, setError, notice, setNotice, retryAction, setRetryAction, clearMessages };
}

function useLivePace(sessionId: number | null | undefined) {
  const { useTelemetryState } = useRaceStrategyHost();
  const simulator = useTelemetryState((state) => state.telemetryView?.simulator ?? null);
  const carId = useTelemetryState((state) => state.telemetryView?.identity.carId ?? null);
  const trackId = useTelemetryState((state) => state.telemetryView?.identity.trackId ?? null);
  const performanceIndex = useTelemetryState((state) => state.telemetryView?.identity.performanceIndex ?? null);
  const liveLaps = useTelemetryState((state) => state.sessionLaps);
  return (draft: PlannerDraft) => simulator != null && liveMatchesDraft({ simulator, carId, trackId, performanceIndex }, draft) && sessionId != null ? livePaceSeconds(liveLaps, sessionId) : null;
}

function usePlanMutation(onSavingChange: ((pending: boolean) => void) | undefined) {
  const save = useSaveRacePlan();
  useSavingNotification(save.isPending, onSavingChange);
  return save;
}

function usePlanThresholds(gameId: GameId) {
  const { useSettings } = useRaceStrategyHost();
  const { displaySettings } = useSettings();
  const overrides = displaySettings.tireThresholdOverrides ?? {};
  return (compound: string): TireThresholds => getTireThresholds(overrides, gameId, compound);
}

type PlannerProps = {
  gameId: GameId; sessionId?: number | null; carId?: string | null; trackId?: string | null; pi?: number | null;
  initialPlan?: RacePlan; initialDraft?: RacePlanInput; initialBaseline?: RacePlanBaseline; cloneName?: string; initialSources?: StintSummary[];
  initialOptions?: RankedPlan[]; initialOptionIndex?: number;
  onSavingChange?: (pending: boolean) => void; onDirtyChange?: (dirty: boolean) => void;
};

function startsDirty(props: PlannerProps) {
  return props.cloneName != null || (props.initialDraft != null && props.initialPlan == null);
}

function usePlannerState(props: PlannerProps, sessions: SessionMeta[]) {
  const { sessionId, initialPlan, initialDraft, initialBaseline, cloneName, initialSources } = props;
  const [rawDraft, setDraft] = useState<PlannerDraft>(() => initialPlannerDraft(props, sessions.find((item) => item.id === sessionId)));
  const draft = useMemo(() => withCarriedCompounds(rawDraft), [rawDraft]);
  const [cleanKey, setCleanKey] = useState<string | null>(() => startsDirty(props) ? null : draftKey(draft));
  const [draftBaselines, setDraftBaselines] = useState(() => initialBaselines(initialPlan, initialDraft, initialSources, initialBaseline));
  const [savedCombo, setSavedCombo] = useState(() => initialSavedCombo(initialPlan, cloneName));
  const [sourceSnapshots, setSourceSnapshots] = useState(() => initialSnapshots(initialPlan, initialSources));
  const [selectedSessionId, setSelectedSessionId] = useState<number | null>(() => initialSelectedSession(initialPlan, initialDraft, sessionId));
  useSessionIdentitySeed(sessions, selectedSessionId, draft, setDraft, setCleanKey);
  const messages = usePlannerMessages();
  return { messages, draft, setDraft, cleanKey, setCleanKey, draftBaselines, setDraftBaselines, savedCombo, setSavedCombo, sourceSnapshots, setSourceSnapshots, selectedSessionId, setSelectedSessionId };
}

type DraftSetter = (update: (current: PlannerDraft) => PlannerDraft) => void;

function useSessionIdentitySeed(sessions: SessionMeta[], selectedSessionId: number | null, draft: PlannerDraft, setDraft: DraftSetter, setCleanKey: (update: (key: string | null) => string | null) => void) {
  useEffect(() => {
    const selected = sessions.find((session) => session.id === selectedSessionId);
    if (!selected || draft.carId || draft.trackId) return;
    const seeded = { ...draft, carId: selected.carId, trackId: selected.trackId };
    setCleanKey((key) => key === draftKey(draft) ? draftKey(seeded) : key);
    setDraft((current) => current.carId || current.trackId ? current : { ...current, carId: selected.carId, trackId: selected.trackId });
  }, [selectedSessionId, sessions]);
}

function useSourceActions({ draft, setDraft, sources, sessions, selectedSessionId, setSelectedSessionId, setSourceSnapshots, sourceFor, compatibleSources, onUnavailable, clearMessages }: {
  draft: PlannerDraft; setDraft: DraftSetter; sources: SourceCandidate[]; sessions: SessionMeta[]; selectedSessionId: number | null;
  setSelectedSessionId(id: number | null): void; setSourceSnapshots(update: (previous: Map<string, StintSummary>) => Map<string, StintSummary>): void;
  sourceFor: SourceLookup; compatibleSources(index: number): SourceCandidate[]; onUnavailable(): void; clearMessages(): void;
}) {
  const chooseSource = (index: number, value: string) => {
    const source = resolveSourceChoice(value, sources, () => compatibleSources(index));
    if (source === undefined) { onUnavailable(); return; }
    const stints = stintsWithSource(draft.stints, index, source);
    setDraft((current) => ({ ...current, ...identityFromSource(current, index, source ?? undefined, sourceFor), stints }));
    if (source) setSourceSnapshots((previous) => new Map(previous).set(sourceKey(source.sessionId, source.id), source));
    setSelectedSessionId(source?.sessionId ?? selectedSessionId); clearMessages();
  };
  const selectSession = (value: string) => {
    const selected = sessions.find((session) => session.id === Number(value));
    setSelectedSessionId(selected?.id ?? null);
    setDraft((current) => draftForSession(current, selected));
    clearMessages();
  };
  return { chooseSource, selectSession };
}

function useSavePlan({ draft, draftValid, draftSourcesValid, save, applySaved, messages }: {
  draft: PlannerDraft; draftValid: boolean; draftSourcesValid: boolean;
  save(input: { id?: string; input: RacePlanInput }): Promise<RacePlan>; applySaved(saved: RacePlan): void;
  messages: { setError(message: string | null): void; setRetryAction(action: RetryAction | null): void; clearMessages(): void };
}) {
  const { m } = useRaceStrategyHost();
  return async () => {
    if (!draftValid) { if (!draftSourcesValid) messages.setError(m.race_plan_source_unavailable()); return; }
    messages.clearMessages(); messages.setRetryAction(null);
    const { id, ...input } = draft;
    const saved = await save({ id, input }).catch(() => null);
    if (saved) applySaved(saved);
    else { messages.setError(m.race_plan_save_error()); messages.setRetryAction({ type: "save" }); }
  };
}

const RACE_FIELD_PREFIXES = ["totalLaps", "raceLength", "weather", "notes", "generation"] as const;

function hasRaceFieldChanges(changed: (prefix: string) => boolean) {
  return RACE_FIELD_PREFIXES.some(changed);
}

function usePlannerSaveActions(
  props: PlannerProps,
  state: ReturnType<typeof usePlannerState>,
  draftValid: boolean,
  draftSourcesValid: boolean,
  save: (input: { id?: string; input: RacePlanInput }) => Promise<RacePlan>,
  applySavedDraft: (saved: RacePlan) => void,
) {
  const { api } = useRaceStrategyHost();
  const [draftId] = useState(() => crypto.randomUUID());
  const [chatPlanId, setChatPlanId] = useState(props.initialPlan?.id);
  const applySaved = (saved: RacePlan) => {
    applySavedDraft(saved);
    if (!chatPlanId) void api.adoptChat(saved.id, draftId).then(() => setChatPlanId(saved.id), () => setChatPlanId(saved.id));
  };
  const savePlan = useSavePlan({ draft: state.draft, draftValid, draftSourcesValid, save, applySaved, messages: state.messages });
  return { draftId, chatPlanId, savePlan };
}

function StrategistChangedGroup({ changed, children }: { changed: boolean; children: ReactNode }) {
  return <div data-strategist-changed={changed || undefined} className={changed ? "rounded ring-2 ring-app-accent" : undefined}>{children}</div>;
}

function StintRow({ index, stint, changed, ctx }: { index: number; stint: RacePlanStintInput; changed: boolean; ctx: StintEditorContext }) {
  return <div data-strategist-changed={changed || undefined} className={changed ? "rounded ring-2 ring-app-accent" : undefined}><StintEditor ctx={ctx} index={index} stint={stint} /></div>;
}

function PlannerStints({ draft, replacedStints, changed, ctx }: { draft: PlannerDraft; replacedStints: boolean; changed(prefix: string): boolean; ctx: StintEditorContext }) {
  return <>{draft.stints.map((stint, index) => <StintRow key={stintKey(stint, index)} index={index} stint={stint} changed={replacedStints || changed(`stints.${index}`)} ctx={ctx} />)}</>;
}

function StrategistSidebar({ draft, labels, planId, draftId, bridge, body }: {
  draft: PlannerDraft; labels: CatalogLabels; planId: string | undefined; draftId: string; bridge: StrategistBridge; body: () => ReturnType<typeof strategistBody>;
}) {
  if (!draft.carId || !draft.trackId) return null;
  return <StrategistPanel planId={planId} draftId={draftId} bridge={bridge} body={body} keyTerms={[labels.trackLabel(draft.trackId), labels.carLabel(draft.carId)]} />;
}

function PlannerStintsHeader({ saving, draft, splitIndex, update }: {
  saving: boolean; draft: PlannerDraft; splitIndex: number; update(patch: Partial<PlannerDraft>): void;
}) {
  return <StintsHeader canSplit={canSplitStint(saving, draft.stints.length, splitIndex)} onAddStop={() => update({ stints: splitStint(draft.stints, splitIndex) })} />;
}

function PlannerFooter({ canSave, saving, existing, savedCombo, savePlan, notice, error, retryAction, setNotice, setError }: {
  canSave: boolean; saving: boolean; existing: boolean; savedCombo: PlanCombo | null;
  savePlan: () => Promise<void>; notice: string | null; error: string | null; retryAction: RetryAction | null;
  setNotice(notice: string | null): void; setError(error: string | null): void;
}) {
  return <>
    <PlannerActions canSave={canSave} saving={saving} existing={existing} savedCombo={savedCombo} onSave={() => void savePlan()} onNotice={setNotice} onError={setError} />
    <PlannerMessages error={error} notice={notice} retryable={retryAction != null} onRetry={() => void savePlan()} onDismiss={() => setError(null)} />
  </>;
}

function useOwnSessions(gameId: GameId) {
  const { useSessions } = useRaceStrategyHost();
  const sessionsQuery = useSessions({ gameId });
  const sessions = useMemo(() => (sessionsQuery.data ?? []).filter((session) => session.ownership === "mine"), [sessionsQuery.data]);
  return { sessionsQuery, sessions };
}

function useDirtyNotification(dirty: boolean, onDirtyChange: ((dirty: boolean) => void) | undefined) {
  const callback = useRef(onDirtyChange);
  callback.current = onDirtyChange;
  useEffect(() => { callback.current?.(dirty); }, [dirty]);
  useEffect(() => () => callback.current?.(false), []);
}

function useSavingNotification(pending: boolean, onSavingChange: ((pending: boolean) => void) | undefined) {
  useEffect(() => { onSavingChange?.(pending); }, [onSavingChange, pending]);
}

function initialSavedCombo(initialPlan: RacePlan | undefined, cloneName: string | undefined) {
  if (cloneName != null || !initialPlan) return null;
  return { gameId: initialPlan.gameId, carId: initialPlan.carId, trackId: initialPlan.trackId };
}

function baselineForStint(baselines: Map<string, RacePlanBaseline>, stint: RacePlanStintInput) {
  const key = sourceGroupKey(stint.sourceStints);
  return key ? baselines.get(key) : undefined;
}

function raceLengthEstimate(draft: PlannerDraft) {
  const timedLength = draft.raceLength?.mode === "time" ? draft.raceLength : null;
  return { timedLength, estimatedLaps: timedLength ? estimateRaceLaps(timedLength.durationSeconds, timedLength.averageLapSeconds) : null };
}

function withStintPatch(stints: RacePlanStintInput[], index: number, patch: Partial<RacePlanStintInput>) {
  return stints.map((stint, row) => row === index ? { ...stint, ...patch } : stint);
}

function planFuelText(fuelUnit: StrategyFuelUnit, value: number, m: RaceStrategyMessages) {
  return fuelUnit === "tankFraction" ? `${(value * 100).toFixed(1)}${m.race_plan_unit_percent()}` : `${value.toFixed(1)} ${m.race_plan_unit_litres()}`;
}

function SourcesAlert({ failed, onRetry }: { failed: boolean; onRetry(): void }) {
  const { m, Button } = useRaceStrategyHost();
  if (!failed) return null;
  return <p role="alert" className="text-app-detail text-status-danger">{m.race_plan_sources_error()} <Button variant="app-outline" type="button" className="underline" onClick={onRetry}>{m.strategy_retry()}</Button></p>;
}

function stintKey(stint: RacePlanStintInput, index: number) {
  return `${index}:${stint.sourceStintId ?? "manual"}`;
}

function StintsHeader({ canSplit, onAddStop }: { canSplit: boolean; onAddStop(): void }) {
  const { m, Button } = useRaceStrategyHost();
  return <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-medium">{m.race_plan_stints()}</h3><Button variant="app-outline" type="button" disabled={!canSplit} onClick={onAddStop}>{m.race_plan_add_stop()}</Button></div>;
}

type PlanCombo = { gameId: GameId; carId: string; trackId: string };

function PlannerActions({ canSave, saving, existing, savedCombo, onSave, onNotice, onError }: {
  canSave: boolean; saving: boolean; existing: boolean; savedCombo: PlanCombo | null; onSave(): void; onNotice(message: string): void; onError(message: string): void;
}) {
  const { m, Button } = useRaceStrategyHost();
  const activate = useSetActiveRacePlan();
  const unload = (combo: PlanCombo) => activate.mutate({ ...combo, planId: null }, { onSuccess: () => onNotice(m.race_plan_unloaded()), onError: () => onError(m.race_plan_save_error()) });
  return <div className="flex flex-wrap items-center gap-2"><Button variant="app-primary" type="button" disabled={!canSave || saving} onClick={onSave}>{saveLabel(saving, existing, m)}</Button>{savedCombo && <Button variant="app-outline" type="button" className="sm:ml-auto" disabled={saving || activate.isPending} onClick={() => unload(savedCombo)}>{m.race_plan_stop_using()}</Button>}</div>;
}

type RefetchableQuery = { isError: boolean; refetch(): unknown };

function sourceRetry(sessionsQuery: RefetchableQuery, sourceQueries: readonly RefetchableQuery[]) {
  return {
    sourcesFailed: sessionsQuery.isError || sourceQueries.some((query) => query.isError),
    retrySources: () => { void sessionsQuery.refetch(); sourceQueries.forEach((query) => void query.refetch()); },
  };
}

function canSplitStint(saving: boolean, stintCount: number, splitIndex: number) {
  return !saving && stintCount < 100 && splitIndex >= 0;
}

function useApplySaved(state: ReturnType<typeof usePlannerState>, m: RaceStrategyMessages) {
  const { setDraft, setCleanKey, setDraftBaselines, setSavedCombo, setSourceSnapshots, messages } = state;
  return (saved: RacePlan) => {
    const savedDraft = toDraft(saved);
    setDraft(() => savedDraft);
    setCleanKey(() => draftKey(withCarriedCompounds(savedDraft)));
    setDraftBaselines(planBaselines(saved.stints));
    setSavedCombo({ gameId: saved.gameId, carId: saved.carId, trackId: saved.trackId });
    setSourceSnapshots((previous) => new Map([...previous, ...savedSnapshots(saved)]));
    messages.setNotice(m.race_plan_saved_notice());
  };
}

function timedUnresolved(timedLength: TimedLength | null, estimatedLaps: number | null) {
  return timedLength != null && estimatedLaps == null;
}

function savedComboFor(draft: PlannerDraft, savedCombo: PlanCombo | null) {
  return draft.id ? savedCombo : null;
}

/**
 * Counts draft changes so a strategist edit applies only to the draft it was computed from.
 * Starts at mount time so edits replayed from chat history never match a fresh planner.
 */
function useDraftRevision(draft: PlannerDraft) {
  const ref = useRef({ value: Date.now(), key: draftKey(draft), draft });
  const key = draftKey(draft);
  if (key !== ref.current.key) ref.current = { value: ref.current.value + 1, key, draft };
  return ref;
}

function strategistBody(draft: PlannerDraft, draftRevision: number) {
  const { id: _id, ...input } = draft;
  return { draft: input, draftRevision };
}

function useStrategistBridge(state: ReturnType<typeof usePlannerState>) {
  const { draft, setDraft, setDraftBaselines } = state;
  const revision = useDraftRevision(draft);
  const [highlight, setHighlight] = useState<{ revision: number; paths: readonly string[] } | null>(null);
  const write = (changes: readonly DraftChange[], side: "from" | "to") => {
    const next = writeDraftChanges(revision.current.draft, changes, side);
    revision.current = { value: revision.current.value + 1, key: draftKey(next), draft: next };
    setDraft(() => next);
    return revision.current.value;
  };
  const bridge: StrategistBridge = {
    revision: () => revision.current.value,
    holds: (changes, side) => draftHolds(revision.current.draft, changes, side),
    apply: (edit: StrategistEdit) => {
      const applied = write(edit.changes, "to");
      setDraftBaselines((current) => new Map([...current, ...edit.baselines.map((baseline) =>
        [sourceGroupKey(baseline.sources.map(({ sessionId, id }) => ({ sessionId, stintId: id })))!, baseline] as const)]));
      setHighlight({ revision: applied, paths: edit.changes.map((change) => change.path) });
    },
    undo: (edit: StrategistEdit) => {
      write(edit.changes, "from");
      setHighlight(null);
    },
  };
  const highlighted = highlight?.revision === revision.current.value ? highlight.paths : [];
  const changed = (prefix: string) => highlighted.some((path) => path === prefix || path.startsWith(`${prefix}.`));
  return { bridge, body: () => strategistBody(revision.current.draft, revision.current.value), changed, replacedStints: highlighted.includes("stints") };
}

function usePlannerDraftActions({ state, m, sessions, thresholds, livePace, sources, sessionsQuery, sourceQueries, clearMessages, setError }: {
  state: ReturnType<typeof usePlannerState>;
  m: RaceStrategyMessages;
  sessions: SessionMeta[];
  thresholds: ReturnType<typeof usePlanThresholds>;
  livePace: ReturnType<typeof useLivePace>;
  sources: ReturnType<typeof usePlannerSources>["sources"];
  sessionsQuery: ReturnType<typeof useOwnSessions>["sessionsQuery"];
  sourceQueries: ReturnType<typeof usePlannerSources>["sourceQueries"];
  clearMessages(): void;
  setError(error: string | null): void;
}) {
  const { draft, setDraft, draftBaselines, savedCombo, sourceSnapshots, selectedSessionId, setSourceSnapshots, setSelectedSessionId } = state;
  const update = (patch: Partial<PlannerDraft>) => setDraft((current) => ({ ...current, ...patch }));
  const sourceFor: SourceLookup = (stint) => lookupSource(sourceSnapshots, sources, stint);
  const baselineFor: BaselineLookup = (stint) => baselineForStint(draftBaselines, stint);
  const measuredPace = measuredPaceFor(draft, baselineFor, sourceFor, () => livePace(draft));
  const { timedLength, estimatedLaps } = raceLengthEstimate(draft);
  const setRaceLength = (raceLength: RacePlanLength) => setDraft((current) => withRaceLength(current, raceLength));
  const compatibleSources = (targetIndex: number) => compatibleSourcesFor(draft, sources, selectedSessionId, targetIndex, sourceFor);
  const draftSourcesValid = draftSourcesAvailable(draft, sources);
  const draftValid = validDraft(draft) && draftSourcesValid && pitStopLimitsValid(draft) && compoundConditionsValid(draft);
  const issues = draftIssues(draft, (stint) => stintSourceAvailable(draft, stint, sources), m);
  const { chooseSource, selectSession } = useSourceActions({ draft, setDraft, sources, sessions, selectedSessionId, setSelectedSessionId, setSourceSnapshots, sourceFor, compatibleSources, onUnavailable: () => setError(m.race_plan_source_unavailable()), clearMessages });
  const setStint = (index: number, patch: Partial<RacePlanStintInput>) => update({ stints: withStintPatch(draft.stints, index, patch) });
  const forecasts = forecastPlan(draft, baselineFor, sourceFor, thresholds, timedUnresolved(timedLength, estimatedLaps));
  const fuelText = (value: number) => planFuelText(draft.fuelUnit, value, m);
  const overview = derivePlanOverview(forecasts, timedUnresolved(timedLength, estimatedLaps) ? null : draft.totalLaps);
  const splitIndex = splittableIndex(draft.stints);
  const { sourcesFailed, retrySources } = sourceRetry(sessionsQuery, sourceQueries);
  const unloadableCombo = savedComboFor(draft, savedCombo);
  return { draft, update, sourceFor, baselineFor, compatibleSources, chooseSource, setStint, measuredPace, timedLength, estimatedLaps, setRaceLength, draftSourcesValid, draftValid, issues, selectSession, forecasts, fuelText, overview, splitIndex, sourcesFailed, retrySources, unloadableCombo };
}

function useStintEditorContext(editor: ReturnType<typeof usePlannerDraftActions>, labels: ReturnType<typeof useCatalogLabels>, gameId: GameId, savePending: boolean, conditionsSources: readonly ("forecast" | "driver" | "default")[], setConditionsSources: (update: (current: ("forecast" | "driver" | "default")[]) => ("forecast" | "driver" | "default")[]) => void) {
  const planUid = useId();
  const { draft, update, fuelText, timedLength, forecasts, issues, sourceFor, baselineFor, compatibleSources, chooseSource, setStint } = editor;
  const ctx: StintEditorContext = {
    gameId, draft, disabled: savePending, timed: timedLength != null, forecasts, labels, issues, sourceFor, baselineFor, compatibleSources, chooseSource, setStint, fuelText,
    setChangeTires: (index, change) => update({ stints: withChangeTires(draft.stints, index, change) }),
    conditionsSourceAt: (index) => conditionsSources[index],
    setExpectedConditions: (index, conditions) => {
      setStint(index, { expectedConditions: conditions });
      setConditionsSources((current) => current.map((source, slot) => slot === index ? (conditions ? "driver" : "default") : source));
    },
    removeStint: (index) => update({ stints: withoutStint(draft, index) }),
    anchorId: (index) => `${planUid}-stint-${index}`,
  };
  const endLaps = draft.stints.map((stint) => stint.endLap);
  return { ctx, endLaps };
}

export function RaceStrategyPlanner(props: PlannerProps) {
  const { gameId, sessionId, onSavingChange, onDirtyChange } = props;
  const { m, api, Button } = useRaceStrategyHost();
  const pm = plannerMessages(m);
  const labels = useCatalogLabels(gameId);
  const { sessionsQuery, sessions } = useOwnSessions(gameId);
  const save = usePlanMutation(onSavingChange);
  const thresholds = usePlanThresholds(gameId);
  const state = usePlannerState(props, sessions);
  const { draft, cleanKey, selectedSessionId, messages } = state;
  const [options, setOptions] = useState<RankedPlan[]>(() => props.initialOptions ?? []);
  const [optionIndex, setOptionIndex] = useState(() => props.initialOptionIndex ?? 0);
  const [conditionsSources, setConditionsSources] = useState<("forecast" | "driver" | "default")[]>(() => props.initialOptions?.[props.initialOptionIndex ?? 0]?.conditionsSource ?? []);
  const [generating, setGenerating] = useState(false);
  const [generateError, setGenerateError] = useState<string | null>(null);
  useDirtyNotification(cleanKey == null || cleanKey !== draftKey(draft), onDirtyChange);
  const livePace = useLivePace(sessionId);
  const { error, setError, notice, setNotice, retryAction, clearMessages } = messages;
  const { sourceQueries, sources } = usePlannerSources(gameId, sessions, selectedSessionId, draft);
  const actions = usePlannerDraftActions({
    state, m, sessions, thresholds, livePace, sources, sessionsQuery, sourceQueries, clearMessages, setError,
  });
  const applySavedDraft = useApplySaved(state, m);
  const strategist = useStrategistBridge(state);
  const { draftId, chatPlanId, savePlan } = usePlannerSaveActions(props, state, actions.draftValid, actions.draftSourcesValid, save.mutateAsync, applySavedDraft);
  const liveSessionId = useLiveSessionId(sessionId ?? null);
  const paceEvidence = usePaceEvidence(gameId, draft.carId, draft.trackId, draft.pi);
  const pitTimeSource = paceEvidence.data?.pitTime.source ?? "settings";
  const { ctx } = useStintEditorContext(actions, labels, gameId, save.isPending, conditionsSources, setConditionsSources);
  const raceFieldsChanged = hasRaceFieldChanges(strategist.changed);
  function selectOption(index: number) {
    const option = options[index];
    if (!option) return;
    setOptionIndex(index);
    setConditionsSources(option.conditionsSource);
    setGenerateError(null);
    clearMessages();
    actions.update({ stints: option.stints, generation: draft.generation });
  }
  const canGenerate = actions.draftValid && generationValid(draft);
  async function runGenerate() {
    if (generating || !canGenerate) return;
    setGenerateError(null);
    setGenerating(true);
    try {
      const input = { ...draft } as Partial<PlannerDraft>;
      delete input.id;
      const result = await api.optimizeRacePlan(gameId, { input: input as RacePlanInput, sessionId: liveSessionId ?? undefined });
      if (!result.ok) {
        setGenerateError(result.body?.limit === "maxPitStops"
          ? pm.race_plan_error_max_pit_stops()
          : result.body?.field === "minPitStops" && result.body.error?.toLowerCase().includes("minimum")
            ? pm.race_plan_error_min_above_max()
            : result.body?.error ?? pm.race_plan_optimize_failed());
        return;
      }
      const parsed = OptimizeRacePlansResponseSchema.safeParse(result.data);
      if (!parsed.success || parsed.data.plans.length === 0) {
        setGenerateError(pm.race_plan_optimize_failed());
        return;
      }
      const nextOptions = parsed.data.plans;
      const recommended = nextOptions.findIndex((plan) => plan.tags.includes("recommended"));
      const nextIndex = recommended >= 0 ? recommended : 0;
      const selected = nextOptions[nextIndex]!;
      setOptions(nextOptions);
      setOptionIndex(nextIndex);
      setConditionsSources(selected.conditionsSource);
      actions.update({ stints: selected.stints });
    } catch {
      setGenerateError(pm.race_plan_optimize_failed());
    } finally {
      setGenerating(false);
    }
  }
  return <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1fr)_24rem]">
  <section data-testid="race-strategy-planner" className="min-w-0 space-y-4 rounded-2xl border border-app-border bg-app-bg p-4 sm:p-5" aria-labelledby="race-plan-title">
    <div><h2 id="race-plan-title" className="text-app-heading font-semibold">{m.race_plan_title()}</h2><p className="mt-1 text-app-subtext text-app-text-muted">{m.race_plan_generate_help()}</p></div>
    <SourcesAlert failed={actions.sourcesFailed} onRetry={actions.retrySources} />
    {generateError && <p role="alert" data-testid="planner-generate-error" className="text-app-detail text-status-danger">{generateError}</p>}
    <PaceEvidencePanel gameId={gameId} carId={draft.carId} trackId={draft.trackId} pi={draft.pi} />
    {options.length > 0 && <RacePlanOptions options={options} selectedIndex={optionIndex} onSelect={selectOption} gameId={gameId} timed={actions.timedLength != null} pitTimeSource={pitTimeSource} backfillPending={paceEvidence.data?.backfill.pending} />}
    <div className="flex flex-wrap gap-2">
      <Button variant="app-outline" type="button" disabled={save.isPending || generating || !canGenerate} onClick={() => void runGenerate()}>{generating ? m.common_loading() : m.race_plan_generate()}</Button>
    </div>
    <PlanPreview plan={draft} evidenceFor={(stint) => actions.baselineFor(stint) ?? actions.sourceFor(stint) ?? null} anchorId={ctx.anchorId} />
      <BaselineSources draft={draft} baselineFor={actions.baselineFor} labels={labels} />
      <div className="min-w-0 space-y-3">
        <StrategistChangedGroup changed={raceFieldsChanged}>
        <PlanFields gameId={gameId} draft={draft} sessions={sessions} labels={labels} issues={actions.issues} selectedSessionId={selectedSessionId} timedLength={actions.timedLength} estimatedLaps={actions.estimatedLaps} measuredPace={actions.measuredPace} disabled={save.isPending} update={actions.update} setRaceLength={actions.setRaceLength} selectSession={actions.selectSession} />
        </StrategistChangedGroup>
        <PlannerStintsHeader saving={save.isPending} draft={draft} splitIndex={actions.splitIndex} update={actions.update} />
        <PlannerStints draft={draft} replacedStints={strategist.replacedStints} changed={strategist.changed} ctx={ctx} />
        <PlannerFooter canSave={actions.draftValid} saving={save.isPending} existing={!!draft.id} savedCombo={actions.unloadableCombo} savePlan={savePlan} notice={notice} error={error} retryAction={retryAction} setNotice={setNotice} setError={setError} />
      </div>
  </section>
    <StrategistSidebar draft={draft} labels={labels} planId={chatPlanId} draftId={draftId} bridge={strategist.bridge} body={strategist.body} />
  </div>;
}
