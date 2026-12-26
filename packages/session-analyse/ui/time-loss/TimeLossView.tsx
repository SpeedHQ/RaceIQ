import { useMemo, useState } from "react";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import type { LapReview } from "../useLapReview";
import { LossDetail } from "./LossDetail";
import { LEVEL_COLOR, listMinHeight, signed, UnrecordedNote } from "./loss-parts";
import { referenceLaps, sameRoute } from "./use-lap-loss";

const isBest = (laps: readonly LapMeta[], lap: LapMeta) => lap.isValid && lap.lapTime <= (referenceLaps(laps, lap)[0]?.lapTime ?? Infinity);

/** The best lap has nothing to lose against slower laps, so the view opens on the next one. */
const openingLap = (laps: readonly LapMeta[], focusLap: LapMeta) => (isBest(laps, focusLap) ? referenceLaps(laps, focusLap)[0] : undefined) ?? focusLap;

function LapList({ laps, lapId, onSelect }: { laps: readonly LapMeta[]; lapId: number; onSelect: (lapId: number) => void }) {
  return (
    <section aria-label={m.label_laps()} className="flex flex-col" style={{ minHeight: listMinHeight(laps.length) }}>
      <h3 className="shrink-0 border-b border-app-border pb-1.5 text-sm text-app-text">{m.label_laps()}</h3>
      {laps.map((candidate) => (
        <button key={candidate.id} type="button" aria-pressed={candidate.id === lapId} onClick={() => onSelect(candidate.id)} className="flex h-8 min-h-5 w-full @4xl/workspace:h-7 items-center gap-4 rounded-xs px-2 text-left text-sm text-app-text hover:bg-app-surface-hover aria-pressed:bg-app-text aria-pressed:text-app-bg">
          <span className="w-4 opacity-50">{candidate.lapNumber}</span>
          <span className="flex-1 opacity-60">{!candidate.isValid ? m.laps_invalid() : isBest(laps, candidate) ? m.recap_text_best() : ""}</span>
          {formatLapTime(candidate.lapTime)}
        </button>
      ))}
    </section>
  );
}

export function TimeLossView({ review, focusLap }: { review: LapReview; focusLap: LapMeta }) {
  const { gameId } = review;
  const laps = useMemo(() => [...review.laps].filter((lap) => lap.lapTime > 0).sort((a, b) => a.lapNumber - b.lapNumber), [review.laps]);
  const [pickedLapId, setLapId] = useState<number | null>(null);
  const [pickedRefId, setRefId] = useState<number | null>(null);
  const lap = laps.find(({ id }) => id === pickedLapId) ?? openingLap(laps, focusLap);
  const lapId = lap.id;
  const references = useMemo(() => referenceLaps(laps, lap), [laps, lap]);
  const lineLapIds = useMemo(() => references.map(({ id }) => id), [references]);
  const choices = laps.filter((candidate) => candidate.id !== lapId && sameRoute(candidate, lap));
  const refId = choices.find(({ id }) => id === pickedRefId)?.id ?? references[0]?.id ?? null;
  const lapList = <LapList laps={laps} lapId={lapId} onSelect={setLapId} />;

  if (refId == null) return (
    <div className="space-y-4 p-4 font-mono tabular-nums">
      {lapList}
      <p className="font-sans text-sm text-app-text-muted">{m.time_loss_needs_lap()}</p>
    </div>
  );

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
              options={choices.map((candidate) => ({ value: String(candidate.id), label: m.time_loss_lap_option({ lap: candidate.lapNumber, time: formatLapTime(candidate.lapTime) }) }))}
              ariaLabel={m.time_loss_reference_lap()}
              placeholder={m.time_loss_reference_lap()}
              className="h-8 min-w-0 flex-1 text-sm"
            />
            {loss && <span data-testid="time-loss-gap" className="text-lg" style={{ color: loss.gapS > 0 ? LEVEL_COLOR.major : LEVEL_COLOR.gain }}>{signed(loss.gapS)}</span>}
          </div>
          {loss && <div className="mt-2 font-sans"><UnrecordedNote loss={loss} /></div>}
        </div>
        {lapList}
        </>
      )} />
    </div>
  );
}
