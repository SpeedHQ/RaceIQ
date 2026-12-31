import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";
import { changeBetween, changeColor, signed, versionFigures } from "@raceiq/session-analyse/ui";
import { useMemo } from "react";
import type { ExperimentVersion } from "../../../contracts";
import { LIST_ROW, QUIET } from "../../tune/browser/styles";
import type { ExperimentLaps } from "../useExperimentLaps";
import { type VersionRow, versionRows } from "./version-graph-model";

const STEP = 26;
const LINE = "absolute bg-app-selected";
const center = (level: number) => 13 + level * STEP;

function Rail({ row: { version, level, link, hasNext }, width, active }: { row: VersionRow; width: number; active: boolean }) {
  return (
    <span aria-hidden="true" className="relative shrink-0 self-stretch" style={{ width }}>
      {Array.from({ length: level }, (_, passed) => <i key={passed} className={`${LINE} inset-y-0 w-0.5`} style={{ left: center(passed) - 1 }} />)}
      {link === "line" && <i className={`${LINE} top-0 h-1/2 w-0.5`} style={{ left: center(level) - 1 }} />}
      {link === "branch" && <i className="absolute top-0 h-1/2 rounded-bl-xl border-b-2 border-l-2 border-app-selected" style={{ left: center(level - 1) - 1, width: STEP }} />}
      {hasNext && <i className={`${LINE} bottom-0 h-1/2 w-0.5`} style={{ left: center(level) - 1 }} />}
      <b className={`absolute top-1/2 flex size-[26px] -translate-y-1/2 items-center justify-center rounded-full text-app-label font-semibold ${active ? "bg-app-text text-app-bg" : "bg-app-selected text-app-text"}`} style={{ left: center(level) - 13 }}>{version.version}</b>
    </span>
  );
}

/** The versions of an experiment as branches, each with its average lap and its gap to the version it was built from. */
export function VersionList({ tests, headVersionId, selectedId, laps, onSelect }: { tests: ExperimentVersion[]; headVersionId: number | null; selectedId: number | null; laps: ExperimentLaps; onSelect: (versionId: number) => void }) {
  const rows = useMemo(() => versionRows(tests, headVersionId), [tests, headVersionId]);
  const width = center(Math.max(0, ...rows.map((row) => row.level))) + 13;
  const average = (versionId: number | null) => versionFigures(laps.of(versionId).counted, undefined).averageS;
  return (
    <ol className="min-w-0">
      {rows.map((row) => {
        const { version } = row;
        const averageS = average(version.id);
        const change = changeBetween(average(version.parentVersionId), averageS, 2);
        return (
          <li key={version.id} className="flex min-w-0 items-stretch gap-1.5">
            <Rail row={row} width={width} active={version.id === headVersionId} />
            <button type="button" aria-pressed={version.id === selectedId} onClick={() => onSelect(version.id)}
              className={`flex min-h-14 min-w-0 flex-1 items-center justify-between gap-2 px-2.5 py-2 hover:bg-app-card-raised aria-pressed:bg-app-selected ${LIST_ROW}`}>
              <span className="min-w-0">
                <b className="line-clamp-2 text-app-detail font-semibold text-app-text [overflow-wrap:anywhere]">{version.label}</b>
                {version.id === headVersionId && <span className="block text-app-label text-app-text-muted">{m.experiment_version_active()}</span>}
              </span>
              <span className="shrink-0 text-right text-app-detail tabular-nums text-app-text">
                {averageS == null ? <span className={QUIET}>{m.review_no_laps_yet()}</span> : formatLapTime(averageS)}
                {change != null && <span className="block font-semibold" style={{ color: changeColor(change) }}>{signed(change, 2)}</span>}
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}
