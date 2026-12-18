import type { FourWheels, LiveStrategy, MetricRate, PitEstimateRecord, StintSummary } from "@raceiq/shared/racing/live/strategy";
import type { RacePlan } from "@raceiq/race-strategy-core/contracts/race-plan";
import type { AdherenceCheckpoint, AdherencePoint, AdherenceResource, AdaptivePitWindow, BuildStrategyAdherence, BuildStrategyAdherenceInput, ResolveAdherenceCheckpoints, ResolveAdherenceCheckpointsInput, ResolveSessionAdherenceCheckpointsInput, StrategyAdherenceModel } from "@raceiq/race-strategy-core/contracts/strategy-adherence";
import { supportsRaceRefueling } from "@raceiq/race-strategy-core/contracts/race-rules";
import { ADHERENCE_MIN_BAND_FRACTION, overPlanThreshold, type PlanningMetric } from "@raceiq/race-strategy-core/contracts/planning-rate";

type Metric = "fuel" | number;
type Limiter = NonNullable<AdaptivePitWindow["limitedBy"]>;
type Range = { laps: number; limiter: Limiter };
type PlanBaseline = RacePlan["stints"][number]["baseline"];
type Series = { actual: AdherencePoint[]; reference: AdherencePoint[] };
type PlanSource = StintSummary | NonNullable<PlanBaseline>;

const nonnegative = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
const wearValue = (value: unknown): value is number => nonnegative(value) && value <= 1;
function rateValue(rate: MetricRate | undefined, unit: MetricRate["unit"]): number | null {
  return rate && rate.value !== null && nonnegative(rate.value) && rate.unit === unit ? rate.value : null;
}
function presentValues(values: readonly (number | null)[]): number[] {
  return values.filter((value): value is number => value !== null);
}
/** The shared value when every candidate agrees; disagreement means no single planning rate. */
function uniformValue(values: readonly number[]): number | null {
  return values.length > 0 && values.every((value) => value === values[0]) ? values[0]! : null;
}
function emptyResource(): AdherenceResource {
  return { state: "unknown", basis: "unknown", plannedRate: null, thresholdRate: null, observedRate: null, eligibleLaps: 0, actual: [], reference: [] };
}
function makeWindow(reason: AdaptivePitWindow["reason"] = "evidence"): AdaptivePitWindow {
  return { state: "unknown", earliestLap: null, latestLap: null, stopsRemaining: null, limitedBy: null, basis: "unknown", reason };
}

function validLapNumbers(input: ResolveAdherenceCheckpointsInput, sessionId: number): Map<number, number> {
  const lapNumbers = new Map<number, number>();
  for (const lap of input.laps) {
    if (lap.sessionId === sessionId && Number.isSafeInteger(lap.id) && Number.isInteger(lap.lapNumber) && lap.lapNumber > 0) lapNumbers.set(lap.id, lap.lapNumber);
  }
  return lapNumbers;
}
function estimateMatchesPlan(record: PitEstimateRecord, plan: RacePlan): boolean {
  if (plan.gameId === "fm-2023" && (plan.pi === null || record.pi !== plan.pi)) return false;
  return record.gameId === plan.gameId && record.carId === plan.carId && record.trackId === plan.trackId;
}
function estimateBelongsToScope(record: PitEstimateRecord, sessionId: number | null, driverKey: string | null, stintId: string | null): boolean {
  return record.trigger === "lap-completed" && record.sessionId === sessionId && record.driverKey === driverKey
    && (stintId === null || record.stintId === stintId)
    && Number.isSafeInteger(record.sourceOrder.epochOrdinal) && Number.isSafeInteger(record.sourceOrder.sequence);
}
function isLatestEstimate(record: PitEstimateRecord, previous: PitEstimateRecord | undefined): boolean {
  if (!previous || record.sourceOrder.epochOrdinal > previous.sourceOrder.epochOrdinal) return true;
  return record.sourceOrder.epochOrdinal === previous.sourceOrder.epochOrdinal && record.sourceOrder.sequence >= previous.sourceOrder.sequence;
}
function toCheckpoint(lap: number, record: PitEstimateRecord, plan: RacePlan): AdherenceCheckpoint {
  const snapshot = record.sourceSnapshot;
  const fuelRemaining = snapshot.fuelUnit === plan.fuelUnit && nonnegative(snapshot.fuelRemaining) ? snapshot.fuelRemaining : null;
  const tireWear = snapshot.wear.map((value) => wearValue(value) ? value : null) as FourWheels<number | null>;
  const compounds = record.compounds.map((value) => typeof value === "string" && value.length > 0 ? value : null) as FourWheels<string | null>;
  return { lap, fuelRemaining, tireWear, compounds };
}

