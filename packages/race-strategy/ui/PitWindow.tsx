import { useRaceStrategyHost } from "./host";
import type { RaceStrategyMessages } from "@raceiq/race-strategy-core/contracts";
import type { LivePitData } from "@raceiq/shared/racing/live/types";

interface PitWindowProps {
  pit: LivePitData | null;
  showCountdown?: boolean;
}

/**
 * PitWindow — Pit stop laps remaining + limited by indicator.
 * Pure component; all estimates are already normalized to laps.
 */
function validLaps(value: number | null | undefined): number | null {
  return value != null && Number.isFinite(value) && value >= 0 ? value : null;
}

function urgencyColor(pitIn: number | null): string {
  if (pitIn == null) return "text-app-text-muted";
  if (pitIn <= 3) return "text-(--severity-critical)";
  return pitIn <= 6 ? "text-(--severity-caution)" : "text-(--severity-nominal)";
}

function noLimiterText(limiter: LivePitData["limitedBy"] | undefined, hasCountdown: boolean, m: RaceStrategyMessages): string {
  return limiter === null && hasCountdown ? m.strategy_no_limiter() : m.pit_timeline_projection_unavailable();
}

function limiterText(pit: LivePitData | null, hasCountdown: boolean, m: RaceStrategyMessages): string {
  const limiter = pit?.limitedBy;
  if (limiter === "fuel") return m.strategy_limited_fuel();
  return limiter === "tires" ? m.strategy_limited_tires() : noLimiterText(limiter, hasCountdown, m);
}

export function PitWindow({ pit, showCountdown = true }: PitWindowProps) {
  const { m } = useRaceStrategyHost();

  const pitIn = validLaps(pit?.pitInLaps);
  const fuelLaps = validLaps(pit?.fuelLapsRemaining);
  const limiterColor = pit?.limitedBy === "fuel" ? "var(--status-warning)" : pit?.limitedBy === "tires" ? "var(--status-info)" : "var(--app-text-dim)";
  const showFuelLaps = fuelLaps != null && pit?.limitedBy !== "fuel" && (pitIn == null || Math.abs(fuelLaps - pitIn) >= 0.05);

  return (
    <div className="flex min-w-0 flex-col items-center gap-1.5 text-center">
      {showCountdown && <div className="flex flex-wrap items-baseline justify-center gap-1.5">
        {pitIn != null && <span className="text-base font-medium text-app-text-muted">{m.pitwindow_in()}</span>}
        <span className={`text-5xl font-mono font-black tabular-nums leading-none ${urgencyColor(pitIn)}`}>{pitIn != null ? pitIn.toFixed(1) : "—"}</span>
        <span className="text-base font-medium text-app-text-muted">{m.pitwindow_laps()}</span>
      </div>}
      <p className="inline-flex items-center gap-1.5 rounded-full border border-app-border px-2.5 py-0.5 text-sm font-medium text-app-text-secondary">
        <span aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{ background: limiterColor }} />
        {limiterText(pit, pitIn != null, m)}
      </p>
      {showFuelLaps && <p className="text-base text-app-text-muted">{m.pit_timeline_laps_remaining({ laps: fuelLaps.toFixed(1) })}</p>}
    </div>
  );
}
