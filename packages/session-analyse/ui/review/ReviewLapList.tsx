import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { useId, useMemo } from "react";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { lapNote } from "./lap-note";
import { ReviewCard } from "./ReviewCard";
import { type CountedLaps, groupLapsByRun, isManuallyExcluded, type LapRun } from "./review-laps";

interface ReviewLapListProps {
  laps: LapMeta[];
  counted: CountedLaps;
  selectedLapId: number;
  onSelectLap: (lapId: number) => void;
}

function RunLaps({ run, counted, selectedLapId, onSelectLap }: Omit<ReviewLapListProps, "laps"> & { run: LapRun }) {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className="not-first:pt-3">
      <div className="sticky top-0 z-10 flex items-baseline justify-between gap-3 bg-app-card pt-0.5 pb-1.5">
        <h2 id={titleId} className="text-app-heading font-medium text-app-text">{run.number == null ? m.label_laps() : m.review_run_number({ number: run.number })}</h2>
        <span className="text-app-detail text-app-text-muted">{m.review_clean_laps_count({ count: run.laps.filter((lap) => counted.ids.has(lap.id)).length })}</span>
      </div>
      <ul className="-mx-2 grid gap-0.5">
        {run.laps.map((lap) => (
          <li key={lap.id}>
            <Button variant="app-ghost" disabled={isManuallyExcluded(lap)} aria-pressed={lap.id === selectedLapId} onClick={() => onSelectLap(lap.id)}
              className="grid h-auto w-full grid-cols-[minmax(3.25rem,auto)_minmax(0,1fr)_auto] justify-items-start gap-2 !rounded-xl px-2 py-1.5 text-app-detail tabular-nums text-app-text-secondary hover:bg-app-card-raised aria-pressed:bg-app-selected focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-app-accent">
              <span>{m.analyse_lap_number({ lap: lap.lapNumber })}</span>
              <span className="max-w-full truncate text-app-text-muted">{lapNote(lap, counted)}</span>
              <span className={`font-semibold ${counted.ids.has(lap.id) ? "text-app-text" : "text-app-text-muted"}`}>{formatLapTime(lap.lapTime)}</span>
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function ReviewLapList({ laps, ...rows }: ReviewLapListProps) {
  const runs = useMemo(() => groupLapsByRun(laps), [laps]);
  return (
    <ReviewCard label={m.label_laps()} className="overflow-hidden @min-[1000px]/workspace:min-h-54 @min-[1000px]/workspace:flex-1">
      <div role="region" tabIndex={0} aria-label={m.review_laps_by_run()} data-testid="review-laps"
        className="-mx-2.5 max-h-[60cqh] scroll-pt-10 overflow-y-auto overscroll-contain rounded-xl px-2.5 [scrollbar-width:thin] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-app-accent @min-[1000px]/workspace:max-h-none @min-[1000px]/workspace:min-h-0 @min-[1000px]/workspace:flex-1">
        {runs.map((run, index) => <RunLaps key={index} run={run} {...rows} />)}
      </div>
    </ReviewCard>
  );
}