function resolveCheckpoints(input: ResolveAdherenceCheckpointsInput): AdherenceCheckpoint[] {
  const { plan, sessionId } = input;
  if (sessionId === null || !input.driverKey) return [];
  const lapNumbers = validLapNumbers(input, sessionId);
  const latest = new Map<number, PitEstimateRecord>();
  for (const record of input.estimates) {
    const lap = record.sourceSnapshot.lapId === null ? undefined : lapNumbers.get(record.sourceSnapshot.lapId);
    if (lap === undefined || !estimateBelongsToScope(record, sessionId, input.driverKey, input.stintId) || !estimateMatchesPlan(record, plan)) continue;
    if (isLatestEstimate(record, latest.get(lap))) latest.set(lap, record);
  }
  return [...latest.entries()].sort((a, b) => a[0] - b[0]).map(([lap, record]) => toCheckpoint(lap, record, plan));
}

export const resolveAdherenceCheckpoints: ResolveAdherenceCheckpoints = (input: ResolveAdherenceCheckpointsInput) => {
  if (!input.stintId) return [];
  return resolveCheckpoints(input);
};

export function resolveSessionAdherenceCheckpoints(input: ResolveSessionAdherenceCheckpointsInput): AdherenceCheckpoint[] {
  return resolveCheckpoints({ ...input, stintId: null });
}

function metricValue(checkpoint: AdherenceCheckpoint, metric: Metric): number | null {
  return metric === "fuel" ? checkpoint.fuelRemaining : checkpoint.tireWear[metric];
}
/** Fuel only rises at a refill and wear only falls at a tire change. */
function isReset(metric: Metric, value: number, prior: number): boolean {
  return metric === "fuel" ? value > prior + 1e-9 : value < prior - 1e-9;
}
function syntheticAnchor(metric: Metric, lap: number, current: number, compounds: FourWheels<string | null> | undefined): AdherenceCheckpoint {
  return { lap, fuelRemaining: metric === "fuel" ? current : null,
    tireWear: [0, 1, 2, 3].map((wheel) => wheel === metric ? current : null) as FourWheels<number | null>,
    compounds: compounds ?? [null, null, null, null] };
}

interface ActualTrace { actual: AdherencePoint[]; anchor: AdherenceCheckpoint | null; breakPending: boolean }

function traceCheckpoints(checkpoints: readonly AdherenceCheckpoint[], metric: Metric): ActualTrace {
  const trace: ActualTrace = { actual: [], anchor: null, breakPending: false };
  let prior: AdherencePoint | undefined;
  for (const checkpoint of checkpoints) {
    const value = metricValue(checkpoint, metric);
    if (!nonnegative(value) || (metric !== "fuel" && value > 1)) {
      trace.breakPending = true;
      continue;
    }
    const reset = prior !== undefined && isReset(metric, value, prior.value);
    const gap = prior !== undefined && checkpoint.lap !== prior.lap + 1;
    trace.actual.push({ lap: checkpoint.lap, value, breakBefore: trace.actual.length > 0 && (trace.breakPending || reset || gap) });
    if (!trace.anchor || reset) trace.anchor = checkpoint;
    prior = { lap: checkpoint.lap, value, breakBefore: false };
    trace.breakPending = false;
  }
  return trace;
}

