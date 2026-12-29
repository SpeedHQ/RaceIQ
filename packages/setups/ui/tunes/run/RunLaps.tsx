import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { memo } from "react";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";
import { changeBetween, changeColor, type CountedLaps, lapNote, signed } from "@raceiq/session-analyse/ui";
import type { ExperimentLapMetric } from "../../../contracts";
import { CARD } from "../../tune/browser/styles";

export interface LapReference {
  label: string;
  averageS: number | null;
}

const HEAD = "sticky top-0 bg-app-card py-1.5 pl-2 text-right font-normal first:pl-0 first:text-left";
const CELL = "py-1.5 pl-2 text-right";
const orDash = (value: number | undefined, digits: number) => (value == null ? "—" : value.toFixed(digits));

function LapGap({ lap, counted, reference }: { lap: LapMeta; counted: CountedLaps; reference: LapReference | null }) {
  const change = counted.ids.has(lap.id) ? changeBetween(reference?.averageS, lap.lapTime, 2) : null;
  if (change == null) return <>{lapNote(lap, counted)}</>;
  return <span className="font-medium" style={{ color: changeColor(change) }}>{signed(change, 2)}</span>;
}

/** The laps of the run being driven, newest first. */
export const RunLaps = memo(function RunLaps({ run, laps, counted, metricsById, reference }: { run: number | null; laps: LapMeta[]; counted: CountedLaps; metricsById: ReadonlyMap<number, ExperimentLapMetric>; reference: LapReference | null }) {
  const title = run == null ? m.label_laps() : m.experiment_test_run_laps({ number: run });
  return (
    <section className={`${CARD} flex min-h-0 flex-col px-4.5 pt-4 pb-4.5 @min-[1000px]/workspace:flex-1`}>
      <h2 className="mb-1 text-app-heading font-medium text-app-text">{title}</h2>
      <div role="region" tabIndex={0} aria-label={title} className="min-h-0 max-h-[60cqh] overflow-auto [scrollbar-width:thin] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-app-accent @min-[1000px]/workspace:max-h-none @min-[1000px]/workspace:flex-1">
        <table className="w-full text-app-detail tabular-nums">
          <thead className="text-app-text-muted">
            <tr>
              {[m.tunes_lap(), m.label_time(), reference?.averageS != null ? m.experiment_test_to_version({ version: reference.label }) : m.experiment_test_gap(), m.experiment_test_col_fuel(), m.experiment_test_col_wear()].map((label) => <th key={label} scope="col" className={HEAD}>{label}</th>)}
            </tr>
          </thead>
          <tbody>
            {[...laps].reverse().map((lap) => {
              const metric = metricsById.get(lap.id);
              return (
                <tr key={lap.id} className={counted.ids.has(lap.id) ? "text-app-text" : "text-app-text-muted"}>
                  <th scope="row" className="py-1.5 text-left font-semibold text-app-text">{lap.lapNumber}</th>
                  <td className={CELL}>{formatLapTime(lap.lapTime)}</td>
                  <td className={CELL}><LapGap lap={lap} counted={counted} reference={reference} /></td>
                  <td className={CELL}>{orDash(metric?.fuelPerLap, 2)}</td>
                  <td className={CELL}>{orDash(metric?.tyreWear, 1)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {laps.length === 0 && <p className="py-2 text-app-subtext text-app-text-muted">{m.experiment_test_no_laps()}</p>}
      </div>
    </section>
  );
});
