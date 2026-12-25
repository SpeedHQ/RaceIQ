import * as m from "@raceiq/client-platform/messages";
import type { DriverPaceTrend } from "@raceiq/shared/racing/driver-profile/overview";
import { formatDate, formatNumber } from "./format";
import { ProfileCard } from "./ProfileCard";

const WIDTH = 580;
const HEIGHT = 120;
const PADDING = 8;

function WeeklyChart({ weeks }: { weeks: DriverPaceTrend["weeks"] }) {
  const values = weeks.flatMap((week) => (week.medianPacePct === null ? [] : [week.medianPacePct]));
  const min = Math.min(...values);
  const range = Math.max(Math.max(...values) - min, 0.01);
  const points = weeks.flatMap((week, index) =>
    week.medianPacePct === null
      ? []
      : [{ from: week.from, x: PADDING + (index / Math.max(weeks.length - 1, 1)) * (WIDTH - 2 * PADDING), y: PADDING + ((week.medianPacePct - min) / range) * (HEIGHT - 2 * PADDING) }],
  );
  return (
    <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} className="h-auto w-full" aria-hidden="true">
      <polyline points={points.map((point) => `${point.x},${point.y}`).join(" ")} className="fill-none stroke-app-accent stroke-2" />
      {points.map((point) => (
        <circle key={point.from} cx={point.x} cy={point.y} r="3.5" className="fill-app-accent" />
      ))}
    </svg>
  );
}

function paceChange(pace: DriverPaceTrend): string {
  if (pace.paceDirection === "unavailable" || pace.paceDeltaPct === null) return m.driver_pace_not_comparable();
  const percent = formatNumber(Math.abs(pace.paceDeltaPct), 1);
  if (pace.paceDirection === "steady") return m.driver_holding_steady();
  return pace.paceDeltaPct < 0 ? m.driver_pace_faster({ percent }) : m.driver_pace_slower({ percent });
}

function cleanChange(delta: number): string {
  const points = formatNumber(Math.abs(delta) * 100);
  if (points === "0") return m.driver_change_none();
  return delta > 0 ? m.driver_change_up({ points }) : m.driver_change_down({ points });
}

export function PaceTrendCard({ pace }: { pace: DriverPaceTrend }) {
  const weeks = pace.weeks.filter((week) => week.medianPacePct !== null);
  const latest = weeks.at(-1);
  return (
    <ProfileCard title={m.driver_pace_trend()}>
      {latest?.medianPacePct == null ? (
        <p className="mt-3 text-sm text-app-text-muted">{m.driver_pace_no_laps()}</p>
      ) : (
        <div className="mt-3">
          <WeeklyChart weeks={pace.weeks} />
          <p className="sr-only">{m.driver_pace_chart_summary({ count: formatNumber(weeks.length), date: formatDate(latest.from), percent: formatNumber(latest.medianPacePct, 1) })}</p>
          <p className="mt-1 text-xs text-app-text-muted">{m.driver_pace_chart_caption()}</p>
        </div>
      )}
      <dl className="mt-3 flex flex-wrap gap-x-8 gap-y-2">
        <div>
          <dt className="text-xs text-app-text-muted">{m.driver_pace()}</dt>
          <dd className="text-sm font-semibold text-app-text">{paceChange(pace)}</dd>
        </div>
        <div>
          <dt className="text-xs text-app-text-muted">{m.driver_clean_rate()}</dt>
          <dd className="text-sm font-semibold text-app-text">
            {pace.current.cleanRate === null ? m.driver_unavailable() : `${formatNumber(pace.current.cleanRate * 100)}%`}
            {pace.cleanRateDelta !== null && <span className="ml-2 text-xs font-normal text-app-text-muted">{cleanChange(pace.cleanRateDelta)}</span>}
          </dd>
        </div>
      </dl>
    </ProfileCard>
  );
}
