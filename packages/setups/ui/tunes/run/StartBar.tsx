import type { GameId } from "@raceiq/shared/games/ids";
import { type ExperimentRunView, RUN_MAX_TARGET_LAPS, RUN_MIN_CLEAN_LAPS, suggestedTargetLaps } from "@raceiq/shared/racing/experiments/run";
import { Minus, Plus } from "lucide-react";
import { type RefObject, useEffect, useRef, useState } from "react";
import type { Experiment, ExperimentVersion } from "../../../contracts";
import { m } from "@raceiq/client-platform/messages";
import { useExperimentRun, type useStartExperimentRun } from "../../queries/experiments";
import { CARD, CARD_PILL, PRESSABLE, PRIMARY_PILL, QUIET } from "../../tune/browser/styles";
import { LayoutPicker } from "./LayoutPicker";
import { runErrorText, runProgress, runStateLabel } from "./run-text";
import { UnassignedLaps } from "./UnassignedLaps";
import { useRunControls } from "./useRunControls";

type StartRun = ReturnType<typeof useStartExperimentRun>;

const errorCode = (error: Error | null) => (error && "code" in error ? error.code : undefined);

function setupText(version: ExperimentVersion | null): string {
  if (!version) return m.experiment_run_no_setup();
  const file = version.setupPath?.split(/[\\/]/).pop();
  return file ? m.experiment_run_tests_version({ version: version.label, file }) : version.label;
}

function openRunOf(run: ExperimentRunView | null): ExperimentRunView | null {
  return run && run.state !== "ended" ? run : null;
}

/** The latest test is either this experiment's or, while still open, another one blocking it. */
export function splitLatestRun(latest: ExperimentRunView | null | undefined, experimentId: number): { run: ExperimentRunView | null; otherRun: ExperimentRunView | null } {
  if (!latest) return { run: null, otherRun: null };
  if (latest.experimentId === experimentId) return { run: latest, otherRun: null };
  return { run: null, otherRun: openRunOf(latest) };
}

/** Moves focus to the start button once a base setup appears. */
function useFocusOnFirstBase(hasBase: boolean) {
  const startRef = useRef<HTMLButtonElement>(null);
  const hadBase = useRef(hasBase);
  useEffect(() => {
    if (!hasBase || hadBase.current) return;
    hadBase.current = true;
    const frame = requestAnimationFrame(() => startRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [hasBase]);
  return startRef;
}

function TargetStepper({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  const step = (by: number, label: string, Icon: typeof Plus) => (
    <button type="button" aria-label={label} title={label} disabled={value + by < RUN_MIN_CLEAN_LAPS || value + by > RUN_MAX_TARGET_LAPS} onClick={() => onChange(value + by)} className={`flex size-[38px] items-center justify-center rounded-full hover:bg-app-selected disabled:opacity-40 ${PRESSABLE}`}>
      <Icon aria-hidden="true" className="size-4" />
    </button>
  );
  return (
    <div role="group" aria-label={m.experiment_run_target()} title={m.experiment_run_target_hint()} className="flex items-center gap-2.5">
      <span aria-hidden="true" className={QUIET}>{m.experiment_run_target()}</span>
      <span className="flex items-center rounded-full bg-app-card-raised">
        {step(-1, m.experiment_target_less(), Minus)}
        <output className="min-w-6 text-center font-semibold tabular-nums">{value}</output>
        {step(1, m.experiment_target_more(), Plus)}
      </span>
    </div>
  );
}

function StartProblem({ experiment, start }: { experiment: Experiment; start: StartRun }) {
  const { error, variables } = start;
  if (!error) return null;
  const code = errorCode(error);
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-app-detail text-status-warning">
      <p>{runErrorText(error)}</p>
      {code === "layout-required" && variables && <LayoutPicker experiment={experiment} onChosen={() => start.mutate(variables)} />}
      {code === "session-type-unknown" && variables && (
        <>
          <button type="button" className={PRIMARY_PILL} onClick={() => start.mutate({ ...variables, allowUnknownSession: true })}>{m.experiment_run_session_yes()}</button>
          <button type="button" className={CARD_PILL} onClick={start.reset}>{m.experiment_run_session_no()}</button>
        </>
      )}
    </div>
  );
}

/** What the bar shows: the open test or a new one, and what is in the way. */
function startBarParts({ run, otherRun, awaitingBase, startError }: { run: ExperimentRunView | null; otherRun: ExperimentRunView | null; awaitingBase: boolean; startError: Error | null }) {
  const openRun = openRunOf(run);
  const showStart = !openRun && !awaitingBase;
  const blocked = showStart || errorCode(startError) === "run-open" ? otherRun : null;
  return { openRun, showStart, blocked, unassigned: run !== null && run.unassignedLapIds.length > 0, problem: !blocked && startError !== null };
}

function startTitle(openRun: ExperimentRunView | null, head: ExperimentVersion | null): string {
  if (openRun) return runStateLabel(openRun);
  return head ? m.experiment_ready_to_test({ version: head.label }) : m.experiment_run_start_title();
}

function StartRow({ openRun, hasLastRun, head, targetLaps, starting, startRef, onTargetChange, onStart, onOpenTest }: {
  openRun: ExperimentRunView | null;
  hasLastRun: boolean;
  head: ExperimentVersion | null;
  targetLaps: number;
  starting: boolean;
  startRef: RefObject<HTMLButtonElement | null>;
  onTargetChange: (laps: number) => void;
  onStart: () => void;
  onOpenTest: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2.5">
      <div className="min-w-0 flex-1 basis-56">
        <h2 className="text-app-title font-semibold text-app-text">{startTitle(openRun, head)}</h2>
        <p className={`[overflow-wrap:anywhere] ${QUIET}`}>{openRun ? runProgress(openRun) : setupText(head)}</p>
      </div>
      {openRun ? (
        <button type="button" className={PRIMARY_PILL} onClick={onOpenTest}>{m.experiment_test_open()}</button>
      ) : (
        <>
          <TargetStepper value={targetLaps} onChange={onTargetChange} />
          {hasLastRun && <button type="button" className={CARD_PILL} onClick={onOpenTest}>{m.experiment_test_last()}</button>}
          <button ref={startRef} type="button" className={PRIMARY_PILL} disabled={starting} onClick={onStart}>{starting ? m.experiment_run_starting() : m.experiment_run_start()}</button>
        </>
      )}
    </div>
  );
}

function OpenElsewhere({ run, onOpenExperiment }: { run: ExperimentRunView; onOpenExperiment: StartBarProps["onOpenExperiment"] }) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-app-detail text-status-warning">
      <p>{m.experiment_run_open_elsewhere({ name: run.experimentName })}</p>
      <button type="button" className={CARD_PILL} onClick={() => onOpenExperiment(run.gameId, run.experimentId)}>{m.experiment_run_open_link({ name: run.experimentName })}</button>
    </div>
  );
}