function appendCurrent(trace: ActualTrace, checkpoints: readonly AdherenceCheckpoint[], metric: Metric, current: number, position: number): void {
  const last = trace.actual.at(-1);
  const reset = last !== undefined && isReset(metric, current, last.value);
  const sameLap = last?.lap === position;
  if (sameLap) trace.actual[trace.actual.length - 1] = { lap: position, value: current, breakBefore: last.breakBefore || reset };
  else trace.actual.push({ lap: position, value: current, breakBefore: trace.actual.length > 0 && (trace.breakPending || reset || Math.floor(position) !== last?.lap) });
  if (reset || (!sameLap && !trace.anchor)) trace.anchor = syntheticAnchor(metric, position, current, checkpoints.at(-1)?.compounds);
}

function lapsToLimit(metric: Metric, value: number, planned: number): number {
  if (planned === 0) return Infinity;
  return metric === "fuel" ? value / planned : (1 - value) / planned;
}

function projectedEnd(metric: Metric, start: AdherencePoint, planned: number, end: number, horizon: number): AdherencePoint | null {
  if (end === Infinity) return { lap: horizon, value: start.value, breakBefore: false };
  if (!Number.isFinite(end) || end <= start.lap) return null;
  const elapsed = end - start.lap;
  const projected = metric === "fuel" ? Math.max(0, start.value - planned * elapsed) : Math.min(1, start.value + planned * elapsed);
  return Number.isFinite(projected) ? { lap: end, value: projected, breakBefore: false } : null;
}

function referenceLine(anchor: AdherenceCheckpoint | null, metric: Metric, planned: number | null, horizon: number | null): AdherencePoint[] {
  if (planned === null || !anchor) return [];
  const anchorValue = metricValue(anchor, metric);
  if (!nonnegative(anchorValue)) return [];
  const start: AdherencePoint = { lap: anchor.lap, value: anchorValue, breakBefore: false };
  if (horizon === null || horizon <= anchor.lap) return [start];
  const end = projectedEnd(metric, start, planned, Math.min(horizon, anchor.lap + lapsToLimit(metric, anchorValue, planned)), horizon);
  return end ? [start, end] : [start];
}

function buildSeries(checkpoints: readonly AdherenceCheckpoint[], metric: Metric, current: number | null,
  planned: number | null, currentPosition: number | null, horizon: number | null): Series {
  const trace = traceCheckpoints(checkpoints, metric);
  if (current !== null && currentPosition !== null) appendCurrent(trace, checkpoints, metric, current, currentPosition);
  return { actual: trace.actual, reference: referenceLine(trace.anchor, metric, planned, horizon) };
}

function resourceState(current: number | null, position: number | null, limitReached: boolean, observed: number | null, threshold: number | null): AdherenceResource["state"] {
  if (current === null || position === null) return "unknown";
  if (limitReached) return "over";
  if (observed === null || threshold === null) return "unknown";
  return observed > threshold ? "over" : "within";
}

interface PlannedRate { rate: number | null; threshold: number | null }
const NO_PLANNED_RATE: PlannedRate = { rate: null, threshold: null };

/** Without a single source stint there is no p95 to size on, so the threshold is the mean plus the minimum band. */
function plannedRate(ctx: AdherenceContext, rate: number | null, source: PlanSource | null, metric: PlanningMetric): PlannedRate {
  if (rate === null) return NO_PLANNED_RATE;
  const margin = ctx.plan.generation?.safetyMarginFraction ?? 0;
  const threshold = source ? overPlanThreshold(source, metric, margin) : null;
  return { rate, threshold: threshold ?? rate * (1 + Math.max(margin, ADHERENCE_MIN_BAND_FRACTION)) };
}

interface MetricInputs {
  current: number | null; planned: PlannedRate; observed: number | null; eligible: number;
  position: number | null; horizon: number | null; actualLimit: number | null; overAtOrBeyondLimit: boolean;
}

