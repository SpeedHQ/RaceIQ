import { CoachingView } from "./CoachingView";
import { IssuesView } from "./IssuesView";
import { OverviewView } from "./OverviewView";
import { useSessionReview } from "./SessionReviewLayout";
import { TrackView } from "./TrackView";
import { useFocusLapDetail } from "./useFocusLapDetail";

export function SessionOverviewRoute() {
  const { review, sessionLabel } = useSessionReview();
  return <OverviewView review={review} detail={useFocusLapDetail(review)} sessionLabel={sessionLabel} />;
}

export function SessionIssuesRoute() {
  const { review } = useSessionReview();
  return <IssuesView detail={useFocusLapDetail(review)} />;
}

export function SessionTrackRoute() {
  const { review, sessionId } = useSessionReview();
  return <TrackView review={review} sessionId={sessionId} />;
}

export function SessionCoachingRoute() {
  const { review, focusLap } = useSessionReview();
  return <CoachingView review={review} focusLap={focusLap} />;
}
