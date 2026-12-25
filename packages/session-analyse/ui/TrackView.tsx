import { useNavigate, useSearch } from "@tanstack/react-router";
import type { TuneReviewTrackTab } from "@raceiq/shared/racing/tuning/review-tab";
import { useSessionAnalyseHost } from "./host";
import { useSessionLineSpread } from "./queries";
import type { LapReview } from "./useLapReview";

export function TrackView({ review, sessionId, experimentId = null }: { review: LapReview; sessionId?: number; experimentId?: number | null }) {
  const { TrackFocusView } = useSessionAnalyseHost();
  const navigate = useNavigate();
  const tab = (useSearch({ strict: false }) as { tab?: TuneReviewTrackTab }).tab ?? "consistency";
  const { gameId, aligned, displayedLapIds, focusLap, primaryLapId, selectionInvalid } = review;
  const sessionSpread = useSessionLineSpread(sessionId ?? null, selectionInvalid ? [] : displayedLapIds, sessionId != null && tab === "consistency");
  return (
    <TrackFocusView
      gameId={gameId}
      alignedSet={aligned.data}
      lapIds={displayedLapIds}
      trackId={focusLap?.trackId}
      primaryLapId={primaryLapId}
      experimentId={experimentId}
      activeTab={tab}
      lineSpreadOverride={sessionSpread.data}
      onActiveTabChange={(nextTab) => void navigate({ to: ".", search: (previous: Record<string, unknown>) => ({ ...previous, tab: nextTab }) } as never)}
    />
  );
}
