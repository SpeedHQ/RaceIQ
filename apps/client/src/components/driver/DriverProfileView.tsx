import * as m from "@raceiq/client-platform/messages";
import type { DriverProfileOverview } from "@raceiq/shared/racing/driver-profile/overview";
import { AiSummaryCard, type DriverAiSummaryState } from "./AiSummaryCard";
import { CareerRecord } from "./CareerRecord";
import { DriverDetails, type DriverDetailsState } from "./DriverDetails";
import { FaultsCard } from "./FaultsCard";
import { FocusCards } from "./FocusCards";
import { PaceTrendCard } from "./PaceTrendCard";
import { SectionError } from "./SectionError";
import { type DriverBackfillState, StyleFingerprintCard } from "./StyleFingerprintCard";

export interface DriverProfileViewProps {
  overview: DriverProfileOverview | null;
  overviewFailed: boolean;
  onRetryOverview: () => void;
  formatDistance: (meters: number) => string;
  backfill: DriverBackfillState;
  ai: DriverAiSummaryState;
  details: DriverDetailsState;
}

function emptyNotice({ career, pace, coverage }: DriverProfileOverview): string | null {
  if (career.laps === 0) return m.driver_empty_no_laps();
  if (coverage.eligibleLaps === 0 && pace.current.paceLaps === 0 && pace.previous.paceLaps === 0) return m.driver_empty_no_recent_laps();
  return null;
}

export function DriverProfileView({ overview, overviewFailed, onRetryOverview, formatDistance, backfill, ai, details }: DriverProfileViewProps) {
  const notice = overview && emptyNotice(overview);
  return (
    <div className="min-w-0 space-y-3">
      {!overview &&
        (overviewFailed ? (
          <SectionError message={m.driver_overview_failed()} onRetry={onRetryOverview} />
        ) : (
          <p role="status" className="rounded-lg bg-app-surface p-8 text-center text-sm text-app-text-muted ring-1 ring-app-border">
            {m.driver_loading_measured_profile()}
          </p>
        ))}
      {overview && (
        <>
          <CareerRecord career={overview.career} formatDistance={formatDistance} />
          {notice && <p className="rounded-xl border border-app-border bg-app-surface p-4 text-sm text-app-text">{notice}</p>}
          <div className="grid items-start gap-3 @5xl/workspace:grid-cols-2">
            <StyleFingerprintCard overview={overview} backfill={backfill} />
            <div className="min-w-0 space-y-3">
              <FocusCards overview={overview} />
              <FaultsCard overview={overview} advice={ai.plan?.advice} />
            </div>
          </div>
        </>
      )}
      <div className={`grid gap-3 ${overview ? "@5xl/workspace:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]" : ""}`}>
        {overview && <PaceTrendCard pace={overview.pace} />}
        <AiSummaryCard {...ai} />
      </div>
      <DriverDetails {...details} />
    </div>
  );
}
