import { CoachingView } from "./CoachingView";
import { useSessionReview } from "./SessionReviewLayout";
import { TrackView } from "./TrackView";

export function SessionTrackRoute() {
  const { review, sessionId } = useSessionReview();
  return <TrackView review={review} sessionId={sessionId} />;
}

export function SessionCoachingRoute() {
  const { review, focusLap } = useSessionReview();
  return <CoachingView review={review} focusLap={focusLap} />;
}