interface StartBarProps {
  experiment: Experiment;
  head: ExperimentVersion | null;
  bestLapS: number | null;
  /** The setup checklist is open, so starting waits for a base. */
  awaitingBase: boolean;
  hasBase: boolean;
  start: StartRun;
  onOpenTest: () => void;
  onOpenExperiment: (gameId: GameId, experimentId: number) => void;
}

/** Starts a test of the active version, or leads back to the open one. */
export function StartBar({ experiment, head, bestLapS, awaitingBase, hasBase, start, onOpenTest, onOpenExperiment }: StartBarProps) {
  const { run, otherRun } = splitLatestRun(useExperimentRun().data, experiment.id);
  const controls = useRunControls(run);
  const [target, setTarget] = useState<number | null>(null);
  const startRef = useFocusOnFirstBase(hasBase);
  const targetLaps = target ?? suggestedTargetLaps(bestLapS);
  const { openRun, showStart, blocked, unassigned, problem } = startBarParts({ run, otherRun, awaitingBase, startError: start.error });
  if (!openRun && !showStart && !blocked && !unassigned && !problem) return null;
  return (
    <section aria-label={m.experiment_run_start_title()} className={`${CARD} grid shrink-0 gap-2.5 px-5.5 py-3`}>
      {(openRun || showStart) && (
        <StartRow openRun={openRun} hasLastRun={run !== null} head={head} targetLaps={targetLaps} starting={start.isPending} startRef={startRef}
          onTargetChange={setTarget} onStart={() => start.mutate({ experimentId: experiment.id, targetLaps })} onOpenTest={onOpenTest} />
      )}
      {run && <UnassignedLaps run={run} controls={controls} />}
      {controls.error && <p role="alert" className="text-app-detail text-status-danger">{runErrorText(controls.error)}</p>}
      {blocked && <OpenElsewhere run={blocked} onOpenExperiment={onOpenExperiment} />}
      {problem && <StartProblem experiment={experiment} start={start} />}
    </section>
  );
}
