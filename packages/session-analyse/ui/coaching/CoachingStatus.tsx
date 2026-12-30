import type { LapRacingLineComparison, PersonalRacingLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import { racingLineStatusText } from "@raceiq/client-platform/format/racing-line-status";
import { m } from "@raceiq/client-platform/messages";
import { CARD_CLASS } from "../debrief/shared";

/** Why there is nothing to coach yet: the line or the lap's comparison is loading, missing or failed. */
export function CoachingStatus({ data, isError }: { data: PersonalRacingLine | LapRacingLineComparison | undefined; isError: boolean }) {
  if (!data && isError) return <p data-testid="racing-line-error" role="alert" className={`${CARD_CLASS} px-5 py-4 text-app-body text-status-warning`}>{m.racing_line_error()}</p>;
  if (!data || data.status === "computing") {
    return (
      <div data-testid="coaching-computing" role="status" className={`${CARD_CLASS} px-5 py-4`}>
        <p className="text-app-body text-app-text-muted">{m.racing_line_status_computing()}</p>
        <div className="mt-3 h-4 w-1/3 rounded-full bg-app-card-raised motion-safe:animate-pulse" />
        <div className="mt-2 h-4 w-2/3 rounded-full bg-app-card-raised motion-safe:animate-pulse" />
      </div>
    );
  }
  if (data.status === "ready") return null;
  return <p data-testid="coaching-status" data-status={data.status} className={`${CARD_CLASS} px-5 py-4 text-app-body text-app-text`}>{racingLineStatusText(data)}</p>;
}
