import { RUN_MAX_TARGET_LAPS, RUN_MIN_CLEAN_LAPS, suggestedTargetLaps } from "@raceiq/shared/racing/experiments/run";
import { type RefObject, useEffect, useRef, useState } from "react";
import type { Experiment, ExperimentVersion, StartExperimentRunInput } from "../../../contracts";
import { useSetupsHost } from "../../host";
import { LayoutPicker } from "./LayoutPicker";
import { isRunComplete, lastLapText, runErrorText, runProgress, runStateLabel, verdictText } from "./run-text";

interface RunPanelProps {
  experiment: Experiment;
  head: ExperimentVersion | null;
  estimatedLapSec: number | null;
  awaitingBase: boolean;
  hasBase: boolean;
  start: { mutate: (input: StartExperimentRunInput) => void; reset: () => void; isPending: boolean; error: Error | null; variables?: StartExperimentRunInput };
  onReview: (versionId: number) => void;
  onNextChange: () => void;
  onOpenExperiment: (gameId: string, experimentId: number) => void;
}

type Messages = ReturnType<typeof useSetupsHost>["m"];
type Run = NonNullable<ReturnType<ReturnType<typeof useSetupsHost>["useExperimentRun"]>["data"]>;
type RunVersion = NonNullable<Run["version"]>;

function runHeading(m: Messages, run: Run, version: RunVersion | null, complete: boolean): string {
  if (complete) return verdictText(m, run);
  if (run.state !== "waiting-setup" || !version) return runProgress(m, run);
  return version.setupFileName ? m.experiment_run_load({ version: version.label, file: version.setupFileName }) : m.experiment_run_load_no_file({ version: version.label });
}

function pauseText(m: Messages, run: Run): string {
  if (run.pauseReason === "restarted") return m.experiment_run_paused_restarted();
  return run.pauseReason === "identity-unknown" ? m.experiment_run_paused_unknown() : m.experiment_run_paused_disconnected();
}

function RunResult({ run }: { run: Run }) {
  const { m } = useSetupsHost();
  return (
    <>
      <p className="text-app-compact text-app-text-dim">{runProgress(m, run)}</p>
      {run.comparedVersion && run.cleanLaps >= RUN_MIN_CLEAN_LAPS && (run.verdict === "faster" || run.verdict === "slower") && run.verdictDeltaSec != null && (
        <p className="text-app-compact text-app-text-dim">
          {(run.verdict === "faster" ? m.experiment_run_average_faster : m.experiment_run_average_slower)({ delta: Math.abs(run.verdictDeltaSec).toFixed(3) })}
        </p>
      )}
      {run.endReason === "identity-changed" && <p className="text-app-compact text-status-warning">{m.experiment_run_identity_ended()}</p>}
    </>
  );
}

function RunProgressDetail({ run }: { run: Run }) {
  const { formatLapTime, m } = useSetupsHost();
  return (
    <>
      {run.lastLap && <p className="text-app-compact text-app-text-dim">{lastLapText(m, run.lastLap, formatLapTime(run.lastLap.lapTimeSec))}</p>}
      <progress className="h-1.5 w-full appearance-none overflow-hidden rounded-full bg-app-border [&::-webkit-progress-bar]:bg-app-border [&::-webkit-progress-value]:bg-status-success [&::-moz-progress-bar]:bg-status-success" value={run.cleanLaps} max={run.targetLaps} aria-label={runProgress(m, run)} />
    </>
  );
}

function WaitingChanges({ run }: { run: Run }) {
  const { m } = useSetupsHost();
  if (run.state !== "waiting-setup") return null;
  return run.changes.map((change) => (
          <p key={change.label} className="text-app-compact text-app-text-dim">
            {change.from == null ? m.experiment_run_change_new({ label: change.label, to: change.to }) : m.experiment_run_change({ label: change.label, from: change.from, to: change.to })}
          </p>
        ));
}

function RunWarnings({ run }: { run: Run }) {
  const { m } = useSetupsHost();
  return (
    <>
      {!run.version && run.state !== "ended" && <p className="text-app-compact text-app-text-dim">{m.experiment_run_no_setup()}</p>}
      {run.unassignedLapIds.length > 0 && <p className="text-app-compact text-status-warning">{m.experiment_run_unassigned({ count: run.unassignedLapIds.length })}</p>}
    </>
  );
}

