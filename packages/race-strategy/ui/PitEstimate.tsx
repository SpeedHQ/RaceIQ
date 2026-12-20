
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
import type { RacePlan } from "@raceiq/race-strategy-core/contracts/race-plan";
import type { RacePlannerFuelInput } from "@raceiq/race-strategy-core/contracts/race-planner-state";
import type { AdherenceResource, StrategyAdherenceModel } from "@raceiq/race-strategy-core/contracts/strategy-adherence";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { AnalysisTelemetryModel as AnalysisTelemetry, GameAdapter } from "@raceiq/shared/games/types";
import type { RaceStrategyMessages } from "@raceiq/race-strategy-core/contracts";
import type { RaceStrategyLiveState } from "../contracts";
import { PitEstimateDialog, type TireReading } from "./PitEstimateDialog";
import { PitEstimateHeader } from "./PitEstimateHeader";
import { RaceStatusPanel } from "./RaceStatusPanel";
import { fuelValueText, useStrategyFormat } from "./strategy-format";
import { RacePlanPicker } from "./RacePlanPicker";
import { isRacePlanApplicable } from "./race-plan-projection";
import { deriveRacePlannerState, planFuelRemaining } from "./race-planner-state";
import { upcomingStopLaps, type RaceStrategySnapshot } from "@raceiq/race-strategy-core/contracts/race-time-strategy";
import { LiveDamageSection } from "./LiveDamageSection";
import { LiveRacePlanPanel } from "./LiveRacePlanPanel";
import { AutoPlanStatusText } from "./AutoPlanStatusText";
import { AutoPlanBadge } from "./AutoPlanBadge";
import { StrategyEventList } from "./StrategyEventList";
import { liveMessages } from "./live-messages";
import { supportsRaceRefueling } from "@raceiq/race-strategy-core/contracts/race-rules";
import { StrategyAdherence, tirePace, useStrategyAdherenceModel, type TirePace } from "./StrategyAdherence";

