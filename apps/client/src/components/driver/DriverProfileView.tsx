import * as m from "@raceiq/client-platform/messages";
import type { DriverProfileOverview, DriverTraitId } from "@raceiq/shared/racing/driver-profile/overview";
import { PILL } from "../chats/styles";
import { AiSummaryCard, type DriverAiSummaryState } from "./AiSummaryCard";
import { CareerRecord } from "./CareerRecord";
import { CoachingPage } from "./CoachingPage";
import { DriverDetails, type DriverDetailsState } from "./DriverDetails";
import { PaceTrendCard } from "./PaceTrendCard";
import { SectionError } from "./SectionError";
import { type DriverBackfillState, StyleFingerprintCard } from "./StyleFingerprintCard";

export interface DriverProfileViewProps {
  gameName: string;
  gameRoute: string;
  overview: DriverProfileOverview | null;
  overviewFailed: boolean;
  onRetryOverview: () => void;
  /** Null until the profile has loaded. */
  chosen: DriverTraitId | null;
  onChoose: (id: DriverTraitId) => void;
  onOpenLaps: () => void;
  formatDistance: (meters: number) => string;
  backfill: DriverBackfillState;
  ai: DriverAiSummaryState;
  details: DriverDetailsState;
}

const COLUMNS =
  "@min-[768px]/workspace:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)] @min-[768px]/workspace:grid-rows-[auto_1fr_auto] @min-[1100px]/workspace:grid-cols-[minmax(0,1fr)_minmax(0,1.9fr)]";

export function DriverProfileView({ gameName, gameRoute, overview, overviewFailed, onRetryOverview, chosen, onChoose, onOpenLaps, formatDistance, backfill, ai, details }: DriverProfileViewProps) {
  const failed = !overview && overviewFailed;
  return (
    <div className="flex min-h-[100cqh] min-w-0 flex-col p-7 text-app-subtext text-app-text @max-[767px]/workspace:px-3.5 @max-[767px]/workspace:py-[18px]">
      <header className="mb-5 flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <h1 className="text-logbook-heading leading-[1.35] font-semibold tracking-logbook-heading">{m.driver_profile_title()}</h1>
          {overview ? <CareerRecord career={overview.career} formatDistance={formatDistance} /> : <p aria-hidden="true">&nbsp;</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={PILL} onClick={onOpenLaps}>{m.driver_all_game_laps({ gameName })}</button>
          <button type="button" className={PILL} aria-haspopup="dialog" onClick={() => details.onOpenChange(true)}>{m.driver_details()}</button>
        </div>
      </header>
      {failed ? (
        <div className="space-y-3.5">
          <SectionError message={m.driver_overview_failed()} onRetry={onRetryOverview} />
          <AiSummaryCard {...ai} />
        </div>
      ) : (
        <div className={`grid flex-1 grid-cols-[minmax(0,1fr)] gap-3.5 ${COLUMNS}`}>
          <StyleFingerprintCard overview={overview} chosen={chosen} onChoose={onChoose} backfill={backfill} />
          <CoachingPage traits={overview?.traits ?? null} chosen={chosen} gameName={gameName} gameRoute={gameRoute} />
          <PaceTrendCard pace={overview?.pace ?? null} />
          <AiSummaryCard {...ai} />
        </div>
      )}
      <DriverDetails {...details} overview={overview} />
    </div>
  );
}
