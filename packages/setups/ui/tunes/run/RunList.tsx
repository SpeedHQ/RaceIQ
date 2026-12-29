import type { ExperimentOutingView, ExperimentRunView } from "@raceiq/shared/racing/experiments/run";
import { memo } from "react";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";
import { changeBetween, changeColor, signed } from "@raceiq/session-analyse/ui";
import { CARD } from "../../tune/browser/styles";

type Row = ExperimentOutingView & { state: "driven" | "driving" | "next" };

/** Runs that have laps, then the one being driven or waiting for the driver to leave the pits. */
export function runRows(run: ExperimentRunView): Row[] {
  const driving = run.state === "recording" && !run.inPits;
  const rows = run.outings.map((outing): Row => ({ ...outing, state: driving && outing.number === run.outing ? "driving" : "driven" }));
  if (run.state === "ended") return rows;
  const number = nextRunNumber(run);
  if (driving ? rows.at(-1)?.state !== "driving" : rows.at(-1)?.number !== number) rows.push({ number: driving ? run.outing : number, cleanLaps: 0, lapCount: 0, bestLapSec: null, state: driving ? "driving" : "next" });
  return rows;
}

/** The run that starts when the driver leaves the pits. Its number only counts up once the current run has a lap. */
export function nextRunNumber({ outing, outings }: ExperimentRunView): number {
  return outings.some(({ number }) => number === outing) ? outing + 1 : outing;
}

function rowNote({ state, cleanLaps }: Row): string {
  if (state === "driving") return m.experiment_test_driving();
  return state === "next" ? m.experiment_test_starts() : m.review_clean_laps_count({ count: cleanLaps });
}

export const RunList = memo(function RunList({ run }: { run: ExperimentRunView | null }) {
  const compared = run?.comparedVersion?.bestLapSec;
  return (
    <section aria-label={m.experiment_test_runs()} className={`${CARD} flex shrink-0 flex-col px-4.5 pt-4 pb-3.5 @min-[1000px]/workspace:max-h-[36%]`}>
      <div className="mb-1.5 flex items-baseline justify-between gap-3">
        <h2 className="text-app-heading font-medium text-app-text">{m.experiment_test_runs()}</h2>
        <span className="text-app-detail text-app-text-muted">{m.tunes_best_lap()}</span>
      </div>
      <ol className="grid min-h-0 gap-1 overflow-y-auto [scrollbar-width:thin]">
        {(run ? runRows(run) : []).map((row) => {
          const change = changeBetween(compared, row.bestLapSec, 2);
          return (
            <li key={row.number} aria-current={row.state === "driving" ? "true" : undefined} className={`flex items-center gap-2.5 rounded-xl px-3 py-1.5 text-app-detail ${row.state === "driving" ? "bg-app-selected" : "bg-app-card-raised"}`}>
              <b className="shrink-0 font-semibold text-app-text">{m.review_run_number({ number: row.number })}</b>
              <span className="min-w-0 flex-1 truncate text-app-text-muted" title={rowNote(row)}>{rowNote(row)}</span>
              {row.bestLapSec != null && <span className="font-medium text-app-text">{formatLapTime(row.bestLapSec)}</span>}
              {change != null && <span className="font-medium" style={{ color: changeColor(change) }}>{signed(change, 2)}</span>}
            </li>
          );
        })}
      </ol>
    </section>
  );
});