function makeMetricResource(checkpoints: readonly AdherenceCheckpoint[], metric: Metric, inputs: MetricInputs): AdherenceResource {
  const { current, planned, position, actualLimit } = inputs;
  const series = buildSeries(checkpoints, metric, current, planned.rate, position, inputs.horizon);
  const measured = inputs.observed !== null && inputs.eligible >= 2;
  const observed = measured ? inputs.observed : null;
  const limitReached = current !== null && actualLimit !== null && (inputs.overAtOrBeyondLimit ? current >= actualLimit : current <= actualLimit);
  const state = resourceState(current, position, limitReached, observed, planned.threshold);
  return { state, basis: measured ? "measured" : planned.rate !== null ? "plan" : "unknown", plannedRate: planned.rate, thresholdRate: planned.threshold,
    observedRate: observed, eligibleLaps: measured ? inputs.eligible : 0, actual: series.actual, reference: series.reference };
}

interface AdherenceContext {
  input: BuildStrategyAdherenceInput;
  plan: RacePlan;
  currentStint: StintSummary | null;
  strategy: LiveStrategy | null;
  matches: boolean;
  evidence: StintSummary[];
  baseline: PlanBaseline;
  reference: StintSummary | null;
  usesFuel: boolean;
  fuelUnit: MetricRate["unit"];
}

function sameCarAndTrack(stint: StintSummary, plan: RacePlan): boolean {
  return stint.gameId === plan.gameId && stint.carId === plan.carId && stint.trackId === plan.trackId;
}
function evidenceCompatible(evidence: StintSummary, plan: RacePlan): boolean {
  return sameCarAndTrack(evidence, plan) && (plan.gameId !== "fm-2023" || evidence.pi === plan.pi);
}
function liveStintMatches(currentStint: StintSummary | null, strategy: LiveStrategy | null, plan: RacePlan): boolean {
  if (!currentStint || !strategy) return false;
  if (currentStint.sessionId !== strategy.sessionId || currentStint.driverKey !== strategy.driverKey || currentStint.id !== strategy.stintId) return false;
  return sameCarAndTrack(currentStint, plan) && (plan.gameId !== "fm-2023" || (plan.pi !== null && currentStint.pi === plan.pi));
}

function adherenceContext(input: BuildStrategyAdherenceInput): AdherenceContext {
  const { plan, currentStint, strategy } = input;
  const matches = liveStintMatches(currentStint, strategy, plan);
  const plannedStint = plan.stints.find((stint) => input.currentLap !== null && input.currentLap <= stint.endLap);
  const reference = plannedStint?.evidence;
  return {
    input, plan, currentStint, strategy, matches,
    evidence: matches ? plan.stints.map((stint) => stint.evidence).filter((item): item is StintSummary => !!item && evidenceCompatible(item, plan)) : [],
    baseline: plannedStint?.baseline ?? null,
    reference: reference && evidenceCompatible(reference, plan) ? reference : null,
    usesFuel: supportsRaceRefueling(plan.gameId),
    fuelUnit: plan.fuelUnit === "L" ? "L/lap" : "tankFraction/lap",
  };
}

function sameFuelSemantics(ctx: AdherenceContext, source: { fuelUnit: StintSummary["fuelUnit"]; compatibility: StintSummary["compatibility"] } | null): boolean {
  const version = source?.compatibility.fuelSemanticVersion;
  return source?.fuelUnit === ctx.plan.fuelUnit && version != null && version === ctx.currentStint?.compatibility.fuelSemanticVersion;
}

function plannedFuel(ctx: AdherenceContext): PlannedRate {
  const { baseline, reference } = ctx;
  if (baseline && sameFuelSemantics(ctx, baseline)) return plannedRate(ctx, rateValue(baseline.fuel, ctx.fuelUnit), baseline, "fuel");
  const referenceRate = reference && sameFuelSemantics(ctx, reference) ? rateValue(reference.fuel, ctx.fuelUnit) : null;
  if (reference && referenceRate !== null) return plannedRate(ctx, referenceRate, reference, "fuel");
  return plannedRate(ctx, uniformValue(presentValues(ctx.evidence.filter((item) => sameFuelSemantics(ctx, item)).map((item) => rateValue(item.fuel, ctx.fuelUnit)))), null, "fuel");
}

function liveFuelValid(ctx: AdherenceContext, physicalCapacity: number | null): boolean {
  const { input, plan } = ctx;
  if (input.fuelUnit !== plan.fuelUnit || ctx.currentStint?.fuelUnit !== plan.fuelUnit || !nonnegative(input.fuelRemaining)) return false;
  return physicalCapacity === null || input.fuelRemaining <= physicalCapacity;
}

