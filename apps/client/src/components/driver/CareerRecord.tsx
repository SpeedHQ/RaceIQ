import * as m from "@raceiq/client-platform/messages";
import type { DriverProfileCareer } from "@raceiq/shared/racing/driver-profile/overview";
import { formatNumber } from "./format";

function formatDuration(seconds: number): string {
  const totalMinutes = Math.round(seconds / 60);
  return m.driver_duration({ hours: formatNumber(Math.floor(totalMinutes / 60)), minutes: formatNumber(totalMinutes % 60) });
}

export function CareerRecord({ career, formatDistance }: { career: DriverProfileCareer; formatDistance: (meters: number) => string }) {
  const totals = [
    [m.driver_career_laps(), formatNumber(career.laps)],
    [m.driver_career_distance(), career.distanceMeters === null ? m.driver_unavailable() : formatDistance(career.distanceMeters)],
    [m.driver_career_wheel_time(), formatDuration(career.drivenSeconds)],
    [m.driver_career_circuits(), formatNumber(career.circuits)],
  ];
  return (
    <section aria-label={m.driver_career_record()} className="rounded-xl border border-app-border bg-app-surface px-4 py-3">
      <dl className="flex flex-wrap items-baseline gap-x-6 gap-y-2">
        {totals.map(([label, value]) => (
          <div key={label} className="flex flex-row-reverse items-baseline gap-1.5">
            <dt className="text-xs text-app-text-muted">{label}</dt>
            <dd className="text-base font-semibold tabular-nums text-app-text">{value}</dd>
          </div>
        ))}
      </dl>
      {career.distanceMeters !== null && career.distanceLaps < career.laps && (
        <p className="mt-2 text-xs text-app-text-muted">{m.driver_partial_distance({ count: formatNumber(career.distanceLaps), total: formatNumber(career.laps) })}</p>
      )}
      {career.pendingSessions > 0 && <p className="mt-2 text-xs text-app-text-muted">{m.driver_still_updating({ count: formatNumber(career.pendingSessions) })}</p>}
    </section>
  );
}
