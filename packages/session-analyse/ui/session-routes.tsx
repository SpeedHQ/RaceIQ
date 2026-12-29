import { CoachingView } from "./CoachingView";
import { useSessionReview } from "./SessionReviewLayout";
import { FillRest } from "./time-loss/FillRest";
import { TimeLossView } from "./time-loss/TimeLossView";
import { TrackView } from "./TrackView";

export function SessionTrackRoute() {
  const { review, sessionId } = useSessionReview();
  return <TrackView review={review} sessionId={sessionId} />;
}

export function SessionTimeLossRoute() {
  const { review, focusLap } = useSessionReview();
  return (
    <FillRest>
      <TimeLossView review={review} focusLap={focusLap} />
    </FillRest>
  );
}

export function SessionCoachingRoute() {
  const { review, focusLap } = useSessionReview();
  return (
    <FillRest>
      <CoachingView review={review} focusLap={focusLap} />
    </FillRest>
  );
}