function lapPosition(input: BuildStrategyAdherenceInput): number | null {
  const { currentLap, lapFraction } = input;
  if (currentLap === null || !Number.isInteger(currentLap) || currentLap <= 0) return null;
  return nonnegative(lapFraction) && lapFraction < 1 ? currentLap - 1 + lapFraction : null;
}

function observedFuelRate(ctx: AdherenceContext): number | null {
  const fuel = ctx.strategy?.fuel;
  if (fuel?.source !== "current-stint" || fuel.eligibleLaps < 2 || fuel.unit !== ctx.fuelUnit || ctx.currentStint?.fuelUnit !== ctx.plan.fuelUnit) return null;
  return rateValue(fuel, ctx.fuelUnit);
}

function sameTireSemantics(source: { compounds: FourWheels<string | null>; compatibility: StintSummary["compatibility"] }, wheel: number, compound: string | null | undefined, semantic: string | null | undefined): boolean {
  const version = source.compatibility.tireSemanticVersions[wheel];
  return source.compounds[wheel] === compound && version != null && version === semantic;
}

function plannedTire(ctx: AdherenceContext, wheel: number): PlannedRate {
  const metric = wheel as PlanningMetric;
  const compound = ctx.currentStint?.compounds[wheel];
  const semantic = ctx.currentStint?.compatibility.tireSemanticVersions[wheel];
  const { baseline, reference } = ctx;
  if (baseline && sameTireSemantics(baseline, wheel, compound, semantic)) return plannedRate(ctx, rateValue(baseline.tires[wheel], "wearFraction/lap"), baseline, metric);
  if (reference && sameTireSemantics(reference, wheel, compound, semantic)) {
    const preferred = rateValue(reference.tires[wheel], "wearFraction/lap");
    if (preferred !== null) return plannedRate(ctx, preferred, reference, metric);
  }
  if (compound == null) return NO_PLANNED_RATE;
  const candidates = ctx.evidence.filter((item) => sameTireSemantics(item, wheel, compound, semantic));
  return plannedRate(ctx, uniformValue(presentValues(candidates.map((item) => rateValue(item.tires[wheel], "wearFraction/lap")))), null, metric);
}

function observedTireRate(strategy: LiveStrategy | null, wheel: number): number | null {
  const rate = strategy?.tires[wheel];
  if (rate?.source !== "current-stint" || rate.eligibleLaps < 2 || rate.unit !== "wearFraction/lap") return null;
  return rateValue(rate, "wearFraction/lap");
}

function cliffWearLimit(input: BuildStrategyAdherenceInput, wheel: number): number | null {
  const cliff = input.thresholds[wheel]?.cliffPct;
  return cliff !== undefined && Number.isFinite(cliff) && cliff >= 0 && cliff < 100 ? 1 - cliff / 100 : null;
}

function tireResource(ctx: AdherenceContext, wheel: number, checkpoints: readonly AdherenceCheckpoint[], position: number | null, horizon: number | null): AdherenceResource {
  const compound = ctx.currentStint?.compounds[wheel];
  const wear = ctx.input.tireWear[wheel];
  return makeMetricResource(checkpoints.filter((checkpoint) => checkpoint.compounds[wheel] === compound), wheel, {
    current: ctx.matches && wearValue(wear) ? wear : null, planned: plannedTire(ctx, wheel), observed: observedTireRate(ctx.strategy, wheel),
    eligible: ctx.strategy?.tires[wheel].eligibleLaps ?? 0, position, horizon, actualLimit: cliffWearLimit(ctx.input, wheel), overAtOrBeyondLimit: true,
  });
}

function sameEnergySemantics(ctx: AdherenceContext, source: { compatibility: StintSummary["compatibility"] } | null): boolean {
  const version = source?.compatibility.virtualEnergySemanticVersion;
  return version != null && version === ctx.currentStint?.compatibility.virtualEnergySemanticVersion;
}

