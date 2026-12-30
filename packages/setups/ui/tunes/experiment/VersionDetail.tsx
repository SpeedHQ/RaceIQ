import { getGame } from "@raceiq/shared/games/registry";
import type { ExperimentVersionSummary } from "@raceiq/shared/racing/experiments/summary";
import { headlineMetricForVersionKind } from "@raceiq/shared/racing/experiments/focus";
import type { F1CarSetup } from "@raceiq/shared/telemetry/f1-2025";
import { Ellipsis } from "lucide-react";
import { useMemo, useState } from "react";
import type { ExperimentGameId, ExperimentVersion } from "../../../contracts";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { m } from "@raceiq/client-platform/messages";
import { DropdownMenu } from "@raceiq/client-ui/DropdownMenu";
import { DotNumber } from "@raceiq/client-ui/dot-number";
import { ToggleGroup03 } from "@raceiq/client-ui/toggle-group-03";
import { changeBetween, changeColor, CornerAverages, countedLaps, FigureTiles, signed, type VersionFigures, versionFigures } from "@raceiq/session-analyse/ui";
import { useDeleteVersion } from "../../queries/experiment-history";
import { useExperimentVersionSummary, useSetHead } from "../../queries/experiments";
import { F1SetupModal } from "../../setup-tune/F1SetupModal";
import { CARD, CARD_PILL, PRESSABLE, QUIET } from "../../tune/browser/styles";
import { LmuSetupContentModal, SetupContentModal } from "../SetupFilePicker";
import type { ExperimentLaps } from "../useExperimentLaps";
import { AppliedChangesList } from "./AppliedChangesList";
import { ArmComparisonPanel } from "./ArmComparisonPanel";
import { LapBreakdown } from "./LapBreakdown";
import { versionParents } from "./version-graph-model";
import { NotesModal } from "./VersionGraphEditors";

const RACE_S = 60 * 60;

function parseSnapshot(json: string | null): F1CarSetup | null {
  if (!json) return null;
  try {
    const setup: unknown = JSON.parse(json);
    return typeof setup === "object" && setup !== null ? (setup as F1CarSetup) : null;
  } catch {
    return null;
  }
}

function hasSetup(gameId: ExperimentGameId, { setupSnapshot, setupPath }: ExperimentVersion): boolean {
  return (gameId === "f1-2025" ? setupSnapshot : setupPath) != null;
}

function SetupModal({ gameId, version, onClose }: { gameId: ExperimentGameId; version: ExperimentVersion; onClose: () => void }) {
  const snapshot = useMemo(() => parseSnapshot(version.setupSnapshot), [version.setupSnapshot]);
  if (gameId === "f1-2025") return snapshot && <F1SetupModal setup={snapshot} onClose={onClose} />;
  const path = version.setupPath;
  if (!path) return null;
  const fileName = path.split(/[\\/]/).pop() ?? version.label;
  return gameId === "lmu" ? <LmuSetupContentModal path={path} fileName={fileName} onClose={onClose} /> : <SetupContentModal gameId={gameId} path={path} fileName={fileName} onClose={onClose} />;
}

function VersionActions({ gameId, version, isHead, hasChildren, onReview }: { gameId: ExperimentGameId; version: ExperimentVersion; isHead: boolean; hasChildren: boolean; onReview: () => void }) {
  const [open, setOpen] = useState<"setup" | "notes" | null>(null);
  const setHead = useSetHead();
  const deleteVersion = useDeleteVersion();
  const error = setHead.error ?? deleteVersion.error;
  const ids = { sessionId: version.experimentId, versionId: version.id };
  const close = () => setOpen(null);
  return (
    <>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={CARD_PILL} disabled={isHead || setHead.isPending} onClick={() => setHead.mutate(ids)}>{isHead ? m.experiment_version_active() : m.experiment_version_test_this()}</button>
        {hasSetup(gameId, version) && <button type="button" className={CARD_PILL} onClick={() => setOpen("setup")}>{m.experiment_version_open_setup()}</button>}
        <button type="button" className={CARD_PILL} onClick={onReview}>{m.experiment_run_review()}</button>
        <button type="button" className={CARD_PILL} onClick={() => setOpen("notes")}>{m.sessions_col_notes()}</button>
        <DropdownMenu
          trigger={<button type="button" aria-label={m.race_plan_more_actions({ name: version.label })} className={`${CARD_PILL} w-[38px] !px-0`}><Ellipsis aria-hidden="true" className="size-4" /></button>}
          items={[{
            key: "delete",
            label: hasChildren ? m.experiment_delete_branch() : m.experiment_delete_version(),
            disabled: deleteVersion.isPending,
            onClick: () => {
              if (window.confirm(hasChildren ? m.experiment_delete_branch_confirm() : m.experiment_delete_version_confirm())) deleteVersion.mutate(ids);
            },
          }]}
        />
      </div>
      {error && <p role="alert" className="text-app-detail text-status-danger">{error.message}</p>}
      {open === "setup" && <SetupModal gameId={gameId} version={version} onClose={close} />}
      {open === "notes" && <NotesModal sessionId={version.experimentId} test={version} onClose={close} />}
    </>
  );
}

