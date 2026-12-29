import * as m from "@raceiq/client-platform/messages";
import type { parseStoredDriverProfileSummary } from "@raceiq/shared/integrations/ai/driver-profile-summary";
import type { DriverProfileState } from "../../hooks/driver-profile";
import { formatDate } from "./format";
import { ProfileCard } from "./ProfileCard";
import { runStatusLabel } from "./run-status";
import { SectionError } from "./SectionError";

export type DriverStoredSummary = Extract<ReturnType<typeof parseStoredDriverProfileSummary>, { success: true }>["data"];

export interface DriverAiSummaryState {
  plan: DriverStoredSummary | null;
  grounded: boolean;
  planDate: string | null;
  state?: DriverProfileState;
  reason?: string;
  runError: string | null;
  loadFailed: boolean;
  onRetry: () => void;
}

export function AiSummaryCard({ plan, grounded, planDate, state, reason, runError, loadFailed, onRetry }: DriverAiSummaryState) {
  return (
    <ProfileCard title={m.driver_ai_summary()} aside={state && <span className="rounded-full bg-app-surface-alt px-2 py-1 text-app-caption text-app-text-muted">{runStatusLabel(state)}</span>}>
      <p className="mt-1 text-xs text-app-text-muted">
        {plan && !grounded ? m.driver_latest_30_laps() : m.driver_last_90_days()}
        {plan && planDate && ` · ${m.driver_run_date({ date: formatDate(planDate) })}`}
      </p>
      <div className="mt-3 space-y-2">
        {loadFailed && <SectionError message={m.driver_ai_load_failed()} onRetry={onRetry} />}
        {runError && <SectionError message={runError} />}
        {plan && !grounded && <p className="text-xs text-severity-caution">{m.driver_ai_out_of_date()}</p>}
        {plan ? (
          <>
            <p className="text-sm font-semibold text-app-text">{plan.headline}</p>
            <p className="text-sm text-app-text-muted">{plan.summary}</p>
          </>
        ) : (
          <p className="text-sm text-app-text-muted">{reason ?? m.driver_auto_refresh_explanation()}</p>
        )}
      </div>
    </ProfileCard>
  );
}