function plannedEnergyRate(ctx: AdherenceContext): number | null {
  if (ctx.baseline && sameEnergySemantics(ctx, ctx.baseline)) return rateValue(ctx.baseline.virtualEnergy, "energyFraction/lap");
  const reference = ctx.reference && sameEnergySemantics(ctx, ctx.reference) ? rateValue(ctx.reference.virtualEnergy, "energyFraction/lap") : null;
  if (reference !== null) return reference;
  const matching = ctx.evidence.filter((item) => sameEnergySemantics(ctx, item));
  const compatible = matching.some((item) => item.virtualEnergy?.unit === "energyFraction/lap" && nonnegative(item.virtualEnergy.value));
  return compatible ? uniformValue(presentValues(matching.map((item) => rateValue(item.virtualEnergy, "energyFraction/lap")))) : null;
}

function observedEnergyRate(currentStint: StintSummary | null): number | null {
  const energy = currentStint?.virtualEnergy;
  return energy?.source === "current-stint" && energy.eligibleLaps >= 2 ? rateValue(energy, "energyFraction/lap") : null;
}

interface WindowInputs {
  ctx: AdherenceContext;
  position: number;
  energyGame: boolean;
  liveFuel: number | null;
  liveFuelValid: boolean;
  physicalCapacity: number | null;
  futureFuelRate: number | null;
  futureTireRates: (number | null)[];
  energyRate: number | null;
  measured: boolean;
  settings: { fuelCapacity: number; fuelReserve: number; energyReserveFraction: number };
}

/** Laps until `value` crosses `limit` at `rate`; tires rise toward their limit, fuel and energy fall. */
function rangeLaps(value: number, limit: number, rate: number, limiter: Limiter): number {
  const rising = limiter === "tires";
  if (rate === 0) return (rising ? value >= limit : value <= limit) ? 0 : Infinity;
  return rising ? (limit - value) / rate : (value - limit) / rate;
}

function currentRanges(w: WindowInputs): Range[] {
  const { input } = w.ctx;
  const ranges: Range[] = [];
  const add = (value: number | null, limit: number, rate: number | null, limiter: Limiter) => {
    if (value !== null && rate !== null) ranges.push({ laps: rangeLaps(value, limit, rate, limiter), limiter });
  };
  if (w.ctx.usesFuel) add(w.liveFuel, w.settings.fuelReserve, w.futureFuelRate, "fuel");
  for (let wheel = 0; wheel < 4; wheel++) {
    const limit = cliffWearLimit(input, wheel);
    const wear = input.tireWear[wheel];
    if (limit !== null) add(wearValue(wear) ? wear : null, limit, w.futureTireRates[wheel] ?? null, "tires");
  }
  if (w.energyGame) add(wearValue(input.virtualEnergy) ? input.virtualEnergy : null, w.settings.energyReserveFraction, w.energyRate, "energy");
  return ranges;
}

function missingWindowEvidence(w: WindowInputs): AdaptivePitWindow["reason"] {
  const { input, usesFuel } = w.ctx;
  if ((usesFuel && !w.liveFuelValid) || input.tireWear.some((value) => !wearValue(value))) return "evidence";
  if (usesFuel && w.futureFuelRate === null) return "evidence";
  if (w.futureTireRates.some((rate) => rate === null)) return "compound";
  if (w.energyGame && (!wearValue(input.virtualEnergy) || w.energyRate === null)) return "energy";
  return usesFuel && w.physicalCapacity !== null && w.settings.fuelCapacity > w.physicalCapacity ? "capacity" : null;
}

/** Laps one full allocation lasts; NaN when the rate is unknown. */
function lapsPerFill(amount: number, rate: number | null): number {
  if (rate === 0) return Infinity;
  return rate === null ? NaN : amount / rate;
}

function fullStintRange(w: WindowInputs): number {
  const { input, usesFuel } = w.ctx;
  const future: number[] = [];
  if (usesFuel) future.push(lapsPerFill(w.settings.fuelCapacity - w.settings.fuelReserve, w.futureFuelRate));
  for (let wheel = 0; wheel < 4; wheel++) {
    const cliff = input.thresholds[wheel]?.cliffPct;
    future.push(lapsPerFill(cliff !== undefined && Number.isFinite(cliff) ? 1 - cliff / 100 : NaN, w.futureTireRates[wheel] ?? null));
  }
  if (w.energyGame) future.push(lapsPerFill(1 - w.settings.energyReserveFraction, w.energyRate));
  return Math.min(...future);
}

