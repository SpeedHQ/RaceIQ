import { CoachingView, supportsCoaching } from "./CoachingView";
import { ConsistencyView } from "./consistency/ConsistencyView";
import { useSessionReview, withoutLapSelection } from "./SessionReviewLayout";
import { FillRest } from "./time-loss/FillRest";
import { TrackView } from "./TrackView";

export function SessionTrackRoute() {
  const { review, sessionId } = useSessionReview();
  return <TrackView review={review} sessionId={sessionId} />;
}

export function SessionTimeLossRoute() {
  const { review, focusLap, basePath } = useSessionReview();
  const coaching = supportsCoaching(review.gameId) ? { to: `${basePath}/coaching`, search: withoutLapSelection } : null;
  return <ConsistencyView review={review} focusLap={focusLap} coaching={coaching} />;
}

export function SessionCoachingRoute() {
  const { review, focusLap } = useSessionReview();
  return (
    <FillRest>
      <CoachingView review={review} focusLap={focusLap} />
    </FillRest>
  );
}
