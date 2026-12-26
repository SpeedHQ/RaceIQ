import { useMemo, useState } from "react";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import type { LapReview } from "../useLapReview";
import { LossDetail } from "./LossDetail";
import { LEVEL_COLOR, listMinHeight, signed, UnrecordedNote } from "./loss-parts";
import { referenceLaps } from "./use-lap-loss";

export function TimeLossView({ review, focusLap }: { review: LapReview; focusLap: LapMeta }) {
  const { gameId } = review;
  const laps = useMemo(() => [...review.laps].filter((lap) => lap.lapTime > 0).sort((a, b) => a.lapNumber - b.lapNumber), [review.laps]);
  const ranked = useMemo(() => laps.filter((lap) => lap.isValid).sort((a, b) => a.lapTime - b.lapTime), [laps]);
  const [pickedLapId, setLapId] = useState<number | null>(null);
  const [pickedRefId, setRefId] = useState<number | null>(null);
  // The best lap has nothing to lose against slower laps, so open on the next one.
  const lapId = pickedLapId ?? (focusLap.id === ranked[0]?.id ? (ranked[1]?.id ?? focusLap.id) : focusLap.id);
  const refId = pickedRefId != null && pickedRefId !== lapId ? pickedRefId : (referenceLaps(laps, laps.find((lap) => lap.id === lapId) ?? focusLap)[0]?.id ?? null);
  const lap = laps.find((candidate) => candidate.id === lapId) ?? focusLap;

  const lineLapIds = useMemo(() => referenceLaps(laps, lap).map(({ id }) => id), [laps, lap]);

  if (refId == null) return <p className="p-4 text-sm text-app-text-muted">{m.time_loss_needs_lap()}</p>;

  return (
    <div data-testid="time-loss-view" className="@4xl/workspace:h-full">
      <LossDetail gameId={gameId} trackId={focusLap.trackId} routeId={lap.freeRoamRun?.routeId} lapId={lapId} refId={refId} lineLapIds={lineLapIds} header={(loss) => (
        <>
        <div className="shrink-0">
          <div className="text-4xl text-app-text">{formatLapTime(lap.lapTime)}</div>
          <div className="mt-2 flex items-center gap-2 text-sm text-app-text-muted">
            {m.time_loss_against()}
            <SearchSelect
              value={String(refId)}
              onChange={(value) => setRefId(Number(value))}
              options={laps.filter((candidate) => candidate.id !== lapId).map((candidate) => ({ value: String(candidate.id), label: m.time_loss_lap_option({ lap: candidate.lapNumber, time: formatLapTime(candidate.lapTime) }) }))}
              ariaLabel={m.time_loss_reference_lap()}
              placeholder={m.time_loss_reference_lap()}
              className="h-8 min-w-0 flex-1 text-sm"
            />
            {loss && <span data-testid="time-loss-gap" className="text-lg" style={{ color: loss.gapS > 0 ? LEVEL_COLOR.major : LEVEL_COLOR.gain }}>{signed(loss.gapS)}</span>}
          </div>
          {loss && <div className="mt-2 font-sans"><UnrecordedNote loss={loss} /></div>}
        </div>
        <section aria-label={m.label_laps()} className="flex flex-col" style={{ minHeight: listMinHeight(laps.length) }}>
          <h3 className="shrink-0 border-b border-app-border pb-1.5 text-sm text-app-text">{m.label_laps()}</h3>
          {laps.map((candidate) => (
            <button key={candidate.id} type="button" aria-pressed={candidate.id === lapId} onClick={() => setLapId(candidate.id)} className="flex h-8 min-h-5 w-full @4xl/workspace:h-7 items-center gap-4 rounded-xs px-2 text-left text-sm text-app-text hover:bg-app-surface-hover aria-pressed:bg-app-text aria-pressed:text-app-bg">
              <span className="w-4 opacity-50">{candidate.lapNumber}</span>
              <span className="flex-1 opacity-60">{!candidate.isValid ? m.laps_invalid() : candidate.id === ranked[0]?.id ? m.recap_text_best() : ""}</span>
              {formatLapTime(candidate.lapTime)}
            </button>
          ))}
        </section>
        </>
      )} />
    </div>
  );
}
