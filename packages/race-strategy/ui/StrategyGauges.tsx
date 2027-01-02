import type { GameId } from "@raceiq/shared/games/ids";
import { getGame } from "@raceiq/shared/games/registry";
import { resolveAnalysisTelemetry } from "@raceiq/shared/racing/analysis/telemetry-capabilities";
import type { LivePitData } from "@raceiq/shared/racing/live/types";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { severityColor } from "@raceiq/scene-3d/colors";
import { m } from "@raceiq/client-platform/messages";
import type { RaceStrategyMessages } from "@raceiq/race-strategy-core/contracts";
import type { AdherenceResource } from "@raceiq/race-strategy-core/contracts/strategy-adherence";
import { liveFuel, liveWears, tireHealthAvailable, tireRows } from "./live-strategy-state";
import { tirePace, type TirePace } from "./StrategyAdherence";
import type { TireReading } from "./StrategyTimelineVisuals";

interface FuelReading {
  available: boolean;
  display: { amount: number; unit: "L" | "gal" | "%"; fillRatio?: number };
}

const LOW_FUEL = { L: { critical: 5, low: 15 }, "%": { critical: 5, low: 15 }, gal: { critical: 1.3, low: 4 } } as const;

function fuelSeverity({ amount, unit, fillRatio }: FuelReading["display"]): 0 | 1 | 3 {
  const { critical, low } = LOW_FUEL[unit];
  if (fillRatio === undefined ? amount < critical : fillRatio < 0.2) return 3;
  return (fillRatio === undefined ? amount < low : fillRatio < 0.4) ? 1 : 0;
}

function fuelAmountText({ available, display }: FuelReading): string {
  return available ? display.amount.toFixed(display.unit === "%" ? 0 : 1) : "—";
}

/** The amount is sized in em: the font size of `className` must fit its box. */
export function FuelGauge({ fuel, adherence, m, className = "size-24 text-base" }: { fuel: FuelReading; adherence?: AdherenceResource; m: RaceStrategyMessages; className?: string }) {
  const available = fuel.available;
  const fillPct = available && fuel.display.fillRatio != null ? Math.max(0, Math.min(100, fuel.display.fillRatio * 100)) : null;
  const color = available ? severityColor(fuelSeverity(fuel.display)) : "var(--app-text-dim)";
  const radius = 19;
  const circumference = 2 * Math.PI * radius;
  const amount = fuelAmountText(fuel);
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
  return <div role="img" aria-label={label} title={paceLabel ?? undefined} data-pace={pace} className={`relative shrink-0 ${className}`}>
    <svg aria-hidden="true" viewBox="0 0 48 48" className="size-full">
      <circle cx="24" cy="24" r={radius} fill="none" stroke="var(--app-surface-alt)" strokeWidth="4" />
      {fillPct != null && <circle cx="24" cy="24" r={radius} fill="none" stroke={color} strokeWidth="4" strokeLinecap="round" strokeDasharray={circumference} strokeDashoffset={circumference * (1 - fillPct / 100)} transform="rotate(-90 24 24)" />}
      {paceFill && <circle cx="24" cy="24" r="11.5" fill={paceFill} fillOpacity={pace === "fast" ? 0.26 : 0.18} />}
      <circle cx="24" cy="24" r={paceRadius} fill="none" stroke="var(--app-surface-alt)" strokeWidth="2.5" strokeDasharray={`${paceVisible} ${paceGap}`} transform="rotate(135 24 24)" />
      {observedLength > 0 && <circle cx="24" cy="24" r={paceRadius} fill="none" stroke={paceColor} strokeWidth="2.5" strokeLinecap="round" strokeDasharray={`${observedLength} ${paceCircumference}`} transform="rotate(135 24 24)" />}
      {hasThreshold && <line x1="24" y1="6.5" x2="24" y2="14.5" stroke="var(--app-text)" strokeWidth="1.5" strokeLinecap="round" />}
    </svg>
    <span className="absolute inset-0 flex items-center justify-center font-mono text-[1.125em] font-bold tabular-nums" style={{ color }}>
      {amount}
    </span>
  </div>;
}

function withUnit(text: string, unit: FuelReading["display"]["unit"]): string {
  return unit === "%" ? `${text}%` : `${text} ${unit}`;
}

function FuelFigure({ term, value, color }: { term: string; value: string; color?: string }) {
  return <div className="flex min-w-0 items-baseline justify-between gap-[0.5em]">
    <dt className="min-w-0 truncate text-[0.85em] text-app-text-secondary">{term}</dt>
    <dd className="shrink-0 text-[1.1em] font-semibold tabular-nums" style={color ? { color } : undefined}>{value}</dd>
  </div>;
}

/** Fuel gauge beside the amount, use per lap and laps left. 14em wide and 6em high, so the parent's font size scales all of it. */
export function FuelReadout({ fuel, perLap, lapsLeft, lapsColor }: { fuel: FuelReading; perLap: number | null | undefined; lapsLeft: number | null | undefined; lapsColor?: string }) {
  const { unit } = fuel.display;
  return <div className="flex w-[14em] max-w-full items-center gap-[0.8em] text-left">
    <FuelGauge fuel={fuel} m={m} className="size-[6em]" />
    <dl className="flex min-w-0 flex-1 flex-col gap-[0.35em] leading-[1.2]">
      <FuelFigure term={m.label_fuel()} value={fuel.available ? withUnit(fuelAmountText(fuel), unit) : "—"} />
      <FuelFigure term={m.streaming_fuel_per_lap()} value={perLap == null ? "—" : withUnit(perLap.toFixed(2), unit)} />
      <FuelFigure term={m.streaming_fuel_laps_left()} value={lapsLeft == null ? "—" : lapsLeft.toFixed(1)} color={lapsColor} />
    </dl>
  </div>;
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

export function TireHealthGauges({ tires, m, adherence, unavailableText = m.strategy_unavailable() }: { tires: TireReading[]; m: RaceStrategyMessages; adherence?: readonly AdherenceResource[]; unavailableText?: string }) {
  const allUnavailable = tires.every((tire) => tire.health === null);
  return <div className="min-w-0 space-y-1.5">
    <div className="flex items-baseline justify-between gap-2">
      <p className="text-xs font-semibold text-app-text-muted">{m.label_tires()}</p>
      {allUnavailable && <p className="text-xs text-app-text-muted">{unavailableText}</p>}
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

/** The live dashboard's fuel gauge, without race-plan or history chrome. */
export function PitFuelGauge({ gameId, view }: { gameId: GameId; view: LiveTelemetryView }) {
  const fuel = liveFuel(view, undefined, getGame(gameId).telemetry.fuel);
  return <FuelGauge fuel={fuel} m={m} />;
}

/** The live dashboard's tire health gauges, without race-plan or history chrome. */
export function PitTireGauges({ gameId, view, pit }: { gameId: GameId; view: LiveTelemetryView; pit: LivePitData | null }) {
  const analysis = resolveAnalysisTelemetry(getGame(gameId));
  const wears = liveWears(view, undefined);
  const healthAvailable = tireHealthAvailable(view, undefined, wears, analysis);
  const tires = tireRows(wears, healthAvailable, analysis, pit?.strategy ?? null, pit, () => false);
  return <TireHealthGauges tires={tires} m={m} />;
}
