import { useCallback, useEffect, useState } from "react";
import type { AlignedLapSet } from "@raceiq/analysis-core/racing/laps/alignment/types";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { cornerIndexAt, gridIndexAtTime, type LapLoss } from "@raceiq/analysis-core/racing/laps/corner-loss";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { useSessionLaps } from "@raceiq/client-platform/hooks/laps";
import { m } from "@raceiq/client-platform/messages";
import { CornerCard, CornerList, type FollowPlayback, LEVEL_COLOR, LossMap, LossStatus, signed, UnrecordedNote } from "./loss-parts";
import { referenceLaps, useLapLoss } from "./use-lap-loss";

const RUN_UP_M = 200;

interface TimeLossPlayback {
  /** Seconds into the replayed lap. */
  getTime: () => number | null;
  subscribe: (listener: () => void) => () => void;
  seek: (time: number) => void;
}

type AlignedLap = AlignedLapSet["laps"][number];

/** `reference`, or the fastest other valid lap of the lap's session. */
function useAgainst(lap: LapMeta, reference: LapMeta | null) {
  const { data: laps, isLoading, isError, refetch } = useSessionLaps(reference ? null : (lap.sessionId ?? null));
  const against = reference ?? (laps && referenceLaps(laps, lap)[0]) ?? null;
  return { against, isLoading, isError, refetch };
}

function useFollowPlayback(playback: TimeLossPlayback, trace: AlignedLap | undefined) {
  return useCallback<FollowPlayback>((move) => {
    const update = () => {
      const time = playback.getTime();
      move(time == null || !trace ? null : gridIndexAtTime(trace, time));
    };
    update();
    return playback.subscribe(update);
  }, [playback, trace]);
}

function useCurrentCorner(follow: FollowPlayback, loss: LapLoss | null | undefined) {
  const [current, setCurrent] = useState<number | null>(null);
  useEffect(() => {
    if (loss) return follow((index) => setCurrent(index == null ? null : cornerIndexAt(loss, index)));
  }, [follow, loss]);
  return current;
}

function PanelHeader({ against, loss }: { against: LapMeta; loss: LapLoss | null | undefined }) {
  return (
    <div className="flex items-baseline justify-between gap-3 font-mono text-sm text-app-text-muted tabular-nums">
      <span data-testid="time-loss-reference">{m.time_loss_against()} {m.time_loss_lap_option({ lap: against.lapNumber, time: formatLapTime(against.lapTime) })}</span>
      {loss && <span data-testid="time-loss-gap" className="text-lg" style={{ color: loss.gapS > 0 ? LEVEL_COLOR.major : LEVEL_COLOR.gain }}>{signed(loss.gapS)}</span>}
    </div>
  );
}

/** Time loss of the replayed lap against `reference`, or against its session's fastest other valid lap. */
export function TimeLossPanel({ gameId, lap, reference, playback }: { gameId: GameId; lap: LapMeta; reference: LapMeta | null; playback: TimeLossPlayback }) {
  const { against, isLoading, isError, refetch } = useAgainst(lap, reference);
  const { set, failed, retry, edges, loss } = useLapLoss({ gameId, trackId: lap.trackId, routeId: lap.freeRoamRun?.routeId, lapId: lap.id, refId: against?.id ?? null });
  const trace = set?.laps.find((candidate) => candidate.lapId === lap.id);
  const follow = useFollowPlayback(playback, trace);
  const current = useCurrentCorner(follow, loss);

  const jumpTo = (index: number | null) => {
    if (index == null || !loss || !set || !trace) return;
    const { startIdx, apexIdx } = loss.corners[index];
    playback.seek(trace.elapsedTimeS[Math.max(startIdx, apexIdx - Math.round(RUN_UP_M / set.stepMeters))]);
  };

  if (!against && !isLoading && !isError) return <p data-testid="time-loss-panel" className="p-4 text-sm text-app-text-muted">{m.time_loss_needs_lap()}</p>;
  const corner = current == null ? undefined : loss?.corners[current];
  return (
    <div data-testid="time-loss-panel" className={`h-full space-y-4 overflow-y-auto p-4 ${reference ? "" : "[&_.font-mono]:font-sans"}`}>
      {against && <PanelHeader against={against} loss={loss} />}
      {!loss && <LossStatus failed={failed || isError} onRetry={isError ? () => void refetch() : retry} />}
      {set && loss && (
        <>
          <UnrecordedNote loss={loss} />
          <LossMap gameId={gameId} trackId={lap.trackId} set={set} lapId={lap.id} loss={loss} edges={edges} follow={follow} compact onCorner={jumpTo} />
          {corner && <CornerCard corner={corner} gameId={gameId} className={reference ? undefined : "rounded-xl border-transparent bg-app-card-raised"} />}
          <CornerList loss={loss} current={current} onSelect={jumpTo} />
        </>
      )}
    </div>
  );
}
