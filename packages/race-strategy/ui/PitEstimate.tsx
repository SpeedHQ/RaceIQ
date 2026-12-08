import type { ReactNode } from "react";
import { isStrategyHistoryCurrent, useStrategyBaseline, useStrategyHistoryRevision } from "./stint-strategy";
import { GameIdSchema } from "@raceiq/shared/games/ids";
import type { GameId } from "@raceiq/shared/games/ids";
import { getGame } from "@raceiq/shared/games/registry"
import { getFuelDisplay, type FuelDisplay } from "@raceiq/shared/games/telemetry"
import { hasTireHealthData, hasTireHealthDataSemantic, resolveAnalysisTelemetry } from "@raceiq/shared/racing/analysis/telemetry-capabilities"
import { severityColor } from "@raceiq/scene-3d/colors";
import { tireHealthPctColor } from "@raceiq/scene-3d/vehicle-dynamics";
import { useRaceStrategyHost } from "./host";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import type { LivePitData } from "@raceiq/shared/racing/live/types";
import type { HistoricalBaseline, LiveStrategy, MetricRate } from "@raceiq/shared/racing/live/strategy";
import type { RacePlan } from "@raceiq/shared/racing/live/race-plan";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { AnalysisTelemetryModel as AnalysisTelemetry, GameAdapter } from "@raceiq/shared/games/types";
import type { RaceStrategyLiveState, RaceStrategyMessages } from "../contracts";
import { PitWindow } from "./PitWindow";
import { PitEstimateDialog, type TireReading } from "./PitEstimateDialog";
import { useStrategyFormat } from "./strategy-format";
import { useActiveRacePlans } from "./race-plans";
import { isRacePlanApplicable } from "./race-plan-projection";
import { StrategyAdherencePanel } from "./StrategyAdherence";
import { CompactRaceStrategy } from "./LiveRaceStrategy";

interface PitEstimateProps {
  packet?: TelemetryPacket;
  view?: LiveTelemetryView;
  pit: LivePitData | null;
}

type Wears = [number, number, number, number];
type SemanticStatus = LiveTelemetryView["statusBySemanticId"][string];

