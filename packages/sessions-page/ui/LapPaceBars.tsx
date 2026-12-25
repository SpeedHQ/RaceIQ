import { isPaceLap } from "@raceiq/shared/racing/lap-classification";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { useSessionsPageHost } from "./host";

const MAX_BARS = 60;
const MIN_HEIGHT = 14;

function barPace(lap: LapMeta, slowerPercent: number): string | undefined {
  if (!lap.isValid) return "invalid";
  if (!isPaceLap(lap.classification)) return "none";
  if (slowerPercent <= 0) return "best";
  if (slowerPercent < 0.35) return "1";
  if (slowerPercent < 0.8) return "2";
  return slowerPercent < 1.4 ? "3" : undefined;
}

/** One bar per lap in driving order; taller and brighter is closer to the best lap. */
export function LapPaceBars({ laps, best, selectedLaps }: { laps: readonly LapMeta[]; best: number | null; selectedLaps: ReadonlySet<number> }) {
  const { formatLapTime } = useSessionsPageHost();
  if (laps.length === 0) return null;
  return (
    <div aria-hidden="true" className="ses-spark">
      {laps.slice(-MAX_BARS).map((lap) => {
        const slowerPercent = best && lap.lapTime > 0 ? Math.max(0, (lap.lapTime / best - 1) * 100) : Infinity;
        return <i key={lap.id} data-pace={barPace(lap, slowerPercent)} data-selected={selectedLaps.has(lap.id) ? "" : undefined} title={`${lap.lapNumber}, ${lap.lapTime > 0 ? formatLapTime(lap.lapTime) : "–"}`} style={{ height: `${Math.max(MIN_HEIGHT, 100 - slowerPercent * 24)}%` }} />;
      })}
    </div>
  );
}
