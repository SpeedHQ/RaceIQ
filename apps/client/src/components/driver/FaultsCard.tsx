import * as m from "@raceiq/client-platform/messages";
import type { DriverProfileOverview } from "@raceiq/shared/racing/driver-profile/overview";
import type { DriverStoredSummary } from "./AiSummaryCard";
import { detectorLabel } from "./detector-labels";
import { formatNumber } from "./format";
import { ProfileCard } from "./ProfileCard";

export function FaultsCard({ overview, advice }: { overview: DriverProfileOverview; advice?: DriverStoredSummary["advice"] }) {
  return (
    <ProfileCard title={m.driver_what_to_work_on()}>
      {overview.faults.length === 0 ? (
        <p className="mt-3 text-sm text-app-text-muted">{overview.coverage.currentAnalysedLaps === 0 ? m.driver_faults_not_analysed() : m.driver_faults_none()}</p>
      ) : (
        <ol className="mt-2 divide-y divide-app-border text-sm text-app-text">
          {overview.faults.map((fault) => {
            const action = advice?.find((item) => item.faultId === fault.id)?.action;
            return (
            <li key={fault.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2">
              <span>{detectorLabel(fault.id)}</span>
              <span className="text-xs tabular-nums text-app-text-muted">
                <span>{m.driver_fault_laps({ affected: formatNumber(fault.lapsAffected), total: formatNumber(fault.lapsChecked) })}</span>
                {fault.medianTimeLossS !== null && <span> · {m.driver_fault_time_lost({ seconds: formatNumber(fault.medianTimeLossS, 2) })}</span>}
              </span>
              {action && (
                <p className="basis-full text-xs text-app-text-muted">
                  <span className="mr-2 rounded-full bg-app-surface-alt px-2 py-0.5 text-app-caption">{m.driver_ai_suggestion()}</span>
                  {action}
                </p>
              )}
            </li>
            );
          })}
        </ol>
      )}
    </ProfileCard>
  );
}