interface LiveFuel {
  raw: number | undefined;
  available: boolean;
  display: FuelDisplay;
  capacity: number | undefined;
  hasCapacity: boolean;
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

interface ResolvedPitStrategy {
  gameId: GameId | null;
  sessionId: number | null;
  historyDriverKey: string | null;
  receivedStrategy: LiveStrategy | null;
  receivedRevisionCurrent: boolean;
  strategy: LiveStrategy | null;
}

function liveGameId(view: LiveTelemetryView | undefined, packet: TelemetryPacket | undefined, serverStatus: RaceStrategyLiveState["serverStatus"]): GameId | null {
  const candidate = view?.simulator ?? packet?.gameId ?? serverStatus?.detectedGame?.id;
  return GameIdSchema.safeParse(candidate).success ? candidate as GameId : null;
}

function liveSessionId(view: LiveTelemetryView | undefined, serverStatus: RaceStrategyLiveState["serverStatus"], pit: LivePitData | null): number | null {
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
  const { useTelemetryState } = useRaceStrategyHost();
  const serverStatus = useTelemetryState((state) => state.serverStatus);
  const gameId = liveGameId(view, packet, serverStatus);
  const sessionId = liveSessionId(view, serverStatus, pit);
  const receivedStrategy = pit?.strategy?.sessionId === sessionId ? pit.strategy : null;
  const { receivedCurrent, current } = useCurrentBaseline(gameId, receivedStrategy);
  const historyCurrent = receivedCurrent || current != null;
  const trusted = receivedStrategy ? trustStrategy(receivedStrategy, historyCurrent, current) : null;
  const strategy = trusted && !historyCurrent ? hideHistoryRates(trusted) : trusted;
  return { gameId, sessionId, historyDriverKey: receivedStrategy?.driverKey ?? null, receivedStrategy, receivedRevisionCurrent: receivedCurrent, strategy };
}

function liveWears(view: LiveTelemetryView | undefined, packet: TelemetryPacket | undefined): Wears {
  if (view?.tires.wear) return [view.tires.wear.fl, view.tires.wear.fr, view.tires.wear.rl, view.tires.wear.rr];
  return [packet?.TireWearFL ?? Number.NaN, packet?.TireWearFR ?? Number.NaN, packet?.TireWearRL ?? Number.NaN, packet?.TireWearRR ?? Number.NaN];
}

function tireHealthAvailable(view: LiveTelemetryView | undefined, packet: TelemetryPacket | undefined, wears: Wears, analysis: AnalysisTelemetry): boolean {
  if (view) return isFresh(view.statusBySemanticId["tires.tire-wear"]) && hasTireHealthDataSemantic(wears, analysis.tireHealth);
  return packet != null && hasTireHealthData(packet, analysis.tireHealth);
}

function liveFuel(view: LiveTelemetryView | undefined, packet: TelemetryPacket | undefined, fuelModel: GameAdapter["telemetry"]["fuel"]): LiveFuel {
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

function alternateFuelText(fuel: LiveFuel): string | null {
  if (!fuel.available) return null;
  if (fuel.display.unit !== "%") return fuel.display.fillRatio != null ? `${(fuel.display.fillRatio * 100).toFixed(0)}%` : null;
  return fuel.hasCapacity ? `${(fuel.raw! * fuel.capacity!).toFixed(1)} L` : null;
}

function fuelSeverity(display: FuelDisplay): 0 | 1 | 3 {
  const critical = display.fillRatio === undefined ? display.amount < 5 : display.fillRatio < 0.2;
  if (critical) return 3;
  return (display.fillRatio === undefined ? display.amount < 15 : display.fillRatio < 0.4) ? 1 : 0;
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

function tireRows(wears: Wears, healthAvailable: boolean, analysis: AnalysisTelemetry, strategy: LiveStrategy | null, pit: LivePitData | null, staleHistory: (wheel: number) => boolean): TireReading[] {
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

function thresholdText(label: string, values: (number | null)[], m: RaceStrategyMessages): string {
  const present = values.filter((value): value is number => value != null && Number.isFinite(value));
  const unique = [...new Set(present)];
  if (present.length === values.length && unique.length === 1) return `${label} ${unique[0]}%`;
  return `${label} ${present.length ? m.pit_mixed_thresholds() : "—"}`;
}

/** Hides a stale history projection and any fuel-limited pit lap when live fuel is unavailable. */
function dialogPitData(pit: LivePitData | null, received: LiveStrategy | null, revisionCurrent: boolean, fuelAvailable: boolean): LivePitData | null {
  const usesHistory = received?.fuel.source === "history" || received?.tires.some((rate) => rate.source === "history");
  const projection = !revisionCurrent && usesHistory ? null : pit;
  if (!projection || fuelAvailable) return projection;
  return { ...projection, fuelLapsRemaining: null, ...(projection.limitedBy === "fuel" ? { pitInLaps: null } : {}) };
}

function livePitStatus(view: LiveTelemetryView | undefined, packet: TelemetryPacket | undefined) {
  return view?.competitors[0]?.pitStatus ?? packet?.acc?.pitStatus ?? (packet?.iracing?.onPitRoad || packet?.lmu?.inPits ? "pit_lane" : "out");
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

function useLiveRacePlan(gameId: GameId, identity: LiveIdentity): RacePlan | null {
  const activePlanQuery = useActiveRacePlans();
  if (activePlanQuery.isError || identity.carId == null || identity.trackId == null) return null;
  const selected = activePlanQuery.data?.plans.find((plan) => plan.gameId === gameId && plan.carId === identity.carId && plan.trackId === identity.trackId) ?? null;
  return isRacePlanApplicable(selected, { gameId, carId: identity.carId, trackId: identity.trackId, pi: identity.pi }) ? selected : null;
}

/** Converts live fuel into the plan's unit: litres, or a fraction of the tank. */
function planFuelRemaining(plan: RacePlan, fuel: LiveFuel, packetUnit: GameAdapter["telemetry"]["fuel"]["packetUnit"]): number | null {
  if (!fuel.available) return null;
  const raw = fuel.raw!;
  const fractionPacket = packetUnit === "fraction";
  if (plan.fuelUnit === "L") {
    if (!fractionPacket) return raw;
    return fuel.hasCapacity ? raw * fuel.capacity! : null;
  }
  if (fractionPacket) return raw;
  return fuel.hasCapacity ? raw / fuel.capacity! : null;
}

function planFuelCapacity(plan: RacePlan, fuel: LiveFuel): number | null {
  if (!fuel.hasCapacity) return null;
  return plan.fuelUnit === "L" ? fuel.capacity! : 1;
}

function fuelRateText(fuel: LiveFuel, strategy: LiveStrategy | null, pit: LivePitData | null, m: RaceStrategyMessages, strategyRateText: (rate: MetricRate) => string): string {
  if (!fuel.available) return "—";
  if (strategy?.fuel.value != null) return strategyRateText(strategy.fuel);
  if (strategy || !pit || !Number.isFinite(pit.fuelPerLap) || pit.fuelPerLap <= 0) return "—";
  return fuel.display.unit === "L" ? m.strategy_rate_litres({ value: pit.fuelPerLap.toFixed(2) }) : m.strategy_rate_points({ value: (pit.fuelPerLap * 100).toFixed(1) });
}

function FuelSummary({ fuel, pit, fuelRate, m }: { fuel: LiveFuel; pit: LivePitData | null; fuelRate: string; m: RaceStrategyMessages }) {
  const alternate = alternateFuelText(fuel);
  const color = fuel.available ? severityColor(fuelSeverity(fuel.display)) : "var(--app-text-dim)";
  return <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-center gap-3">
    <div className="min-w-0">
      <p className="mb-1 text-xs text-app-text-muted">{m.pit_timeline_estimate_current()}</p>
      <PitWindow pit={pit} />
    </div>
    <div className="min-w-0 text-right">
      <p className="font-mono text-xl font-bold tabular-nums" style={{ color }}>
        {fuel.available ? fuel.display.amount.toFixed(fuel.display.unit === "L" ? 1 : 0) : "—"}<span className="ml-1 text-xs font-normal text-app-text-muted">{fuel.display.unit}</span>
        {alternate && <span className="ml-2 text-sm font-semibold text-app-text-secondary">{alternate}</span>}
      </p>
      <p className="text-xs text-app-text-muted">{m.pit_timeline_fuel_remaining()}</p>
      <p className="mt-1 font-mono text-sm font-bold tabular-nums text-app-text-secondary">{fuelRate}</p>
    </div>
  </div>;
}

function TireEstimateTable({ tires, m }: { tires: TireReading[]; m: RaceStrategyMessages }) {
  const cliffHeader = thresholdText(m.pit_cliff(), tires.map((tire) => tire.cliffPct), m);
  const deadHeader = thresholdText(m.pit_dead(), tires.map((tire) => tire.deadPct), m);
  return <div>
    <table className="w-full table-fixed text-xs">
      <thead className="text-app-text-muted">
        <tr className="border-b border-app-border">
          <th scope="col" className="w-10 py-1 text-left font-normal">{m.pit_timeline_corner()}</th>
          <th scope="col" className="py-1 text-right font-normal">{m.pit_wear_lap()}</th>
          <th scope="col" className="py-1 text-right font-normal">{m.tune_tire()} {cliffHeader}<span className="block text-app-text-dim">{m.pitwindow_laps()}</span></th>
          <th scope="col" className="py-1 text-right font-normal">{m.tune_tire()} {deadHeader}<span className="block text-app-text-dim">{m.pitwindow_laps()}</span></th>
        </tr>
      </thead>
      <tbody className="font-mono tabular-nums">
        {tires.map((tire) => (
          <tr key={tire.label} className="border-b border-app-border/50 last:border-0">
            <th scope="row" className="py-1 text-left font-semibold">{tire.label}</th>
            <td className="py-1 text-right">{tire.wearPerLap == null ? "—" : `${tire.wearPerLap}%`}</td>
            <td className="py-1 text-right text-(--severity-caution)">{tire.toCliff == null ? "—" : tire.toCliff.toFixed(1)}</td>
            <td className="py-1 text-right text-(--severity-critical)">{tire.toDead == null ? "—" : tire.toDead.toFixed(1)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  </div>;
}

function PlanAdherence({ plan, gameId, identity, view, strategy, fuel, packetUnit, wears, healthAvailable, m }: {
  plan: RacePlan; gameId: GameId; identity: LiveIdentity; view: LiveTelemetryView | undefined; strategy: LiveStrategy | null; fuel: LiveFuel;
  packetUnit: GameAdapter["telemetry"]["fuel"]["packetUnit"]; wears: Wears; healthAvailable: boolean; m: RaceStrategyMessages;
}) {
  const tireWear = wears.map((wear) => healthAvailable && Number.isFinite(wear) && wear >= 0 && wear <= 1 ? wear : null) as [number | null, number | null, number | null, number | null];
  return <>
    <StrategyAdherencePanel
      plan={plan}
      gameId={gameId}
      currentLap={identity.lap}
      view={view}
      strategy={strategy}
      fuelRemaining={planFuelRemaining(plan, fuel, packetUnit)}
      fuelUnit={plan.fuelUnit}
      fuelCapacity={planFuelCapacity(plan, fuel)}
      tireWear={tireWear}
    />
    <div className="min-w-0">
      <p className="mb-1 text-xs font-semibold text-app-text-muted">{m.race_adherence_saved_plan()}</p>
      <CompactRaceStrategy plan={plan} currentLap={identity.lap} />
    </div>
  </>;
}

function PitEstimateBody({ gameId, packet, view, pit, resolved }: PitEstimateProps & { gameId: GameId; resolved: ResolvedPitStrategy }) {
  const { m } = useRaceStrategyHost();
  const { strategyRateText } = useStrategyFormat();
  const { strategy, receivedStrategy, receivedRevisionCurrent } = resolved;
  const adapter = getGame(gameId);
  const telemetryModel = adapter.telemetry;
  const analysis = resolveAnalysisTelemetry(adapter);
  const wears = liveWears(view, packet);
  const healthAvailable = tireHealthAvailable(view, packet, wears, analysis);
  const fuel = liveFuel(view, packet, telemetryModel.fuel);
  const tireData = tireRows(wears, healthAvailable, analysis, strategy, pit,
    (wheel) => !receivedRevisionCurrent && receivedStrategy?.tires[wheel]?.source === "history");
  const dialogPit = dialogPitData(pit, receivedStrategy, receivedRevisionCurrent, fuel.available);
  const pitBadge = telemetryModel.pitStatus ? pitBadgeFor(livePitStatus(view, packet), m) : null;
  const identity = liveIdentity(view, packet, telemetryModel.lapNumberBase ?? 1);
  const activePlan = useLiveRacePlan(gameId, identity);

  return (
    <section data-testid={activePlan ? "race-strategy-live" : "pit-estimate-live"} className="min-w-0 text-sm">
      <PitEstimateHeader title={activePlan ? m.race_plan_title() : m.label_pit_window()} pitBadge={pitBadge}>
        <PitEstimateDialog
          gameId={gameId}
          sessionId={resolved.sessionId}
          currentLap={identity.lap}
          carId={identity.carId}
          trackId={identity.trackId}
          pi={identity.pi}
          pit={dialogPit}
          fuelAmount={fuel.available ? fuel.display.amount : null}
          fuelUnit={fuel.display.unit}
          strategy={strategy}
          tires={tireData}
          historyDriverKey={resolved.historyDriverKey}
        />
      </PitEstimateHeader>
      <div className="space-y-2 p-3">
      {strategy?.persistence === "error" && <p role="alert" data-testid="strategy-persistence-error" className="text-status-danger">{m.strategy_persistence_error()}</p>}
      {activePlan
        ? <PlanAdherence plan={activePlan} gameId={gameId} identity={identity} view={view} strategy={strategy} fuel={fuel} packetUnit={telemetryModel.fuel.packetUnit} wears={wears} healthAvailable={healthAvailable} m={m} />
        : <>
          <FuelSummary fuel={fuel} pit={dialogPit} fuelRate={fuelRateText(fuel, strategy, pit, m, strategyRateText)} m={m} />
          <TireEstimateTable tires={tireData} m={m} />
        </>}
      </div>
    </section>
  );
}

function PitEstimateHeader({ title, pitBadge, children }: { title: string; pitBadge: { label: string; color: string } | null; children: ReactNode }) {
  return (
    <header className="flex min-h-8 items-center justify-between gap-2 border-b border-app-border px-2">
      <h3 className="text-xs font-semibold uppercase tracking-wider text-app-text-muted">{title}{pitBadge && <span className="ml-2" style={{ color: pitBadge.color }}>{pitBadge.label}</span>}</h3>
      {children}
    </header>
  );
}

/**
 * PitEstimate — Displays server-computed fuel and tire estimates.
 * All computation happens server-side in PitTracker; this component just renders.
 */
export function PitEstimate({ packet, view, pit }: PitEstimateProps) {
  const resolved = usePitStrategy(packet, view, pit);
  if (!resolved.gameId) return null;
  return <PitEstimateBody gameId={resolved.gameId} packet={packet} view={view} pit={pit} resolved={resolved} />;
}
