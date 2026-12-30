import { stintStats } from "@raceiq/analysis-core/racing/laps/stint-stats";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { useMemo } from "react";
import { PANEL_CLASS } from "./shared";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";
import { LapTimeChart } from "@raceiq/client-ui/lap-time-chart";

export function PacePanel({ laps, statLaps }: { laps: LapMeta[]; statLaps: LapMeta[] }) {
  const { meanS, sdS, degSlopeSPerLap } = useMemo(() => stintStats(statLaps), [statLaps]);
  const stats = [
    { label: m.review_mean(), value: meanS != null ? formatLapTime(meanS) : "—" },
    { label: m.review_lap_variation(), value: sdS != null ? `±${sdS.toFixed(3)} s` : "—" },
    { label: m.review_degradation(), value: degSlopeSPerLap != null ? `${degSlopeSPerLap >= 0 ? "+" : ""}${degSlopeSPerLap.toFixed(3)} s/lap` : "—" },
  ];
  return (
    <section aria-label={m.recap_pace()} className={PANEL_CLASS}>
      <div className="relative -mx-2 h-64 [&_h2]:text-app-heading [&_h2]:font-medium [&_h2]:tracking-normal [&_h2]:text-app-text [&_h2]:normal-case">
        <div className="absolute inset-0 [&>div]:border-b-0 [&>div>div:first-child]:border-b-0">
          <LapTimeChart sessionLaps={laps} />
        </div>
      </div>
      <dl className="flex flex-wrap gap-x-5 gap-y-1 border-t border-app-border pt-3">
        {stats.map((stat) => (
          <div key={stat.label} className="flex items-baseline gap-1.5">
            <dt className="text-app-compact text-app-text-muted">{stat.label}</dt>
            <dd className="font-mono text-app-detail tabular-nums text-app-text">{stat.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
