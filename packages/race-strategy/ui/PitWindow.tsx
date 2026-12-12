import { useRaceStrategyHost } from "./host";
import type { RaceStrategyMessages } from "../contracts";
import type { LivePitData } from "@raceiq/shared/racing/live/types";

interface PitWindowProps {
  pit: LivePitData | null;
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

export function PitWindow({ pit }: PitWindowProps) {
  const { m } = useRaceStrategyHost();

  const pitIn = validLaps(pit?.pitInLaps);
  const fuelLaps = validLaps(pit?.fuelLapsRemaining);

  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-baseline gap-1.5">
        <span className={`text-3xl font-mono font-black tabular-nums leading-none ${urgencyColor(pitIn)}`}>{pitIn != null ? `~${pitIn.toFixed(1)}` : "—"}</span>
        <span className="text-xs text-app-text-muted">{m.pitwindow_laps()}</span>
      </div>
      <p className="mt-1 text-xs text-app-text-muted">
        {limiterText(pit, pitIn != null, m)}
      </p>
      {fuelLaps != null && <p className="text-xs text-app-text-muted">{m.pit_timeline_laps_remaining({ laps: fuelLaps.toFixed(1) })}</p>}
    </div>
  );
}