function finishWindow(limitedBy: AdaptivePitWindow["limitedBy"], measured: boolean): AdaptivePitWindow {
  return { state: "finish", earliestLap: null, latestLap: null, stopsRemaining: 0, limitedBy, basis: measured ? "measured" : "plan", reason: null };
}

function scheduledWindow(w: WindowInputs, limiting: Range, fullRange: number, distance: number): AdaptivePitWindow {
  const currentLap = w.ctx.input.currentLap!;
  const totalLaps = w.ctx.plan.totalLaps;
  const stops = fullRange === Infinity ? 1 : Math.ceil((distance - limiting.laps) / fullRange);
  const earliest = fullRange === Infinity ? currentLap : Math.max(currentLap, Math.ceil(totalLaps - stops * fullRange - 1e-9));
  const latest = Math.min(totalLaps - 1, Math.floor(w.position + limiting.laps + 1e-9));
  if (stops > 100 || latest < currentLap || earliest > latest) {
    return { ...makeWindow("infeasible"), state: latest < currentLap ? "overdue" : "unknown", limitedBy: limiting.limiter };
  }
  return { state: currentLap < earliest ? "upcoming" : "open", earliestLap: earliest, latestLap: latest, stopsRemaining: stops,
    limitedBy: limiting.limiter, basis: w.measured ? "measured" : "plan", reason: null };
}

function rangedWindow(w: WindowInputs, ranges: readonly Range[]): AdaptivePitWindow {
  const limiting = ranges.reduce((a, b) => a.laps <= b.laps ? a : b);
  const distance = Math.max(0, w.ctx.plan.totalLaps - w.position);
  if (limiting.laps >= distance) return finishWindow(limiting.limiter, w.measured);
  if (limiting.laps <= 0) {
    const currentLap = w.ctx.input.currentLap;
    return { ...makeWindow("infeasible"), state: "overdue", earliestLap: currentLap, latestLap: currentLap, limitedBy: limiting.limiter };
  }
  const fullRange = fullStintRange(w);
  if (Number.isNaN(fullRange) || fullRange <= 0) return makeWindow("infeasible");
  return scheduledWindow(w, limiting, fullRange, distance);
}

function adaptiveWindow(w: WindowInputs, fallback: AdaptivePitWindow): AdaptivePitWindow {
  if (w.position >= w.ctx.plan.totalLaps) return finishWindow(null, w.measured);
  const missing = missingWindowEvidence(w);
  if (missing) return makeWindow(missing);
  const ranges = currentRanges(w);
  const expected = (w.ctx.usesFuel ? 5 : 4) + (w.energyGame ? 1 : 0);
  return ranges.length === expected ? rangedWindow(w, ranges) : fallback;
}

function adherenceState(ctx: AdherenceContext, resources: readonly AdherenceResource[], liveFuelOk: boolean, position: number | null, window: AdaptivePitWindow): StrategyAdherenceModel["state"] {
  const { input } = ctx;
  if (ctx.matches && resources.some((item) => item.state === "over")) return "over";
  if (!resources.every((item) => item.state === "within")) return "unknown";
  const liveInputsUsable = ctx.matches && (!ctx.usesFuel || liveFuelOk) && input.tireWear.every(wearValue) && position !== null;
  const evidenceReady = ctx.strategy?.persistence === "ok" && !input.evidenceLoading && !input.evidenceError;
  return liveInputsUsable && evidenceReady && window.state !== "unknown" && window.basis === "measured" ? "within" : "unknown";
}

interface LiveInputs {
  position: number | null;
  physicalCapacity: number | null;
  fuelValid: boolean;
  liveFuel: number | null;
  historyObserved: number | null;
  plannedFuel: PlannedRate;
}