function RunSummary({ run, complete }: { run: Run; complete: boolean }) {
  const { Badge, m } = useSetupsHost();
  const version = run.version ?? null;
  return (
    <div className="min-w-0 flex-1 space-y-1">
      <Badge variant={run.state === "recording" ? "success" : "neutral"} className={run.state === "waiting-setup" || run.state === "paused" ? "text-status-warning" : undefined}>
        {runStateLabel(m, run)}
      </Badge>
      <h2 className="break-words text-sm font-semibold text-app-text">{runHeading(m, run, version, complete)}</h2>
      {complete && <RunResult run={run} />}
      <WaitingChanges run={run} />
      {run.state === "paused" && <p className="text-app-compact text-app-text-dim">{pauseText(m, run)}</p>}
      {run.state === "recording" && !complete && <RunProgressDetail run={run} />}
      <RunWarnings run={run} />
    </div>
  );
}

type Act = (action: () => void) => void;

interface RunActionsProps {
  run: Run;
  complete: boolean;
  showStart: boolean;
  pending: boolean;
  act: Act;
  buttonsRef: RefObject<HTMLDivElement | null>;
  confirm: ReturnType<ReturnType<typeof useSetupsHost>["useConfirmExperimentRunSetup"]>;
  resume: ReturnType<ReturnType<typeof useSetupsHost>["useResumeExperimentRun"]>;
  end: ReturnType<ReturnType<typeof useSetupsHost>["useEndExperimentRun"]>;
  assign: ReturnType<ReturnType<typeof useSetupsHost>["useAssignExperimentRunLaps"]>;
  onReview: (versionId: number) => void;
  onNextChange: () => void;
  onRestart: (runId: number) => void;
}

function PrimaryRunActions({ run, complete, showStart, pending, act, confirm, resume, onReview, onNextChange, onRestart }: RunActionsProps) {
  const { Button, m } = useSetupsHost();
  const { version } = run;
  return (
    <>
      {run.state === "waiting-setup" && version && (
        <Button variant="app-primary" size="app-sm" disabled={pending} onClick={() => act(() => confirm.mutate({ runId: run.id, versionId: version.id }))}>
          {m.experiment_run_loaded()}
        </Button>
      )}
      {run.state === "paused" && (
        <Button variant="app-primary" size="app-sm" disabled={pending} onClick={() => act(() => resume.mutate(run.id))}>
          {m.experiment_run_resume()}
        </Button>
      )}
      {complete && version && (
        <>
          <Button variant="app-primary" size="app-sm" onClick={() => onReview(version.id)}>
            {m.experiment_run_review()}
          </Button>
          <Button variant="app-outline" size="app-sm" onClick={onNextChange}>
            {m.experiment_run_next_change()}
          </Button>
        </>
      )}
      {run.state === "ended" && !showStart && (
        <Button variant="app-outline" size="app-sm" onClick={() => onRestart(run.id)}>
          {m.experiment_run_start_another()}
        </Button>
      )}
    </>
  );
}

function SecondaryRunActions({ run, pending, act, end, assign }: RunActionsProps) {
  const { Button, m } = useSetupsHost();
  const { version } = run;
  const unassigned = version && (run.state === "recording" || run.state === "ended") ? run.unassignedLapIds : [];
  return (
    <>
      {version && unassigned.length > 0 && (
        <Button variant="app-outline" size="app-sm" disabled={pending} onClick={() => act(() => assign.mutate({ runId: run.id, versionId: version.id, lapIds: unassigned }))}>
          {m.experiment_run_add_laps({ count: unassigned.length, version: version.label })}
        </Button>
      )}
      {run.state !== "ended" && (
        <Button variant="app-outline" size="app-sm" disabled={pending} onClick={() => act(() => end.mutate(run.id))}>
          {m.experiment_run_end()}
        </Button>
      )}
    </>
  );
}

function RunActions(props: RunActionsProps) {
  return (
    <div ref={props.buttonsRef} className="flex flex-wrap gap-2">
      <PrimaryRunActions {...props} />
      <SecondaryRunActions {...props} />
    </div>
  );
}

