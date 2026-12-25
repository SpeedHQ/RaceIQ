import { useMemo, useState } from "react";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { cornerIndexAt, type CornerLoss } from "@raceiq/analysis-core/racing/laps/corner-loss";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import type { LapReview } from "../useLapReview";
import { LossCharts } from "./LossCharts";
import { CornerCard, CornerList, LEVEL_COLOR, LossMap, LossStatus, signed, UnrecordedNote } from "./loss-parts";
import { referenceLaps, useLapLoss } from "./use-lap-loss";

export function TimeLossView({ review, focusLap }: { review: LapReview; focusLap: LapMeta }) {
  const { gameId } = review;
  const laps = useMemo(() => [...review.laps].filter((lap) => lap.lapTime > 0).sort((a, b) => a.lapNumber - b.lapNumber), [review.laps]);
  const ranked = useMemo(() => laps.filter((lap) => lap.isValid).sort((a, b) => a.lapTime - b.lapTime), [laps]);
  const [pickedLapId, setLapId] = useState<number | null>(null);
  const [pickedRefId, setRefId] = useState<number | null>(null);
  // The best lap has nothing to lose against slower laps, so open on the next one.
  const lapId = pickedLapId ?? (focusLap.id === ranked[0]?.id ? (ranked[1]?.id ?? focusLap.id) : focusLap.id);
  const refId = pickedRefId != null && pickedRefId !== lapId ? pickedRefId : (referenceLaps(laps, laps.find((lap) => lap.id === lapId) ?? focusLap)[0]?.id ?? null);
  const [corner, setCorner] = useState<number | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);

  const lap = laps.find((candidate) => candidate.id === lapId) ?? focusLap;
  const { set, failed, retry, edges, loss } = useLapLoss({ gameId, trackId: focusLap.trackId, routeId: lap.freeRoamRun?.routeId, lapId, refId });

  const cursorCorner = cursor == null || !loss ? null : cornerIndexAt(loss, cursor);
  const worst = loss?.corners.reduce<CornerLoss | undefined>((max, candidate) => (!max || candidate.lossS > max.lossS ? candidate : max), undefined);
  const shown = loss?.corners[corner ?? cursorCorner ?? -1] ?? worst;
  const selectLap = (id: number) => {
    setLapId(id);
    setCursor(null);
  };

  if (refId == null) return <p className="p-4 text-sm text-app-text-muted">{m.time_loss_needs_lap()}</p>;

  return (
    <div data-testid="time-loss-view" className="grid min-w-0 grid-cols-1 gap-4 p-4 @4xl/workspace:grid-cols-[18rem_minmax(0,1fr)]">
      <div className="min-w-0 space-y-4 font-mono tabular-nums">
        <div>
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
        <section aria-label={m.label_laps()}>
          <h3 className="border-b border-app-border pb-1.5 text-sm text-app-text">{m.label_laps()}</h3>
          {laps.map((candidate) => (
            <button key={candidate.id} type="button" aria-pressed={candidate.id === lapId} onClick={() => selectLap(candidate.id)} className="flex h-8 w-full items-center gap-4 rounded-xs px-2 text-left text-sm text-app-text hover:bg-app-surface-hover aria-pressed:bg-app-text aria-pressed:text-app-bg">
              <span className="w-4 opacity-50">{candidate.lapNumber}</span>
              <span className="flex-1 opacity-60">{!candidate.isValid ? m.laps_invalid() : candidate.id === ranked[0]?.id ? m.recap_text_best() : ""}</span>
              {formatLapTime(candidate.lapTime)}
            </button>
          ))}
        </section>
        {loss && <CornerList loss={loss} selected={corner} current={cursorCorner} onSelect={(index) => setCorner(corner === index ? null : index)} />}
      </div>
      <div className="min-w-0 space-y-4">
        {!loss && <LossStatus failed={failed} onRetry={retry} />}
        {set && loss && (
          <>
            <LossMap set={set} lapId={lapId} loss={loss} edges={edges} corner={corner} cursor={cursor} onCursor={setCursor} onCorner={setCorner} />
            <div className="grid grid-cols-1 gap-4 @3xl/workspace:grid-cols-[17rem_minmax(0,1fr)]">
              {shown && <CornerCard corner={shown} gameId={gameId} />}
              <LossCharts set={set} lapId={lapId} refId={refId} loss={loss} corner={corner} cursor={cursor} onCursor={setCursor} gameId={gameId} />
            </div>
          </>
        )}
      </div>
    </div>
  );
}
