import { useNavigate, useSearch } from "@tanstack/react-router";
import type { LineSpreadTrace } from "@raceiq/analysis-core/racing/laps/consistency-types";
import type { TuneReviewTrackTab } from "@raceiq/shared/racing/tuning/review-tab";
import { useSessionLineSpread } from "./queries";
import type { LapReview } from "./useLapReview";
import { TrackFocusView } from "./review/track-focus/TrackFocusView";

export function TrackView({ review, sessionId, lineSpread }: { review: LapReview; sessionId?: number; lineSpread?: LineSpreadTrace | null }) {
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
      activeTab={tab}
      lineSpread={sessionSpread.data ?? lineSpread}
      onActiveTabChange={(nextTab) => void navigate({ to: ".", search: (previous: Record<string, unknown>) => ({ ...previous, tab: nextTab }) } as never)}
    />
  );
}