interface Compared {
  label: string;
  version: number;
  figures: VersionFigures;
}

/** A driving drill is judged by how even the laps are, a setup by its average lap. */
function Result({ version, figures, against }: { version: ExperimentVersion; figures: VersionFigures; against: Compared[] }) {
  if (figures.lapCount === 0) return <p className="text-app-subtext text-app-text-muted">{m.review_no_clean_laps()}</p>;
  const spread = headlineMetricForVersionKind(version.kind) === "consistency";
  const measure = (values: VersionFigures) => (spread ? values.spreadS : values.averageS);
  const value = measure(figures);
  return (
    <div className="flex flex-wrap items-center gap-x-8 gap-y-2">
      <div>
        <DotNumber value={value == null ? "—" : spread ? `${value.toFixed(3)} s` : formatLapTime(value)} className="text-logbook-figure text-app-text" />
        <p className={`mt-1 ${QUIET}`}>{spread ? m.review_lap_time_spread() : m.streaming_average_lap()}, {m.review_clean_laps_count({ count: figures.lapCount })}</p>
      </div>
      <ul className="grid gap-1 text-app-subtext">
        {against.map(({ label, figures: before }) => {
          const change = changeBetween(measure(before), value, 2);
          return change != null && <li key={label} style={{ color: changeColor(change) }}>{m.review_change_against({ change: `${signed(change, 2)} s`, version: label })}</li>;
        })}
      </ul>
    </div>
  );
}

