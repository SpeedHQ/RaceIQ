import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { useMemo, useState } from "react";
import type { ExperimentLapMetric } from "../../../contracts";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { useSetLapExcluded } from "@raceiq/client-platform/hooks/laps";
import { m } from "@raceiq/client-platform/messages";
import { SortableTableHead } from "@raceiq/client-ui/sortable-table-head";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@raceiq/client-ui/table";
import { lapNote } from "@raceiq/session-analyse/ui";
import { PRESSABLE } from "../../tune/browser/styles";
import type { VersionLaps } from "../useExperimentLaps";

type SortKey = "lap" | "time" | "fuel" | "wear";
type Metrics = ReadonlyMap<number, ExperimentLapMetric>;

const HEAD = "h-8 px-2 text-right text-app-detail font-normal text-app-text-muted";
const CELL = "px-2 py-1.5 text-right";

function sortValue(key: SortKey, lap: LapMeta, metricsById: Metrics): number | null | undefined {
  if (key === "time") return lap.lapTime;
  if (key === "fuel") return metricsById.get(lap.id)?.fuelPerLap;
  return key === "wear" ? metricsById.get(lap.id)?.tyreWear : null;
}

/** Laps without a value stay last in both directions. */
function sortLaps(laps: readonly LapMeta[], key: SortKey, ascending: boolean, metricsById: Metrics): LapMeta[] {
  if (key === "lap") return ascending ? [...laps] : [...laps].reverse();
  return [...laps].sort((a, b) => {
    const left = sortValue(key, a, metricsById), right = sortValue(key, b, metricsById);
    if (left == null || right == null) return (left == null ? 1 : 0) - (right == null ? 1 : 0);
    return ascending ? left - right : right - left;
  });
}

/** The laps of one version. Excluding a lap takes it out of every average. */
export function LapBreakdown({ laps: { laps, counted }, metricsById, experimentId }: { laps: VersionLaps; metricsById: Metrics; experimentId: number }) {
  const setExcluded = useSetLapExcluded();
  const [sort, setSort] = useState<{ key: SortKey; ascending: boolean }>({ key: "lap", ascending: true });
  const sorted = useMemo(() => sortLaps(laps, sort.key, sort.ascending, metricsById), [laps, sort, metricsById]);
  if (laps.length === 0) return <p className="py-2 text-app-subtext text-app-text-muted">{m.review_no_laps_yet()}</p>;
  const head = (key: SortKey, label: string) => (
    <SortableTableHead key={key} className={HEAD} direction={sort.key === key ? (sort.ascending ? "ascending" : "descending") : undefined} onSort={() => setSort((current) => ({ key, ascending: current.key === key ? !current.ascending : true }))}>
      {label}
    </SortableTableHead>
  );
  return (
    <Table className="w-full text-app-detail tabular-nums">
      <TableHeader>
        <TableRow className="border-app-border">
          {head("lap", m.tunes_lap())}
          <TableHead className={HEAD}>{m.experiment_lap_run()}</TableHead>
          {head("time", m.label_time())}
          <TableHead className={HEAD}>{m.experiment_test_gap()}</TableHead>
          {head("fuel", m.experiment_test_col_fuel())}
          {head("wear", m.experiment_test_col_wear())}
          <TableHead className={HEAD}><span className="sr-only">{m.experiment_lap_exclude()}</span></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {sorted.map((lap) => {
          const metric = metricsById.get(lap.id);
          const excluded = lap.experimentExcluded === true;
          return (
            <TableRow key={lap.id} className={`border-app-border ${counted.ids.has(lap.id) ? "text-app-text" : "text-app-text-muted"}`}>
              <TableCell className={`${CELL} font-semibold`}>{lap.lapNumber}</TableCell>
              <TableCell className={CELL}>{lap.experimentOuting ?? "—"}</TableCell>
              <TableCell className={CELL}>{formatLapTime(lap.lapTime)}</TableCell>
              <TableCell className={CELL} title={lap.invalidReason ?? undefined}>{lapNote(lap, counted)}</TableCell>
              <TableCell className={CELL}>{metric?.fuelPerLap?.toFixed(2) ?? "—"}</TableCell>
              <TableCell className={CELL}>{metric?.tyreWear?.toFixed(1) ?? "—"}</TableCell>
              <TableCell className={CELL}>
                {lap.isValid && (
                  <button type="button" disabled={setExcluded.isPending} onClick={() => setExcluded.mutate({ lapId: lap.id, excluded: !excluded, experimentId })}
                    className={`rounded-full bg-app-card-raised px-3 py-1 text-app-label font-medium text-app-text hover:bg-app-selected disabled:opacity-50 ${PRESSABLE}`}>
                    {excluded ? m.experiment_lap_include() : m.experiment_lap_exclude()}
                  </button>
                )}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