interface PitEstimateProps {
  packet?: TelemetryPacket;
  view?: LiveTelemetryView;
  pit: LivePitData | null;
  statusOnly?: boolean;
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

function liveTireWear(wears: Wears, healthAvailable: boolean): [number | null, number | null, number | null, number | null] {
  return wears.map((wear) => healthAvailable && Number.isFinite(wear) && wear >= 0 && wear <= 1 ? wear : null) as [number | null, number | null, number | null, number | null];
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

function fuelSeverity(display: FuelDisplay): 0 | 1 | 3 {
  const critical = display.fillRatio === undefined ? display.amount < 5 : display.fillRatio < 0.2;
  if (critical) return 3;
  return (display.fillRatio === undefined ? display.amount < 15 : display.fillRatio < 0.4) ? 1 : 0;
}

function FuelGauge({ fuel, adherence, m }: { fuel: LiveFuel; adherence?: AdherenceResource; m: RaceStrategyMessages }) {
  const available = fuel.available;
  const fillPct = available && fuel.display.fillRatio != null ? Math.max(0, Math.min(100, fuel.display.fillRatio * 100)) : null;
  const color = available ? severityColor(fuelSeverity(fuel.display)) : "var(--app-text-dim)";
  const radius = 19;
  const circumference = 2 * Math.PI * radius;
  const amount = available ? fuel.display.amount.toFixed(fuel.display.unit === "L" ? 1 : 0) : "—";
  const pace = tirePace(adherence);
  const paceLabel = !available || pace === "neutral" ? null : pace === "fast" ? m.race_adherence_over() : m.race_adherence_within();
  const paceRadius = 13.5;
  const paceCircumference = 2 * Math.PI * paceRadius;
  const paceVisible = paceCircumference * 0.75;
  const paceGap = paceCircumference - paceVisible;
  const hasThreshold = adherence?.thresholdRate != null && Number.isFinite(adherence.thresholdRate) && adherence.thresholdRate > 0;
  const ratio = hasThreshold && adherence.observedRate != null && Number.isFinite(adherence.observedRate)
    ? Math.max(0, adherence.observedRate / adherence.thresholdRate!)
    : null;
  const observedLength = ratio == null ? 0 : paceVisible * Math.min(1, ratio / 2);
  const paceColor = pace === "fast" ? "var(--status-danger)" : pace === "room" ? "var(--status-success)" : "var(--app-text-muted)";
  const paceFill = available && pace !== "neutral" ? paceColor : null;
  const label = `${m.pit_timeline_fuel_remaining()}: ${amount} ${available ? fuel.display.unit : ""}${fillPct == null ? "" : `, ${Math.round(fillPct)}%`}${paceLabel ? `, ${paceLabel}` : ""}`.trim();
  return <div role="img" aria-label={label} title={paceLabel ?? undefined} data-pace={pace} className="relative size-24 shrink-0">
    <svg aria-hidden="true" viewBox="0 0 48 48" className="size-full">
      <circle cx="24" cy="24" r={radius} fill="none" stroke="var(--app-surface-alt)" strokeWidth="4" />
      {fillPct != null && <circle cx="24" cy="24" r={radius} fill="none" stroke={color} strokeWidth="4" strokeLinecap="round" strokeDasharray={circumference} strokeDashoffset={circumference * (1 - fillPct / 100)} transform="rotate(-90 24 24)" />}
      {paceFill && <circle cx="24" cy="24" r="11.5" fill={paceFill} fillOpacity={pace === "fast" ? 0.26 : 0.18} />}
      <circle cx="24" cy="24" r={paceRadius} fill="none" stroke="var(--app-surface-alt)" strokeWidth="2.5" strokeDasharray={`${paceVisible} ${paceGap}`} transform="rotate(135 24 24)" />
      {observedLength > 0 && <circle cx="24" cy="24" r={paceRadius} fill="none" stroke={paceColor} strokeWidth="2.5" strokeLinecap="round" strokeDasharray={`${observedLength} ${paceCircumference}`} transform="rotate(135 24 24)" />}
      {hasThreshold && <line x1="24" y1="6.5" x2="24" y2="14.5" stroke="var(--app-text)" strokeWidth="1.5" strokeLinecap="round" />}
    </svg>
    <span className="absolute inset-0 flex items-center justify-center font-mono text-lg font-bold tabular-nums" style={{ color }}>
      {amount}
    </span>
  </div>;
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

function useLiveRacePlan(gameId: GameId, identity: LiveIdentity, sessionId: number | null): { plan: RacePlan | null; mismatch: boolean; snapshot: RaceStrategySnapshot | null } {
  const { useTelemetryState, supportsStrategy } = useRaceStrategyHost();
  const snapshot = useTelemetryState((state) => state.raceStrategySnapshot ?? null);
  if (!supportsStrategy || !snapshot || (sessionId != null && snapshot.sessionId !== sessionId)) return { plan: null, mismatch: false, snapshot: null };
  const selected = snapshot.plan;
  if (!selected) return { plan: null, mismatch: false, snapshot };
  if (identity.carId == null || identity.trackId == null) return { plan: null, mismatch: false, snapshot };
  return isRacePlanApplicable(selected, { gameId, carId: identity.carId, trackId: identity.trackId, pi: identity.pi }) ? { plan: selected, mismatch: false, snapshot } : { plan: null, mismatch: true, snapshot };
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

function fuelRateText(fuel: LiveFuel, strategy: LiveStrategy | null, pit: LivePitData | null, m: RaceStrategyMessages, strategyRateText: (rate: MetricRate) => string): string {
  if (!fuel.available) return "—";
  if (strategy?.fuel.value != null) return strategyRateText(strategy.fuel);
  if (strategy || !pit || !Number.isFinite(pit.fuelPerLap) || pit.fuelPerLap <= 0) return "—";
  return fuel.display.unit === "L" ? m.strategy_rate_litres({ value: pit.fuelPerLap.toFixed(2) }) : m.strategy_rate_points({ value: (pit.fuelPerLap * 100).toFixed(1) });
}

function FuelRemainingPanel({ fuel, fuelRate, fuelLapsRemaining, adherence, startingFuel, m }: {
  fuel: LiveFuel; fuelRate: string; fuelLapsRemaining: number | null; adherence?: AdherenceResource; startingFuel: string; m: RaceStrategyMessages;
}) {
  const lapsRemaining = fuelLapsRemaining != null && Number.isFinite(fuelLapsRemaining) && fuelLapsRemaining >= 0 ? fuelLapsRemaining : null;
  return <section data-testid="fuel-remaining-panel" className="min-w-0 border-b border-app-border sm:border-r sm:border-b-0 sm:border-app-border">
    <PitEstimateHeader title={m.label_fuel()} />
    <div className="flex flex-col items-center gap-1.5 p-3">
      <dl className="flex items-baseline justify-center gap-2 text-sm">
        <dt className="text-app-text-secondary">{m.race_plan_start_fuel()}</dt>
        <dd className="font-mono text-base font-semibold tabular-nums text-app-text">{startingFuel}</dd>
      </dl>
      <FuelGauge fuel={fuel} adherence={adherence} m={m} />
      <p className="font-mono text-xl font-bold tabular-nums text-app-text-secondary">{m.pit_timeline_fuel_rate({ rate: fuelRate })}</p>
      {lapsRemaining != null && <p data-testid="fuel-laps-remaining" className="text-sm text-app-text-muted">{m.pit_timeline_laps_remaining({ laps: lapsRemaining.toFixed(1) })}</p>}
    </div>
  </section>;
}

function TireHealthGauge({ tire, size = 72, showPercent = true, pace = "neutral", paceLabel = null, observedRate = null, thresholdRate = null }: {
  tire: TireReading; size?: number; showPercent?: boolean; pace?: TirePace; paceLabel?: string | null; observedRate?: number | null; thresholdRate?: number | null;
}) {
  const radius = 19;
  const circumference = 2 * Math.PI * radius;
  const pct = tire.health === null ? 0 : Math.max(0, Math.min(100, tire.health));
  const paceRadius = 12.5;
  const paceCircumference = 2 * Math.PI * paceRadius;
  const paceVisible = paceCircumference * 0.75;
  const paceGap = paceCircumference - paceVisible;
  const hasThreshold = thresholdRate != null && Number.isFinite(thresholdRate) && thresholdRate > 0;
  const ratio = hasThreshold && observedRate != null && Number.isFinite(observedRate) ? Math.max(0, observedRate / thresholdRate) : null;
  const paceFraction = ratio == null ? 0 : Math.min(1, ratio / 2);
  const observedLength = paceVisible * paceFraction;
  const paceColor = pace === "fast" ? "var(--status-danger)" : pace === "room" ? "var(--status-success)" : "var(--app-text-muted)";
  const paceFill = tire.health !== null && pace !== "neutral" ? paceColor : null;
  return <div className="relative shrink-0" style={{ width: size, height: size }} data-pace={pace} data-threshold={hasThreshold ? "true" : "false"} title={paceLabel ?? undefined}>
    <svg aria-hidden="true" viewBox="0 0 48 48" className="size-full">
      <circle cx="24" cy="24" r={radius} fill="none" stroke="var(--app-surface-alt)" strokeWidth="4" />
      {tire.health !== null && <circle cx="24" cy="24" r={radius} fill="none" stroke={tire.healthColor} strokeWidth="4" strokeLinecap="round" strokeDasharray={circumference} strokeDashoffset={circumference * (1 - pct / 100)} transform="rotate(-90 24 24)" />}
      {paceFill && <circle cx="24" cy="24" r="10.5" fill={paceFill} fillOpacity={pace === "fast" ? 0.26 : 0.18} />}
      <circle cx="24" cy="24" r={paceRadius} fill="none" stroke="var(--app-surface-alt)" strokeWidth="2.5" strokeDasharray={`${paceVisible} ${paceGap}`} transform="rotate(135 24 24)" />
      {observedLength > 0 && <circle cx="24" cy="24" r={paceRadius} fill="none" stroke={paceColor} strokeWidth="2.5" strokeLinecap="round" strokeDasharray={`${observedLength} ${paceCircumference}`} transform="rotate(135 24 24)" />}
      {hasThreshold && <line x1="24" y1="7.5" x2="24" y2="15" stroke="var(--app-text)" strokeWidth="1.5" strokeLinecap="round" />}
    </svg>
    {showPercent && <span className="absolute inset-0 flex items-center justify-center font-mono font-semibold tabular-nums" style={{ color: paceFill ? "var(--app-text)" : tire.healthColor, fontSize: Math.max(10, Math.round(size * 0.22)) }}>
      {tire.health === null ? "—" : `${tire.health.toFixed(0)}%`}
    </span>}
    {paceLabel && <span className="sr-only">{paceLabel}</span>}
  </div>;
}

function TireLimitRow({ label, value, tone, m }: { label: string; value: number | null; tone: string; m: RaceStrategyMessages }) {
  const available = value != null && Number.isFinite(value);
  return <div className="flex flex-col items-center leading-tight">
    <dt className="font-sans text-sm text-app-text-dim">{label}</dt>
    <dd className={`font-mono text-sm font-semibold tabular-nums ${available ? tone : "text-app-text-muted"}`}>
      {available ? `${value.toFixed(1)} ${m.pitwindow_laps()}` : "—"}
    </dd>
  </div>;
}

function TireHealthGauges({ tires, m, adherence }: { tires: TireReading[]; m: RaceStrategyMessages; adherence?: readonly AdherenceResource[] }) {
  const allUnavailable = tires.every((tire) => tire.health === null);
  return <div className="min-w-0 space-y-1.5">
    <div className="flex items-baseline justify-between gap-2">
      <p className="text-xs font-semibold text-app-text-muted">{m.label_tires()}</p>
      {allUnavailable && <p className="text-xs text-app-text-muted">{m.strategy_unavailable()}</p>}
    </div>
    <div className="grid grid-cols-4 gap-2">
      {tires.map((tire, index) => {
        const resource = adherence?.[index];
        const pace = tirePace(resource);
        const paceLabel = tire.health === null || pace === "neutral" ? null : pace === "fast" ? m.race_adherence_over() : m.race_adherence_within();
        return <div key={tire.label} className="flex min-w-0 flex-col items-center gap-1">
          <TireHealthGauge tire={tire} size={72} pace={pace} paceLabel={paceLabel} observedRate={resource?.observedRate ?? null} thresholdRate={resource?.thresholdRate ?? null} />
          <span className="text-sm font-semibold text-app-text-muted">{tire.label}</span>
          <dl className="flex flex-col items-center gap-1.5">
            {tire.cliffPct != null && <TireLimitRow label={m.pit_cliff()} value={tire.toCliff} tone="text-(--severity-caution)" m={m} />}
            {tire.deadPct != null && <TireLimitRow label={m.pit_dead()} value={tire.toDead} tone="text-(--severity-critical)" m={m} />}
          </dl>
        </div>;
      })}
    </div>
  </div>;
}

function PlanAdherence({ plan, model, tires, m, emptyMessage }: {
  plan: RacePlan | null; model: StrategyAdherenceModel | null; tires: TireReading[]; m: RaceStrategyMessages; emptyMessage: string;
}) {
  return <>
    {!plan && <p className="truncate text-xs font-medium text-app-text-muted">{emptyMessage}</p>}
    <div className="space-y-3">
      <TireHealthGauges tires={tires} m={m} adherence={model?.tires} />
    </div>
  </>;
}

interface PitEstimatePanelsProps {
  gameId: GameId;
  sessionId: number | null;
  historyDriverKey: string | null;
  identity: LiveIdentity;
  dialogPit: LivePitData | null;
  pitBadge: { label: string; color: string } | null;
  fuel: LiveFuel;
  fuelRate: string;
  packetUnit: GameAdapter["telemetry"]["fuel"]["packetUnit"];
  tires: TireReading[];
  strategy: LiveStrategy | null;
  activePlan: RacePlan | null;
  model: StrategyAdherenceModel | null;
  snapshot: RaceStrategySnapshot | null;
  historyRecent: boolean;
  failed: boolean;
  planMismatch: boolean;
  statusOnly?: boolean;
  m: RaceStrategyMessages;
}

function PitEstimatePanels({
  gameId, sessionId, historyDriverKey, identity, dialogPit, pitBadge, fuel, fuelRate, packetUnit, tires, strategy,
  activePlan, model, snapshot, historyRecent, failed, planMismatch, statusOnly, m,
}: PitEstimatePanelsProps) {
  const { supportsStrategy } = useRaceStrategyHost();
  const lm = liveMessages(m);
  const execution = snapshot?.execution ?? null;
  if (statusOnly) {
    const state = deriveRacePlannerState({ plan: activePlan, model, currentLap: identity.lap, fuel: plannerFuel(fuel), packetUnit, execution });
    return <RaceStatusPanel pit={dialogPit} status={state.status} pitBadge={pitBadge} m={m} fuelUnit={fuel.display.unit === "L" ? "L" : "tankFraction"} execution={execution} plan={activePlan} limits={snapshot?.limits ?? null} />;
  }
  const adherenceWidget = activePlan && model ? (
    <StrategyAdherence
      model={model}
      currentLap={model.currentPosition}
      currentFuelUnit={activePlan.fuelUnit === "L" ? " L" : "%"}
      historyRecent={historyRecent}
      historyWarning={failed}
      usesFuel={supportsRaceRefueling(gameId)}
      testId="strategy-adherence-widget"
      windowTestId="strategy-adherence-widget-window"
      remainingStopLaps={upcomingStopLaps(execution)}
    />
  ) : null;

  const dialog = (
    <PitEstimateDialog
      gameId={gameId}
      sessionId={sessionId}
      currentLap={identity.lap}
      carId={identity.carId}
      trackId={identity.trackId}
      pi={identity.pi}
      pit={dialogPit}
      fuelAmount={fuel.available ? fuel.display.amount : null}
      fuelUnit={fuel.display.unit}
      strategy={strategy}
      tires={tires}
      historyDriverKey={historyDriverKey}
      activePlan={activePlan}
      adherence={adherenceWidget}
    />
  );

  const plannerState = deriveRacePlannerState({ plan: activePlan, model, currentLap: identity.lap, fuel: plannerFuel(fuel), packetUnit, execution });
  const startingFuel = fuelValueText(plannerState.fuel.startingFuel, plannerState.fuel.unit, m);

  return (
    <div data-testid={activePlan ? "race-strategy-live" : "pit-estimate-live"} className="min-w-0 text-sm">
      <PitEstimateHeader title={m.race_plan_title()} status={activePlan?.origin === "auto" ? <AutoPlanBadge /> : !activePlan && snapshot?.autoPlan ? <AutoPlanStatusText autoPlan={snapshot.autoPlan} /> : null}>
        <div className="flex items-center gap-2">
          {supportsStrategy && <RacePlanPicker gameId={gameId} carId={identity.carId} trackId={identity.trackId} pi={identity.pi} activePlanId={snapshot ? (execution?.planId ?? activePlan?.id ?? null) : null} />}
          {dialog}
        </div>
      </PitEstimateHeader>
      <div data-testid="pit-overview-row" className="grid min-w-0 grid-cols-1 border-b border-app-border sm:grid-cols-2">
        <FuelRemainingPanel fuel={fuel} fuelRate={fuelRate} fuelLapsRemaining={dialogPit?.fuelLapsRemaining ?? null} adherence={model?.fuel} startingFuel={startingFuel} m={m} />
        <RaceStatusPanel pit={dialogPit} status={plannerState.status} pitBadge={pitBadge} m={m} fuelUnit={fuel.display.unit === "L" ? "L" : "tankFraction"} execution={execution} plan={activePlan} limits={snapshot?.limits ?? null}
          replacementAction={execution?.replacement && activePlan ? <RacePlanPicker gameId={gameId} carId={identity.carId} trackId={identity.trackId} pi={identity.pi} activePlanId={execution.planId} highlightPlanId={execution.originalPlanId} triggerLabel={lm.race_plan_live_return_original()} /> : undefined} />
      </div>
      <section data-testid="pit-estimate-panel" className="min-w-0">
        <div className="space-y-2 p-3">
        {strategy?.persistence === "error" && <p role="alert" data-testid="strategy-persistence-error" className="text-status-danger">{m.strategy_persistence_error()}</p>}
        {activePlan && execution && snapshot && <LiveRacePlanPanel snapshot={snapshot} plan={activePlan} />}
        {snapshot && <LiveDamageSection damage={snapshot.damage} />}
        {snapshot && <StrategyEventList sessionId={snapshot.sessionId} testId="live-plan-events" itemTestId="live-plan-event" limit={8} />}
        {supportsStrategy && <PlanAdherence plan={activePlan} model={model} tires={tires} m={m} emptyMessage={planMismatch ? m.race_plan_mismatch() : m.race_plan_none_loaded()} />}
        </div>
      </section>
    </div>
  );
}

function ActiveStrategyBody({ plan, view, packetUnit, wears, healthAvailable, ...props }: PitEstimatePanelsProps & {
  plan: RacePlan | null;
  view: LiveTelemetryView | undefined;
  packetUnit: GameAdapter["telemetry"]["fuel"]["packetUnit"];
  wears: Wears;
  healthAvailable: boolean;
}) {
  if (!plan) return <PitEstimatePanels {...props} packetUnit={packetUnit} activePlan={null} model={null} />;
  return <MeasuredStrategyBody {...props} plan={plan} view={view} packetUnit={packetUnit} wears={wears} healthAvailable={healthAvailable} />;
}

function MeasuredStrategyBody({ plan, view, packetUnit, wears, healthAvailable, ...props }: PitEstimatePanelsProps & {
  plan: RacePlan;
  view: LiveTelemetryView | undefined;
  packetUnit: GameAdapter["telemetry"]["fuel"]["packetUnit"];
  wears: Wears;
  healthAvailable: boolean;
}) {
  const tireWear = liveTireWear(wears, healthAvailable);
  const { model, historyRecent, failed } = useStrategyAdherenceModel({
    plan,
    gameId: props.gameId,
    currentLap: props.identity.lap,
    view,
    strategy: props.strategy,
    fuelRemaining: planFuelRemaining(plan, plannerFuel(props.fuel), packetUnit),
    fuelUnit: plan.fuelUnit,
    fuelCapacity: planFuelCapacity(plan, props.fuel),
    tireWear,
  });
  return <PitEstimatePanels {...props} packetUnit={packetUnit} activePlan={plan} model={model} historyRecent={historyRecent} failed={failed} />;
}

function PitEstimateBody({ gameId, packet, view, pit, statusOnly, resolved }: PitEstimateProps & { gameId: GameId; resolved: ResolvedPitStrategy }) {
  const { m, analysisTelemetry } = useRaceStrategyHost();
  const { strategyRateText } = useStrategyFormat();
  const { strategy, receivedStrategy, receivedRevisionCurrent } = resolved;
  const adapter = getGame(gameId);
  const telemetryModel = adapter.telemetry;
  const analysis = analysisTelemetry ?? resolveAnalysisTelemetry(adapter);
  const wears = liveWears(view, packet);
  const healthAvailable = tireHealthAvailable(view, packet, wears, analysis);
  const fuel = liveFuel(view, packet, telemetryModel.fuel);
  const tireData = tireRows(wears, healthAvailable, analysis, strategy, pit,
    (wheel) => !receivedRevisionCurrent && receivedStrategy?.tires[wheel]?.source === "history");
  const dialogPit = dialogPitData(pit, receivedStrategy, receivedRevisionCurrent, fuel.available);
  const pitBadge = telemetryModel.pitStatus ? pitBadgeFor(livePitStatus(view, packet), m) : null;
  const identity = liveIdentity(view, packet, telemetryModel.lapNumberBase ?? 1);
  const { plan: activePlan, mismatch, snapshot } = useLiveRacePlan(gameId, identity, resolved.sessionId);
  const fuelRate = fuelRateText(fuel, strategy, pit, m, strategyRateText);
  const panelProps: PitEstimatePanelsProps = {
    gameId,
    sessionId: resolved.sessionId,
    historyDriverKey: resolved.historyDriverKey,
    identity,
    dialogPit,
    pitBadge,
    fuel,
    fuelRate,
    packetUnit: telemetryModel.fuel.packetUnit,
    tires: tireData,
    strategy,
    activePlan: null,
    model: null,
    snapshot,
    historyRecent: false,
    failed: false,
    planMismatch: mismatch,
    statusOnly,
    m,
  };
  return <ActiveStrategyBody {...panelProps} plan={activePlan} view={view} packetUnit={telemetryModel.fuel.packetUnit} wears={wears} healthAvailable={healthAvailable} />;
}
/** The live dashboard's fuel gauge, without race-plan or history chrome. */
export function PitFuelGauge({ gameId, view }: { gameId: GameId; view: LiveTelemetryView }) {
  const { m } = useRaceStrategyHost();
  const fuel = liveFuel(view, undefined, getGame(gameId).telemetry.fuel);
  return <FuelGauge fuel={fuel} m={m} />;
}

/** The live dashboard's tire health gauges, without race-plan or history chrome. */
export function PitTireGauges({ gameId, view, pit }: { gameId: GameId; view: LiveTelemetryView; pit: LivePitData | null }) {
  const { m, analysisTelemetry } = useRaceStrategyHost();
  const analysis = analysisTelemetry ?? resolveAnalysisTelemetry(getGame(gameId));
  const wears = liveWears(view, undefined);
  const healthAvailable = tireHealthAvailable(view, undefined, wears, analysis);
  const tires = tireRows(wears, healthAvailable, analysis, pit?.strategy ?? null, pit, () => false);
  return <TireHealthGauges tires={tires} m={m} />;
}


/**
 * PitEstimate — Displays server-computed fuel and tire estimates.
 * All computation happens server-side in PitTracker; this component just renders.
 */
export function PitEstimate({ packet, view, pit, statusOnly }: PitEstimateProps) {
  const resolved = usePitStrategy(packet, view, pit);
  if (!resolved.gameId) return null;
  return <PitEstimateBody gameId={resolved.gameId} packet={packet} view={view} pit={pit} statusOnly={statusOnly} resolved={resolved} />;
}

/** The live dashboard's race status card, read-only. */
export function LiveRaceStatus({ view, pit }: { view: LiveTelemetryView; pit: LivePitData | null }) {
  return <PitEstimate view={view} pit={pit} statusOnly />;
}