function StartForm({ head, value, valid, pending, buttonRef, onChange, onStart }: { head: ExperimentVersion | null; value: string; valid: boolean; pending: boolean; buttonRef: RefObject<HTMLDivElement | null> | undefined; onChange: (value: string) => void; onStart: () => void }) {
  const { AppInput, Button, m } = useSetupsHost();
  return (
    <div className="flex flex-wrap items-end justify-between gap-3 rounded-lg border border-app-border p-3">
      <div className="min-w-0 flex-1 space-y-1">
        <h2 className="text-sm font-semibold text-app-text">{m.experiment_run_start_title()}</h2>
        <p className="break-words text-app-compact text-app-text-dim">{headText(m, head)}</p>
      </div>
      <label className="text-app-compact text-app-text-muted">
        <span className="block">{m.experiment_run_target()}</span>
        <AppInput type="number" min={RUN_MIN_CLEAN_LAPS} max={RUN_MAX_TARGET_LAPS} value={value} onChange={(event) => onChange(event.target.value)} className="w-24" />
      </label>
      <div ref={buttonRef}>
        <Button variant="app-primary" size="app-sm" disabled={pending || !valid} onClick={onStart}>
          {m.experiment_run_start()}
        </Button>
      </div>
      {!valid && <p className="w-full text-app-compact text-status-warning">{m.experiment_run_target_hint()}</p>}
    </div>
  );
}

function headText(m: Messages, head: ExperimentVersion | null): string {
  if (head?.setupPath) return m.experiment_run_tests_version({ version: head.label, file: head.setupPath.split(/[\\/]/).pop() ?? "" });
  return head ? head.label : m.experiment_run_no_setup();
}

function RunError({ experiment, start, error, errorCode }: { experiment: Experiment; start: RunPanelProps["start"]; error: Error; errorCode: string | undefined }) {
  const { Button, m } = useSetupsHost();
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-app-compact text-status-warning">
      <p>{runErrorText(m, error)}</p>
      {errorCode === "layout-required" && start.variables && <LayoutPicker experiment={experiment} onChosen={() => start.mutate(start.variables!)} />}
      {errorCode === "session-type-unknown" && start.variables && (
        <>
          <Button variant="app-primary" size="app-sm" onClick={() => start.mutate({ ...start.variables!, allowUnknownSession: true })}>
            {m.experiment_run_session_yes()}
          </Button>
          <Button variant="app-outline" size="app-sm" onClick={start.reset}>
            {m.experiment_run_session_no()}
          </Button>
        </>
      )}
    </div>
  );
}

function useRunControls(start: RunPanelProps["start"]) {
  const { useAssignExperimentRunLaps, useConfirmExperimentRunSetup, useEndExperimentRun, useResumeExperimentRun } = useSetupsHost();
  const confirm = useConfirmExperimentRunSetup();
  const resume = useResumeExperimentRun();
  const end = useEndExperimentRun();
  const assign = useAssignExperimentRunLaps();
  const pending = start.isPending || confirm.isPending || resume.isPending || end.isPending || assign.isPending;
  const error = start.error ?? confirm.error ?? resume.error ?? end.error ?? assign.error;

  const act: Act = (action) => {
    start.reset();
    confirm.reset();
    resume.reset();
    end.reset();
    assign.reset();
    action();
  };

  return { confirm, resume, end, assign, pending, error, act };
}

function useTargetLaps(estimatedLapSec: number | null) {
  const [target, setTarget] = useState<string | null>(null);
  const targetValue = target ?? String(suggestedTargetLaps(estimatedLapSec));
  const targetLaps = Number(targetValue);
  const targetValid = Number.isInteger(targetLaps) && targetLaps >= RUN_MIN_CLEAN_LAPS && targetLaps <= RUN_MAX_TARGET_LAPS;
  return { setTarget, targetValue, targetLaps, targetValid };
}

/** Moves focus to the run's primary button once a base setup appears. */
function useFocusOnFirstBase(hasBase: boolean) {
  const primaryRef = useRef<HTMLDivElement>(null);
  const hadBase = useRef(hasBase);

  useEffect(() => {
    if (!hasBase || hadBase.current) return;
    hadBase.current = true;
    const frame = requestAnimationFrame(() => primaryRef.current?.querySelector<HTMLButtonElement>("button")?.focus());
    return () => cancelAnimationFrame(frame);
  }, [hasBase]);

  return primaryRef;
}