function SectorAverages({ figures, parent }: { figures: VersionFigures; parent: Compared | null }) {
  if (!figures.sectorsS) return null;
  return (
    <dl className="grid grid-cols-3 gap-2">
      {figures.sectorsS.map((time, index) => {
        const change = changeBetween(parent?.figures.sectorsS?.[index], time, 2);
        return (
          <div key={index} className="flex min-w-0 flex-wrap items-baseline gap-x-2 rounded-2xl bg-app-card-raised px-3 py-1.5">
            <dt className="text-app-label text-app-text-muted">{m.review_sector({ sector: index + 1 })}</dt>
            <dd className="flex flex-wrap items-baseline gap-x-2 text-app-detail font-semibold tabular-nums text-app-text">
              {formatLapTime(time)}
              {change != null && <span className="text-app-detail" style={{ color: changeColor(change) }}>{signed(change, 2)}</span>}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

function hasMissingValue({ lapIds, fuelPerLap, topSpeedMps, corners }: ExperimentVersionSummary): boolean {
  return lapIds.length > 0 && [fuelPerLap, topSpeedMps, ...Object.values(corners).flatMap((corner) => Object.values(corner))].includes(null);
}

function Averages({ gameId, figures, summary, label, parent }: { gameId: ExperimentGameId; figures: VersionFigures; summary: ExperimentVersionSummary | undefined; label: string; parent: Compared | null }) {
  const units = useUnits();
  const raceLaps = figures.averageS ? Math.ceil(RACE_S / figures.averageS) : null;
  const raceFuel = raceLaps != null && figures.fuel != null ? Math.ceil(raceLaps * figures.fuel) : null;
  return (
    <div className="grid gap-2">
      <SectorAverages figures={figures} parent={parent} />
      <FigureTiles
        current={{ label, figures }}
        base={parent && { ...parent, label: m.experiment_test_version({ number: parent.version }) }}
        units={units}
        className="@lg/workspace:grid-cols-2 @6xl/workspace:grid-cols-4"
        more={[{ label: m.experiment_fuel_for_hour(), value: raceFuel, digits: 0, unit: "L", note: raceFuel != null && raceLaps != null ? m.sessions_lap_count({ count: raceLaps }) : undefined }]}
      />
      <CornerAverages figures={figures} units={units} />
      {summary && hasMissingValue(summary) && <p className="text-app-label text-app-text-muted">— {m.compare_map_not_sent({ game: getGame(gameId).displayName })}</p>}
    </div>
  );
}

function Changes({ version }: { version: ExperimentVersion }) {
  const notes = [[m.review_driver_comment(), version.driverComment], [m.review_engineer_notes(), version.notes]] as const;
  return (
    <div className="grid gap-3">
      {version.appliedChanges ? <AppliedChangesList json={version.appliedChanges} /> : <p className={QUIET}>{version.parentVersionId == null ? m.review_first_version() : m.experiment_no_changes_recorded()}</p>}
      {notes.map(([label, text]) => text && (
        <div key={label} className="rounded-2xl bg-app-card-raised px-3.5 py-2.5">
          <h3 className="text-app-label text-app-text-muted">{label}</h3>
          <p className="mt-0.5 whitespace-pre-wrap text-app-detail text-app-text">{text}</p>
        </div>
      ))}
    </div>
  );
}

type Tab = "averages" | "laps" | "changes" | "compare";

interface VersionDetailProps {
  gameId: ExperimentGameId;
  version: ExperimentVersion;
  tests: ExperimentVersion[];
  headVersionId: number | null;
  laps: ExperimentLaps;
  onSelect: (versionId: number) => void;
  onReview: (versionId: number) => void;
}

/** One version as a full page: its result, the versions tried from it, and its averages, laps and changes. */
export function VersionDetail({ gameId, version, tests, headVersionId, laps, onSelect, onReview }: VersionDetailProps) {
  const [tab, setTab] = useState<Tab>("averages");
  const parents = versionParents(tests, version);
  const root = parents.length > 1 ? parents.at(-1) : undefined;
  const children = tests.filter((test) => test.parentVersionId === version.id && test.id !== version.id);
  const summary = useExperimentVersionSummary(version.experimentId, version.id).data;
  const parentSummary = useExperimentVersionSummary(version.experimentId, parents[0]?.id).data;

  const versionLaps = laps.of(version.id);
  const figures = versionFigures(countedLaps(versionLaps.laps, summary), summary);
  const parent = parents[0] ? { label: parents[0].label, version: parents[0].version, figures: versionFigures(countedLaps(laps.of(parents[0].id).laps, parentSummary), parentSummary) } : null;
  const base = root ? { label: root.label, version: root.version, figures: versionFigures(laps.of(root.id).counted, undefined) } : null;

  const tabs = [
    { value: "averages", label: m.experiment_version_averages() },
    { value: "laps", label: m.label_laps() },
    { value: "changes", label: m.experiment_version_changes() },
    ...(tests.length > 1 ? [{ value: "compare", label: m.tunes_compare_versions() }] : []),
  ];
  const openTab = tab === "compare" && tests.length < 2 ? "averages" : tab;

  return (
    <section aria-label={version.label} className={`${CARD} flex min-h-0 flex-col gap-2.5 px-5.5 py-4 *:shrink-0 @min-[1000px]/workspace:overflow-y-auto @min-[1000px]/workspace:[scrollbar-width:thin]`}>
      <div>
        <nav aria-label={m.experiment_version_built_from()} className="flex min-h-5 flex-wrap items-center gap-x-1.5 text-app-detail text-app-text-muted">
          {[...parents].reverse().map((test) => (
            <span key={test.id} className="flex min-w-0 items-center gap-1.5">
              <button type="button" className={`truncate rounded hover:text-app-text ${PRESSABLE}`} onClick={() => onSelect(test.id)}>{test.label}</button>
              <span aria-hidden="true">›</span>
            </span>
          ))}
        </nav>
        <h2 className="text-logbook-title-compact leading-tight font-semibold text-app-text [overflow-wrap:anywhere]">{version.label}</h2>
      </div>
      <VersionActions key={version.id} gameId={gameId} version={version} isHead={version.id === headVersionId} hasChildren={children.length > 0} onReview={() => onReview(version.id)} />
      <Result version={version} figures={figures} against={[parent, base].filter((compared) => compared != null)} />
      <div className="flex max-w-full overflow-x-auto [scrollbar-width:none]"><ToggleGroup03 ariaLabel={m.experiment_version_details()} options={tabs} value={openTab} onValueChange={(value) => setTab(value as Tab)} variant="pills" /></div>
      {openTab === "averages" && <Averages gameId={gameId} figures={figures} summary={summary} label={version.label} parent={parent} />}
      {openTab === "laps" && <LapBreakdown laps={versionLaps} metricsById={laps.metricsById} experimentId={version.experimentId} />}
      {openTab === "changes" && <Changes version={version} />}
      {openTab === "compare" && <ArmComparisonPanel sessionId={version.experimentId} tests={tests} />}
      {children.length > 0 && (
        <div>
          <h3 className="mb-2 text-app-subtext font-medium text-app-text">{m.experiment_version_tried()}</h3>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-2">
            {children.map((child) => {
              const averageS = versionFigures(laps.of(child.id).counted, undefined).averageS;
              const change = changeBetween(figures.averageS, averageS, 2);
              return (
                <button key={child.id} type="button" onClick={() => onSelect(child.id)} className={`min-w-0 rounded-2xl bg-app-card-raised px-3.5 py-2.5 text-left hover:bg-app-selected ${PRESSABLE}`}>
                  <b className="block truncate text-app-detail font-semibold text-app-text" title={child.label}>{child.label}</b>
                  <span className={`flex justify-between gap-2 tabular-nums ${QUIET}`}>
                    {averageS == null ? m.review_no_laps_yet() : formatLapTime(averageS)}
                    {change != null && <b className="font-semibold" style={{ color: changeColor(change) }}>{signed(change, 2)}</b>}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