function liveInputs(ctx: AdherenceContext): LiveInputs {
  const { input } = ctx;
  const physicalCapacity = nonnegative(input.fuelCapacity) && input.fuelCapacity > 0 ? input.fuelCapacity : null;
  const fuelValid = liveFuelValid(ctx, physicalCapacity);
  return { position: lapPosition(input), physicalCapacity, fuelValid, liveFuel: fuelValid ? input.fuelRemaining : null,
    historyObserved: observedFuelRate(ctx), plannedFuel: plannedFuel(ctx) };
}

function pitWindow(ctx: AdherenceContext, live: LiveInputs, tires: readonly AdherenceResource[]): AdaptivePitWindow {
  const { input, plan, usesFuel } = ctx;
  const fallback = makeWindow(input.evidenceError ? "history" : live.position === null ? "position" : "settings");
  if (!ctx.matches || live.position === null || (plan.generation == null && usesFuel)) return fallback;
  const energyGame = plan.gameId === "lmu";
  const energyLive = observedEnergyRate(ctx.currentStint);
  return adaptiveWindow({
    ctx, position: live.position, energyGame, liveFuel: live.liveFuel, liveFuelValid: live.fuelValid, physicalCapacity: live.physicalCapacity,
    futureFuelRate: live.historyObserved ?? live.plannedFuel.rate,
    futureTireRates: tires.map((item) => item.observedRate ?? item.plannedRate),
    energyRate: energyLive ?? plannedEnergyRate(ctx),
    measured: (!usesFuel || live.historyObserved !== null) && tires.every((item) => item.observedRate !== null) && (!energyGame || energyLive !== null),
    settings: plan.generation ?? { fuelCapacity: 0, fuelReserve: 0, energyReserveFraction: 0 },
  }, fallback);
}

function cannotFinishWithoutRefuel(ctx: AdherenceContext, live: LiveInputs, resource: AdherenceResource): boolean {
  if (!ctx.matches || live.liveFuel === null || live.position === null) return false;
  const rate = resource.observedRate ?? resource.plannedRate;
  return rate !== null && rate > 0 && live.liveFuel / rate < ctx.plan.totalLaps - live.position;
}

function fuelResource(ctx: AdherenceContext, live: LiveInputs, checkpoints: readonly AdherenceCheckpoint[], horizon: number | null): AdherenceResource {
  const { plan, usesFuel } = ctx;
  const resource = makeMetricResource(checkpoints, "fuel", { current: ctx.matches ? live.liveFuel : null, planned: live.plannedFuel, observed: live.historyObserved,
    eligible: ctx.strategy?.fuel.eligibleLaps ?? 0, position: live.position, horizon, actualLimit: usesFuel ? plan.generation?.fuelReserve ?? null : null, overAtOrBeyondLimit: false });
  if (usesFuel) return resource;
  return cannotFinishWithoutRefuel(ctx, live, resource) ? { ...resource, state: "over" } : resource;
}

export const buildStrategyAdherence: BuildStrategyAdherence = (input: BuildStrategyAdherenceInput): StrategyAdherenceModel => {
  const ctx = adherenceContext(input);
  const { plan, matches } = ctx;
  const live = liveInputs(ctx);
  const { position } = live;
  const checkpoints = input.checkpoints.filter((checkpoint) => input.currentLap === null || checkpoint.lap < input.currentLap);
  const horizon = position === null ? null : plan.totalLaps;
  const fuel = fuelResource(ctx, live, checkpoints, horizon);
  const tires = [0, 1, 2, 3].map((wheel) => tireResource(ctx, wheel, checkpoints, position, horizon)) as FourWheels<AdherenceResource>;
  const window = pitWindow(ctx, live, tires);
  const windowResources = ctx.usesFuel ? [fuel, ...tires] : [...tires];
  return { state: adherenceState(ctx, windowResources, live.fuelValid, position, window), currentPosition: position,
    plannedStopLaps: plan.stints.slice(0, -1).map((stint) => stint.endLap), fuel: matches ? fuel : emptyResource(),
    tires: matches ? tires : [emptyResource(), emptyResource(), emptyResource(), emptyResource()], window };
};