interface RunNoticeProps {
  experiment: Experiment;
  start: RunPanelProps["start"];
  otherRun: Run | null;
  showStart: boolean;
  error: Error | null;
  onOpenExperiment: RunPanelProps["onOpenExperiment"];
}

function RunNotice({ experiment, start, otherRun, showStart, error, onOpenExperiment }: RunNoticeProps) {
  const { Button, m } = useSetupsHost();
  const errorCode = (error as (Error & { code?: string }) | null)?.code;
  if (otherRun && (errorCode === "run-open" || showStart)) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-app-compact text-status-warning">
        <p>{m.experiment_run_open_elsewhere({ name: otherRun.experimentName })}</p>
        <Button variant="app-outline" size="app-sm" onClick={() => onOpenExperiment(otherRun.gameId, otherRun.experimentId)}>
          {m.experiment_run_open_link({ name: otherRun.experimentName })}
        </Button>
      </div>
    );
  }
  return error && <RunError experiment={experiment} start={start} error={error} errorCode={errorCode} />;
}

/** The latest run is either this experiment's or, while still open, another one blocking it. */
function splitLatestRun(latest: Run | null | undefined, experimentId: number): { run: Run | null; otherRun: Run | null } {
  if (!latest) return { run: null, otherRun: null };
  if (latest.experimentId === experimentId) return { run: latest, otherRun: null };
  return { run: null, otherRun: latest.state !== "ended" ? latest : null };
}

function RunAnnouncement({ run }: { run: Run | null }) {
  const { m } = useSetupsHost();
  return (
    <p role="status" aria-live="polite" className="sr-only">
      {run ? [runStateLabel(m, run), run.version?.label].filter(Boolean).join(" · ") : ""}
    </p>
  );
}

function RunCard(props: RunActionsProps) {
  return (
        <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-app-border bg-app-surface-alt/30 p-3">
          <RunSummary run={props.run} complete={props.complete} />
          <RunActions {...props} />
        </div>
  );
}

/** An existing run hides the start form until it has ended and the driver asks for another. */
function isStartOffered(run: Run | null, restarting: number | null, awaitingBase: boolean): boolean {
  if (!run) return !awaitingBase;
  return run.state === "ended" && restarting === run.id;
}

function PendingNotice({ pending, starting }: { pending: boolean; starting: boolean }) {
  const { m } = useSetupsHost();
  if (!pending) return null;
  return <p className="text-app-compact text-app-text-muted">{starting ? m.experiment_run_starting() : m.experiment_run_wait()}</p>;
}

export function RunPanel({ experiment, head, estimatedLapSec, awaitingBase, hasBase, start, onReview, onNextChange, onOpenExperiment }: RunPanelProps) {
  const { useExperimentRun } = useSetupsHost();
  const { data: latest } = useExperimentRun();
  const { confirm, resume, end, assign, pending, error, act } = useRunControls(start);
  const { setTarget, targetValue, targetLaps, targetValid } = useTargetLaps(estimatedLapSec);
  const [restarting, setRestarting] = useState<number | null>(null);
  const primaryRef = useFocusOnFirstBase(hasBase);

  const { run, otherRun } = splitLatestRun(latest, experiment.id);
  const showStart = isStartOffered(run, restarting, awaitingBase);
  const complete = run != null && isRunComplete(run);

  return (
    <div className="shrink-0 space-y-2">
      <RunAnnouncement run={run} />
      {run && (
        <RunCard
          run={run}
          complete={complete}
          showStart={showStart}
          pending={pending}
          act={act}
          buttonsRef={primaryRef}
          confirm={confirm}
          resume={resume}
          end={end}
          assign={assign}
          onReview={onReview}
          onNextChange={onNextChange}
          onRestart={setRestarting}
        />
      )}
      {showStart && (
        <StartForm
          head={head}
          value={targetValue}
          valid={targetValid}
          pending={pending}
          buttonRef={run ? undefined : primaryRef}
          onChange={setTarget}
          onStart={() => act(() => start.mutate({ experimentId: experiment.id, targetLaps }))}
        />
      )}
      <PendingNotice pending={pending} starting={start.isPending} />
      <RunNotice experiment={experiment} start={start} otherRun={otherRun} showStart={showStart} error={error} onOpenExperiment={onOpenExperiment} />
    </div>
  );
}
