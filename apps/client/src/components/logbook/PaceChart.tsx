import type { LogbookVisit } from "@raceiq/shared/racing/laps/logbook";
import { m } from "@raceiq/client-platform/messages";
import { paceGeometry, paceSeries } from "./derive";

const WIDTH = 460;
const HEIGHT = 110;

/** Every lap of the given visits in driving order, faster laps lower. `visits` must be newest first. */
export function PaceChart({ visits }: { visits: readonly LogbookVisit[] }) {
  const { points, cuts, best } = paceGeometry(paceSeries(visits), WIDTH, HEIGHT);
  return (
    <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={m.logbook_pace_chart_label()} className="block" style={{ width: "100%", height: "auto", maxHeight: HEIGHT }}>
      {cuts.map((x) => (
        <path key={x} d={`M${x} 0V${HEIGHT}`} stroke="var(--app-border-input)" strokeDasharray="3 3" />
      ))}
      {points.length > 1 ? (
        <polyline points={points.map(({ x, y }) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ")} fill="none" stroke="var(--logbook-line)" strokeWidth={1.5} />
      ) : (
        !best && <circle cx={points[0].x} cy={points[0].y} r={3} fill="var(--logbook-line)" />
      )}
      {best && <circle data-best-lap cx={best.x} cy={best.y} r={4.5} fill="var(--app-accent)" />}
    </svg>
  );
}
