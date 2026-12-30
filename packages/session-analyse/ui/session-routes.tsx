import { CoachingView, supportsCoaching } from "./CoachingView";
import type { CoachingTarget } from "./consistency/ConsistencyCornerCard";
import { ConsistencyView } from "./consistency/ConsistencyView";
import { useSessionReview, withoutLapSelection } from "./SessionReviewLayout";
import { FillRest } from "./time-loss/FillRest";
import { TrackView } from "./TrackView";

export function SessionTrackRoute() {
  const { review, sessionId } = useSessionReview();
  return <TrackView review={review} sessionId={sessionId} />;
}

export function SessionTimeLossRoute() {
  const { review, focusLap, params } = useSessionReview();
  const coaching: CoachingTarget | null = supportsCoaching(review.gameId) ? { to: "/$gameid/sessions/$sessionId/analyse/coaching", params, search: withoutLapSelection } : null;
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
