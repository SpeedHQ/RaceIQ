import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { useSessionsPageHost } from "./host";

const MAX_BARS = 60;
const PACE_CLASSES: readonly (readonly [maxSlowerPercent: number, className: string])[] = [
  [0, "bg-(--lap-pace-best)"],
  [0.6, "bg-app-accent"],
  [1.2, "bg-app-accent/60"],
  [2, "bg-app-accent/40"],
  [Infinity, "bg-app-accent/20"],
];

function barStyle(lap: LapMeta, best: number | null): { height: number; className: string } {
  if (!lap.isValid || lap.lapTime <= 0) return { height: 35, className: "bg-status-danger/40" };
  if (!best) return { height: 60, className: "bg-app-accent/40" };
  const slowerPercent = Math.max(0, (lap.lapTime / best - 1) * 100);
  return { height: Math.max(35, 100 - slowerPercent * 15), className: PACE_CLASSES.find(([max]) => slowerPercent <= max)![1] };
}

/** One bar per lap in driving order; taller and brighter is closer to the best lap. */
export function LapPaceBars({ laps, best, className = "h-8" }: { laps: readonly LapMeta[]; best: number | null; className?: string }) {
  const { formatLapTime } = useSessionsPageHost();
  if (laps.length === 0) return null;
  return (
    <div aria-hidden="true" className={`flex min-w-0 items-end gap-0.5 ${className}`}>
      {laps.slice(-MAX_BARS).map((lap) => {
        const { height, className: pace } = barStyle(lap, best);
        return <span key={lap.id} title={`${lap.lapNumber} · ${lap.lapTime > 0 ? formatLapTime(lap.lapTime) : "—"}`} className={`min-w-0.5 max-w-2.5 flex-1 rounded-t-xs ${pace}`} style={{ height: `${height}%` }} />;
      })}
    </div>
  );
}
