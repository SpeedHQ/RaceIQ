import type { GameId } from "@raceiq/shared/games/ids";
import { getGame } from "@raceiq/shared/games/registry";
import type { FuelDisplay } from "@raceiq/shared/games/telemetry";
import { resolveAnalysisTelemetry } from "@raceiq/shared/racing/analysis/telemetry-capabilities";
import type { LivePitData } from "@raceiq/shared/racing/live/types";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { severityColor } from "@raceiq/scene-3d/colors";
import { m } from "@raceiq/client-platform/messages";
import type { RaceStrategyMessages } from "@raceiq/race-strategy-core/contracts";
import type { AdherenceResource } from "@raceiq/race-strategy-core/contracts/strategy-adherence";
import { type LiveFuel, liveFuel, liveWears, tireHealthAvailable, tireRows } from "./live-strategy-state";
import { tirePace, type TirePace } from "./StrategyAdherence";
import type { TireReading } from "./StrategyTimelineVisuals";

function fuelSeverity(display: FuelDisplay): 0 | 1 | 3 {
  const critical = display.fillRatio === undefined ? display.amount < 5 : display.fillRatio < 0.2;
  if (critical) return 3;
  return (display.fillRatio === undefined ? display.amount < 15 : display.fillRatio < 0.4) ? 1 : 0;
}

export function FuelGauge({ fuel, adherence, m }: { fuel: LiveFuel; adherence?: AdherenceResource; m: RaceStrategyMessages }) {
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
