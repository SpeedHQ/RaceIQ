import { CoachingView } from "./CoachingView";
import { useSessionReview } from "./SessionReviewLayout";
import { TimeLossView } from "./time-loss/TimeLossView";
import { TrackView } from "./TrackView";

export function SessionTrackRoute() {
  const { review, sessionId } = useSessionReview();
  return <TrackView review={review} sessionId={sessionId} />;
}

export function SessionTimeLossRoute() {
  const { review, focusLap } = useSessionReview();
  return <TimeLossView review={review} focusLap={focusLap} />;
}

export function SessionCoachingRoute() {
  const { review, focusLap } = useSessionReview();
  return <CoachingView review={review} focusLap={focusLap} />;
}
