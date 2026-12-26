import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";
import { FillRest } from "./FillRest";
import { LossDetail } from "./LossDetail";
import { LEVEL_COLOR, signed, UnrecordedNote } from "./loss-parts";

/** Time loss of one chosen lap against another chosen lap. */
export function PairTimeLoss({ gameId, lap, reference }: { gameId: GameId; lap: LapMeta; reference: LapMeta }) {
  return (
    <FillRest><LossDetail gameId={gameId} trackId={lap.trackId} routeId={lap.freeRoamRun?.routeId} lapId={lap.id} refId={reference.id} header={(loss) => (
      <div>
        <div className="text-4xl text-app-text">{formatLapTime(lap.lapTime)}</div>
        <div className="mt-2 flex items-baseline justify-between gap-2 text-sm text-app-text-muted">
          <span>{m.time_loss_against()} {m.time_loss_lap_option({ lap: reference.lapNumber, time: formatLapTime(reference.lapTime) })}</span>
          {loss && <span data-testid="time-loss-gap" className="text-lg" style={{ color: loss.gapS > 0 ? LEVEL_COLOR.major : LEVEL_COLOR.gain }}>{signed(loss.gapS)}</span>}
        </div>
        {loss && <div className="mt-2 font-sans"><UnrecordedNote loss={loss} /></div>}
      </div>
    )} /></FillRest>
  );
}
