import type { GameId } from "@raceiq/shared/games/ids";
import { GameIdSchema } from "@raceiq/shared/games/ids";
import { getGame } from "@raceiq/shared/games/registry";
import { getFuelDisplay, type FuelDisplay } from "@raceiq/shared/games/telemetry";
import type { AnalysisTelemetryModel as AnalysisTelemetry, GameAdapter } from "@raceiq/shared/games/types";
import { hasTireHealthData, hasTireHealthDataSemantic, resolveAnalysisTelemetry } from "@raceiq/shared/racing/analysis/telemetry-capabilities";
import type { HistoricalBaseline, LiveStrategy, MetricRate, StrategyFuelUnit } from "@raceiq/shared/racing/live/strategy";
import type { LivePitData } from "@raceiq/shared/racing/live/types";
import type { RacePlan } from "@raceiq/shared/racing/strategy/race-plan";
import type { PitStopRecord, RaceStrategySnapshot } from "@raceiq/shared/racing/strategy/race-time-strategy";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { tireHealthPctColor } from "@raceiq/scene-3d/vehicle-dynamics";
import { m } from "@raceiq/client-platform/messages";
import { type ServerStatus, useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";
import type { RaceStrategyMessages } from "@raceiq/race-strategy-core/contracts";
import { supportsRaceRefueling } from "@raceiq/race-strategy-core/contracts/race-rules";
import type { RacePlannerFuelInput, RacePlannerState } from "@raceiq/race-strategy-core/contracts/race-planner-state";
import type { StrategyAdherenceModel } from "@raceiq/race-strategy-core/contracts/strategy-adherence";
import { keepLatest } from "./keep-latest";
import { isRacePlanApplicable } from "./race-plan-projection";
import { deriveRacePlannerState, planFuelRemaining } from "./race-planner-state";
import { isStrategyHistoryCurrent, useStrategyBaseline, useStrategyHistoryRevision } from "./stint-strategy";
import { liveLapFraction, useStrategyAdherenceModel } from "./StrategyAdherence";
import { useStrategyFormat } from "./strategy-format";
import { useSupportsStrategy } from "./strategy-support";
import { buildRaceLine, isRaceSession, type RaceLine } from "./live-race-line";
import type { TireReading } from "./StrategyTimelineVisuals";

interface LiveStrategySource {
  packet?: TelemetryPacket;
  view?: LiveTelemetryView;
  pit: LivePitData | null;
}

export interface LiveStrategyState {
  gameId: GameId;
  sessionId: number | null;
  historyDriverKey: string | null;
  identity: LiveIdentity;
  /** Projections with rates the client can no longer trust removed. */
  pit: LivePitData | null;
  inPit: boolean;
  pitBadge: { label: string; color: string } | null;
  fuel: LiveFuel;
  fuelRate: string;
  tires: TireReading[];
  strategy: LiveStrategy | null;
  activePlan: RacePlan | null;
  planMismatch: boolean;
  model: StrategyAdherenceModel | null;
  planner: RacePlannerState;
  line: RaceLine;
  snapshot: RaceStrategySnapshot | null;
  historyRecent: boolean;
  failed: boolean;
}

type Wears = [number, number, number, number];
type SemanticStatus = LiveTelemetryView["statusBySemanticId"][string];

export interface LiveFuel {
  raw: number | undefined;
  available: boolean;
  display: FuelDisplay;
  capacity: number | undefined;
  hasCapacity: boolean;
}

export function strategyFuelUnit({ display }: LiveFuel): StrategyFuelUnit {
  return display.unit === "L" ? "L" : "tankFraction";
}

function isFresh(status: SemanticStatus | undefined): boolean {
  return !status || (status.resolution === "ok" && status.freshness === "fresh");
}

function isQueriedBaselineCurrent(gameId: GameId | null, received: LiveStrategy | null, queried: HistoricalBaseline | undefined): queried is HistoricalBaseline {
  const driverKey = received?.driverKey;
  if (gameId == null || driverKey == null || queried == null) return false;
  return queried.historyRevision >= received!.historyRevision && isStrategyHistoryCurrent(gameId, driverKey, queried.historyRevision);
}

/** Replaces history-sourced rates with the newest baseline the client has confirmed current. */
function trustStrategy(received: LiveStrategy, historyCurrent: boolean, current: HistoricalBaseline | null): LiveStrategy {
  const fromHistory = (rate: MetricRate, replacement: MetricRate | undefined) => rate.source === "history" && current ? replacement ?? rate : rate;
  return {
    ...received,
    baseline: historyCurrent ? current ?? received.baseline ?? null : null,
    fuel: fromHistory(received.fuel, current?.fuel),
    tires: received.tires.map((rate, index) => fromHistory(rate, current?.tires[index])) as LiveStrategy["tires"],
  };
}

function hideHistoryRates(strategy: LiveStrategy): LiveStrategy {
  const pending = (rate: MetricRate): MetricRate => rate.source === "history" ? { ...rate, value: null, source: null, unavailableReason: "history-refresh-pending" } : rate;
  return { ...strategy, baseline: null, fuel: pending(strategy.fuel), tires: strategy.tires.map(pending) as LiveStrategy["tires"] };
}

const currentStrategy = keepLatest(({ received, historyCurrent, current }: { received: LiveStrategy; historyCurrent: boolean; current: HistoricalBaseline | null }): LiveStrategy => {
  const trusted = trustStrategy(received, historyCurrent, current);
  return historyCurrent ? trusted : hideHistoryRates(trusted);
});

interface ResolvedPitStrategy {
  gameId: GameId | null;
  sessionId: number | null;
  historyDriverKey: string | null;
  receivedStrategy: LiveStrategy | null;
  receivedRevisionCurrent: boolean;
  strategy: LiveStrategy | null;
}

function liveGameId(view: LiveTelemetryView | undefined, packet: TelemetryPacket | undefined, serverStatus: ServerStatus | null): GameId | null {
  const candidate = view?.simulator ?? packet?.gameId ?? serverStatus?.detectedGame?.id;
  return GameIdSchema.safeParse(candidate).success ? candidate as GameId : null;
}

function liveSessionId(view: LiveTelemetryView | undefined, serverStatus: ServerStatus | null, pit: LivePitData | null): number | null {
  return view?.sessionId ?? serverStatus?.currentSession?.id ?? pit?.strategy?.sessionId ?? null;
}

function useCurrentBaseline(gameId: GameId | null, received: LiveStrategy | null) {
  const driverKey = received?.driverKey ?? null;
  const requiredRevision = useStrategyHistoryRevision(gameId, driverKey);
  const baselineQuery = useStrategyBaseline(gameId, received?.sessionId ?? null, received?.stintId ?? null, driverKey);
  const queried = baselineQuery.data?.baseline;
  const receivedCurrent = !received || received.historyRevision >= Math.max(requiredRevision, queried?.historyRevision ?? -1);
  const queriedCurrent = isQueriedBaselineCurrent(gameId, received, queried);
  return { receivedCurrent, current: queriedCurrent ? queried : null };
}

function usePitStrategy(packet: TelemetryPacket | undefined, view: LiveTelemetryView | undefined, pit: LivePitData | null): ResolvedPitStrategy {
  const serverStatus = useTelemetryStore((state) => state.serverStatus);
  const gameId = liveGameId(view, packet, serverStatus);
  const sessionId = liveSessionId(view, serverStatus, pit);
  const receivedStrategy = pit?.strategy?.sessionId === sessionId ? pit.strategy : null;
  const { receivedCurrent, current } = useCurrentBaseline(gameId, receivedStrategy);
  const historyCurrent = receivedCurrent || current != null;
  const strategy = receivedStrategy ? currentStrategy({ received: receivedStrategy, historyCurrent, current }) : null;
  return { gameId, sessionId, historyDriverKey: receivedStrategy?.driverKey ?? null, receivedStrategy, receivedRevisionCurrent: receivedCurrent, strategy };
}

export function liveWears(view: LiveTelemetryView | undefined, packet: TelemetryPacket | undefined): Wears {
  if (view?.tires.wear) return [view.tires.wear.fl, view.tires.wear.fr, view.tires.wear.rl, view.tires.wear.rr];
  return [packet?.TireWearFL ?? Number.NaN, packet?.TireWearFR ?? Number.NaN, packet?.TireWearRL ?? Number.NaN, packet?.TireWearRR ?? Number.NaN];
}

export function tireHealthAvailable(view: LiveTelemetryView | undefined, packet: TelemetryPacket | undefined, wears: Wears, analysis: AnalysisTelemetry): boolean {
  if (view) return isFresh(view.statusBySemanticId["tires.tire-wear"]) && hasTireHealthDataSemantic(wears, analysis.tireHealth);
  return packet != null && hasTireHealthData(packet, analysis.tireHealth);
}

function liveTireWear(wears: Wears, healthAvailable: boolean): [number | null, number | null, number | null, number | null] {
  return wears.map((wear) => healthAvailable && Number.isFinite(wear) && wear >= 0 && wear <= 1 ? wear : null) as [number | null, number | null, number | null, number | null];
}

export function liveFuel(view: LiveTelemetryView | undefined, packet: TelemetryPacket | undefined, fuelModel: GameAdapter["telemetry"]["fuel"]): LiveFuel {
  const raw = view ? view.fuel.amount : packet?.Fuel;
  const capacity = view?.fuel.capacity ?? packet?.FuelCapacity;
  const valid = raw != null && Number.isFinite(raw) && raw >= 0 && (fuelModel.packetUnit !== "fraction" || raw <= 1);
  return {
    raw,
    available: isFresh(view?.statusBySemanticId["fuel.fuel"]) && valid,
    display: getFuelDisplay({ Fuel: raw ?? Number.NaN, FuelCapacity: capacity }, fuelModel),
    capacity,
    hasCapacity: capacity != null && Number.isFinite(capacity) && capacity > 0,
  };
}

function wearHealth(wear: number, healthAvailable: boolean): number | null {
  return healthAvailable && Number.isFinite(wear) && wear >= 0 && wear <= 1 ? (1 - wear) * 100 : null;
}

function wheelWearRate(wheel: number, canEstimateWear: boolean, strategy: LiveStrategy | null, pit: LivePitData | null): number | null {
  if (strategy) return strategy.tires[wheel]?.value ?? null;
  return canEstimateWear ? pit?.tireEstimates?.wearPerLap[wheel] ?? null : null;
}

function wheelLapsTo(kind: "toCliff" | "toDead", wheel: number, projected: boolean, pit: LivePitData | null): number | null {
  return projected ? pit?.tireEstimates?.[kind][wheel] ?? null : null;
}

function wheelThreshold(kind: "cliffPct" | "deadPct", wheel: number, pit: LivePitData | null): number | null {
  return pit?.tireThresholds?.[wheel]?.[kind] ?? pit?.[kind] ?? null;
}

export function tireRows(wears: Wears, healthAvailable: boolean, analysis: AnalysisTelemetry, strategy: LiveStrategy | null, pit: LivePitData | null, staleHistory: (wheel: number) => boolean): TireReading[] {
  const canEstimateWear = analysis.tireWearRate.source !== "unavailable";
  return (["FL", "FR", "RL", "RR"] as const).map((label, wheel) => {
    const health = wearHealth(wears[wheel], healthAvailable);
    const wearRate = wheelWearRate(wheel, canEstimateWear, strategy, pit);
    const projected = canEstimateWear && !staleHistory(wheel);
    return {
      label,
      health,
      healthColor: health === null ? "var(--status-unavailable)" : tireHealthPctColor(health),
      toCliff: wheelLapsTo("toCliff", wheel, projected, pit),
      toDead: wheelLapsTo("toDead", wheel, projected, pit),
      wearPerLap: wearRate == null ? null : (wearRate * 100).toFixed(1),
      cliffPct: wheelThreshold("cliffPct", wheel, pit),
      deadPct: wheelThreshold("deadPct", wheel, pit),
    };
  });
}

/** Hides a stale history projection and any fuel-limited pit lap when live fuel is unavailable. */
function dialogPitData(pit: LivePitData | null, received: LiveStrategy | null, revisionCurrent: boolean, fuelAvailable: boolean): LivePitData | null {
  const usesHistory = received?.fuel.source === "history" || received?.tires.some((rate) => rate.source === "history");
  const projection = !revisionCurrent && usesHistory ? null : pit;
  if (!projection || fuelAvailable) return projection;
  return { ...projection, fuelLapsRemaining: null, ...(projection.limitedBy === "fuel" ? { pitInLaps: null } : {}) };
}

function isOnPitRoad({ iracing, lmu }: TelemetryPacket): boolean {
  return Boolean(iracing?.onPitRoad || lmu?.inPits);
}

function livePitStatus(view: LiveTelemetryView | undefined, packet: TelemetryPacket | undefined) {
  if (view) return view.race.pitStatus ?? "out";
  if (!packet) return "out";
  return packet.acc?.pitStatus ?? (isOnPitRoad(packet) ? "pit_lane" : "out");
}

function pitBadgeFor(status: unknown, m: RaceStrategyMessages): { label: string; color: string } | null {
  if (status === "in_pit") return { label: m.pit_in_pit(), color: "var(--status-info)" };
  return status === "pit_lane" ? { label: m.pit_pit_lane(), color: "var(--status-warning)" } : null;
}

interface LiveIdentity { lap: number | null; carId: string | null; trackId: string | null; pi: number | null }

function liveIdentity(view: LiveTelemetryView | undefined, packet: TelemetryPacket | undefined, lapNumberBase: 0 | 1): LiveIdentity {
  const nativeLap = view?.timing.lapNumber ?? packet?.LapNumber ?? null;
  return {
    lap: nativeLap == null ? null : nativeLap + 1 - lapNumberBase,
    carId: view?.identity.carId ?? packet?.carId ?? null,
    trackId: view?.identity.trackId ?? packet?.trackId ?? null,
    pi: view?.identity.performanceIndex ?? packet?.CarPerformanceIndex ?? null,
  };
}

interface LivePlan { plan: RacePlan | null; mismatch: boolean; snapshot: RaceStrategySnapshot | null }

function sessionSnapshot(received: RaceStrategySnapshot | null, sessionId: number | null): RaceStrategySnapshot | null {
  return received && (sessionId == null || received.sessionId === sessionId) ? received : null;
}

function selectLivePlan(received: RaceStrategySnapshot | null, supported: boolean, gameId: GameId, identity: LiveIdentity, sessionId: number | null): LivePlan {
  const snapshot = supported ? sessionSnapshot(received, sessionId) : null;
  const selected = snapshot?.plan ?? null;
  if (!selected || identity.carId == null || identity.trackId == null) return { plan: null, mismatch: false, snapshot };
  const applicable = isRacePlanApplicable(selected, { gameId, carId: identity.carId, trackId: identity.trackId, pi: identity.pi });
  return { plan: applicable ? selected : null, mismatch: !applicable, snapshot };
}

function plannerFuel(fuel: LiveFuel): RacePlannerFuelInput {
  return {
    raw: fuel.raw ?? null,
    available: fuel.available,
    display: fuel.display,
    capacity: fuel.capacity ?? null,
    hasCapacity: fuel.hasCapacity,
  };
}

function planFuelCapacity(plan: RacePlan, fuel: LiveFuel): number | null {
  if (!fuel.hasCapacity) return null;
  return plan.fuelUnit === "L" ? fuel.capacity! : 1;
}

/** Fuel used per lap in the unit of the fuel display. */
export function liveFuelPerLap(fuel: LiveFuel, strategy: LiveStrategy | null, pit: LivePitData | null): number | null {
  if (!fuel.available) return null;
  const rate = strategy ? strategy.fuel.value : pit?.fuelPerLap;
  if (rate == null || !Number.isFinite(rate) || rate <= 0) return null;
  return fuel.display.unit === "%" ? rate * 100 : rate;
}

function fuelRateText(fuel: LiveFuel, strategy: LiveStrategy | null, pit: LivePitData | null, m: RaceStrategyMessages, strategyRateText: (rate: MetricRate) => string): string {
  if (!fuel.available) return "—";
  if (strategy?.fuel.value != null) return strategyRateText(strategy.fuel);
  const perLap = liveFuelPerLap(fuel, strategy, pit);
  if (perLap == null) return "—";
  return fuel.display.unit === "L" ? m.strategy_rate_litres({ value: perLap.toFixed(2) }) : m.strategy_rate_points({ value: perLap.toFixed(1) });
}

function liveReadings(gameId: GameId, { packet, view, pit }: LiveStrategySource, resolved: ResolvedPitStrategy) {
  const adapter = getGame(gameId);
  const analysis = resolveAnalysisTelemetry(adapter);
  const wears = liveWears(view, packet);
  const healthAvailable = tireHealthAvailable(view, packet, wears, analysis);
  const fuel = liveFuel(view, packet, adapter.telemetry.fuel);
  const { receivedStrategy, receivedRevisionCurrent, strategy } = resolved;
  const pitStatus = livePitStatus(view, packet);
  return {
    fuel,
    packetUnit: adapter.telemetry.fuel.packetUnit,
    tireWear: liveTireWear(wears, healthAvailable),
    tires: tireRows(wears, healthAvailable, analysis, strategy, pit,
      (wheel) => !receivedRevisionCurrent && receivedStrategy?.tires[wheel]?.source === "history"),
    pit: dialogPitData(pit, receivedStrategy, receivedRevisionCurrent, fuel.available),
    inPit: pitStatus === "in_pit" || pitStatus === "pit_lane",
    pitBadge: adapter.telemetry.pitStatus ? pitBadgeFor(pitStatus, m) : null,
    identity: liveIdentity(view, packet, adapter.telemetry.lapNumberBase ?? 1),
  };
}

const currentLine = keepLatest(buildRaceLine);

/** Share of the current lap driven, estimated from the lap clock when the game sends no lap distance. */
function lapShare(view: LiveTelemetryView | undefined): number {
  const measured = liveLapFraction(view);
  if (measured != null) return measured;
  const { currentLapS, lastLapS, bestLapS } = view?.timing ?? {};
  const reference = lastLapS || bestLapS;
  return currentLapS && reference && currentLapS > 0 && reference > 0 ? Math.min(currentLapS / reference, 0.99) : 0;
}

const NO_WEAR: [null, null, null, null] = [null, null, null, null];
const NO_STOPS: readonly PitStopRecord[] = [];
const NO_PLAN: LivePlan = { plan: null, mismatch: false, snapshot: null };

const NO_PLAN_FUEL = { fuelRemaining: null, fuelUnit: "L", fuelCapacity: null } as const;

type LiveReadings = ReturnType<typeof liveReadings>;

function planFuelLevels(plan: RacePlan, { fuel, packetUnit }: LiveReadings) {
  return { fuelRemaining: planFuelRemaining(plan, plannerFuel(fuel), packetUnit), fuelUnit: plan.fuelUnit, fuelCapacity: planFuelCapacity(plan, fuel) };
}

function fullTankLaps({ fuel, packetUnit, pit }: LiveReadings): number | null {
  const tank = packetUnit === "fraction" ? 1 : fuel.hasCapacity ? fuel.capacity : null;
  return tank != null && pit != null && pit.fuelPerLap > 0 ? tank / pit.fuelPerLap : null;
}

function firstTireLaps(tires: readonly TireReading[], threshold: "toCliff" | "toDead"): number | null {
  const laps = tires.map((tire) => tire[threshold]).filter((value) => value != null);
  return laps.length > 0 ? Math.min(...laps) : null;
}

function liveLine(gameId: GameId, view: LiveTelemetryView | undefined, readings: LiveReadings, { plan, snapshot }: Pick<LivePlan, "plan" | "snapshot">, planner: RacePlannerState, model: StrategyAdherenceModel | null): RaceLine {
  return currentLine({
    lap: readings.identity.lap,
    lapShare: lapShare(view),
    race: isRaceSession(view?.session.type),
    inPit: readings.inPit,
    refuels: supportsRaceRefueling(gameId),
    pit: readings.pit,
    pitFuelUnit: strategyFuelUnit(readings.fuel),
    plan,
    planFuel: plan ? planner.fuel.currentFuel : null,
    execution: snapshot?.execution ?? null,
    pitStops: snapshot?.pitStops ?? NO_STOPS,
    window: model?.window ?? null,
    tireCliffLaps: firstTireLaps(readings.tires, "toCliff"),
    tireDeadLaps: firstTireLaps(readings.tires, "toDead"),
    fullTankLaps: fullTankLaps(readings),
  });
}

/** Everything the live strategy cards show, derived once from the live view, the pit data and the strategy snapshot. */
export function useLiveStrategyState(source: LiveStrategySource): LiveStrategyState | null {
  const { strategyRateText } = useStrategyFormat();
  const supportsStrategy = useSupportsStrategy();
  const received = useTelemetryStore((state) => state.raceStrategySnapshot ?? null);
  const resolved = usePitStrategy(source.packet, source.view, source.pit);
  const { gameId, sessionId, strategy } = resolved;
  const readings = gameId ? liveReadings(gameId, source, resolved) : null;
  const { plan, mismatch, snapshot } = gameId && readings ? selectLivePlan(received, supportsStrategy, gameId, readings.identity, sessionId) : NO_PLAN;
  const { model, historyRecent, failed } = useStrategyAdherenceModel({
    plan,
    gameId,
    currentLap: readings?.identity.lap ?? null,
    view: source.view,
    strategy,
    ...(plan && readings ? planFuelLevels(plan, readings) : NO_PLAN_FUEL),
    tireWear: readings?.tireWear ?? NO_WEAR,
  });
  if (!gameId || !readings) return null;
  const planner = deriveRacePlannerState({ plan, model, currentLap: readings.identity.lap, fuel: plannerFuel(readings.fuel), packetUnit: readings.packetUnit, execution: snapshot?.execution ?? null });
  return {
    identity: readings.identity,
    pit: readings.pit,
    inPit: readings.inPit,
    pitBadge: readings.pitBadge,
    fuel: readings.fuel,
    tires: readings.tires,
    gameId,
    sessionId,
    historyDriverKey: resolved.historyDriverKey,
    fuelRate: fuelRateText(readings.fuel, strategy, source.pit, m, strategyRateText),
    strategy,
    activePlan: plan,
    planMismatch: mismatch,
    model,
    planner,
    line: liveLine(gameId, source.view, readings, { plan, snapshot }, planner, model),
    snapshot,
    historyRecent,
    failed,
  };
}
