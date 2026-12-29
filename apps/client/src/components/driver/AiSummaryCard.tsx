import * as m from "@raceiq/client-platform/messages";
import type { parseStoredDriverProfileSummary } from "@raceiq/shared/integrations/ai/driver-profile-summary";
import type { DriverProfileState } from "../../hooks/driver-profile";
import { PILL } from "../chats/styles";
import { formatDate } from "./format";
import { ProfileCard } from "./ProfileCard";
import { runStatusLabel } from "./run-status";
import { SectionError } from "./SectionError";
import { SizeOf } from "./SizeOf";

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
  refreshing: boolean;
  canRefresh: boolean;
  onRefresh: () => void;
}

function RefreshButton({ refreshing, canRefresh, onRefresh }: Pick<DriverAiSummaryState, "refreshing" | "canRefresh" | "onRefresh">) {
  const idle = m.driver_refresh_ai_summary();
  const busy = m.driver_refreshing_ellipsis();
  return (
    <button type="button" className={`${PILL} disabled:cursor-default disabled:text-app-text-muted disabled:hover:bg-app-selected`} onClick={onRefresh} disabled={!canRefresh}>
      <span className="grid text-center">
        <span className="[grid-area:1/1]">{refreshing ? busy : idle}</span>
        <SizeOf texts={[idle, busy]} />
      </span>
    </button>
  );
}

export function AiSummaryCard({ plan, grounded, planDate, state, reason, runError, loadFailed, onRetry, ...refresh }: DriverAiSummaryState) {
  return (
    <ProfileCard
      title={m.driver_ai_summary()}
      tone="written"
      className="@min-[768px]/workspace:col-start-2 @min-[768px]/workspace:row-start-3"
      aside={
        <div className="ml-auto flex flex-wrap items-center gap-3">
          {state && <span className="text-app-detail text-app-text-muted">{runStatusLabel(state)}</span>}
          <RefreshButton {...refresh} />
        </div>
      }
    >
      <p className="text-app-detail text-app-text-muted">
        {plan && !grounded ? m.driver_latest_30_laps() : m.driver_last_90_days()}
        {plan && planDate && ` · ${m.driver_run_date({ date: formatDate(planDate) })}`}
      </p>
      <div className="mt-3 space-y-2">
        {loadFailed && <SectionError message={m.driver_ai_load_failed()} onRetry={onRetry} />}
        {runError && <SectionError message={runError} />}
        {plan && !grounded && <p className="text-app-detail text-app-text-secondary">{m.driver_ai_out_of_date()}</p>}
        {plan && (
          <>
            <p className="text-app-title font-semibold text-app-text">{plan.headline}</p>
            <p className="text-app-text-secondary">{plan.summary}</p>
          </>
        )}
        {(!plan || state === "not-configured") && <p className="text-app-text-muted">{reason ?? m.driver_auto_refresh_explanation()}</p>}
      </div>
    </ProfileCard>
  );
}
