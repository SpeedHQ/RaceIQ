import * as m from "@raceiq/client-platform/messages";
import { DotNumber } from "@raceiq/client-ui/dot-number";
import type { DriverPaceTrend } from "@raceiq/shared/racing/driver-profile/overview";
import { formatDate, formatNumber } from "./format";
import { ProfileCard } from "./ProfileCard";
import { WeeklyChart } from "./WeeklyChart";

function paceChange(pace: DriverPaceTrend) {
  if (pace.paceDirection === "unavailable" || pace.paceDeltaPct === null) return <span className="font-medium text-app-text-secondary">{m.driver_pace_not_comparable()}</span>;
  if (pace.paceDirection === "steady") return <span className="text-app-title font-semibold">{m.driver_holding_steady()}</span>;
  const percent = formatNumber(Math.abs(pace.paceDeltaPct), 1);
  return <DotNumber value={pace.paceDeltaPct < 0 ? m.driver_pace_faster({ percent }) : m.driver_pace_slower({ percent })} className="text-app-visualization-emphasis" />;
}

function cleanChange(delta: number): string {
  const points = formatNumber(Math.abs(delta) * 100);
  if (points === "0") return m.driver_change_none();
  return delta > 0 ? m.driver_change_up({ points }) : m.driver_change_down({ points });
}

function chartSummary({ weeks }: DriverPaceTrend): string {
  const driven = weeks.filter((week) => week.medianPacePct !== null);
  const latest = driven.at(-1);
  if (latest?.medianPacePct == null) return "";
  const last = { date: formatDate(latest.from), percent: formatNumber(latest.medianPacePct, 1) };
  return driven.length === 1 ? m.driver_pace_chart_summary_one(last) : m.driver_pace_chart_summary({ count: formatNumber(driven.length), ...last });
}

/** Without `pace` the card keeps its frame while the profile loads. */
export function PaceTrendCard({ pace }: { pace: DriverPaceTrend | null }) {
  return (
    <ProfileCard title={m.driver_pace_trend()} className="min-h-[300px] @min-[768px]/workspace:col-start-1 @min-[768px]/workspace:row-span-2 @min-[768px]/workspace:row-start-2">
      {pace && (
        <>
          <dl className="mt-2.5 mb-3 flex flex-wrap items-end justify-between gap-x-8 gap-y-2">
            <div>
              <dt className="text-app-detail text-app-text-muted">{m.driver_pace()}</dt>
              <dd className="mt-1 text-app-text">{paceChange(pace)}</dd>
            </div>
            <div>
              <dt className="text-app-detail text-app-text-muted">{m.driver_clean_rate()}</dt>
              <dd className="mt-1 text-app-heading font-semibold tabular-nums text-app-text">
                {pace.current.cleanRate === null ? "—" : `${formatNumber(pace.current.cleanRate * 100)}%`}
                {pace.cleanRateDelta !== null && <span className="ml-1.5 text-app-detail font-normal text-app-text-muted">{cleanChange(pace.cleanRateDelta)}</span>}
              </dd>
            </div>
          </dl>
          <WeeklyChart
            weeks={pace.weeks.map(({ from, medianPacePct }) => ({ from, value: medianPacePct }))}
            best="lowest"
            minRange={0.01}
            caption={m.driver_pace_chart_caption()}
            summary={chartSummary(pace)}
            empty={m.driver_pace_no_laps()}
          />
        </>
      )}
    </ProfileCard>
  );
}
