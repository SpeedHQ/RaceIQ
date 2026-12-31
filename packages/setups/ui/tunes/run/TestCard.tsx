import { type ExperimentRunView, RUN_MIN_CLEAN_LAPS } from "@raceiq/shared/racing/experiments/run";
import type { ReactNode } from "react";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";
import { DotNumber } from "@raceiq/client-ui/dot-number";
import { CARD, CARD_PILL, PRIMARY_PILL, QUIET } from "../../tune/browser/styles";
import { nextRunNumber } from "./RunList";
import { lastLapText, runErrorText, verdictText } from "./run-text";
import { UnassignedLaps } from "./UnassignedLaps";
import type { RunControls } from "./useRunControls";

type Version = NonNullable<ExperimentRunView["version"]>;

function LapProgress({ done, target }: { done: number; target: number }) {
  const text = done >= target ? m.experiment_test_reached({ count: done, target }) : m.experiment_run_progress({ done, target });
  return (
    <>
      <DotNumber value={String(done)} className="text-logbook-figure text-app-text" />
      <p aria-live="polite" className="mt-2.5 text-app-heading text-app-text">{text}</p>
      <progress aria-label={text} value={Math.min(done, target)} max={target} className="mt-2 h-2.5 w-full appearance-none overflow-hidden rounded-full bg-app-selected [&::-webkit-progress-bar]:bg-app-selected [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-app-text [&::-moz-progress-bar]:bg-app-text" />
    </>
  );
}

function Message({ title, note, children }: { title: string; note?: string; children?: ReactNode }) {
  return (
    <>
      <h2 className="text-app-title leading-snug font-semibold text-app-text [overflow-wrap:anywhere]">{title}</h2>
      {note && <p className={QUIET}>{note}</p>}
      {children}
    </>
  );
}

const Actions = ({ children }: { children: ReactNode }) => <div className="flex flex-wrap gap-2">{children}</div>;

function LoadSetup({ run, version, controls }: { run: ExperimentRunView; version: Version; controls: RunControls }) {
  return (
    <Message title={version.setupFileName ? m.experiment_run_load({ version: version.label, file: version.setupFileName }) : m.experiment_run_load_no_file({ version: version.label })} note={m.experiment_test_load_note()}>
      <ul className="grid gap-1">
        {run.changes.map(({ label, from, to }) => <li key={label} className="text-app-subtext text-app-text">{from == null ? m.experiment_run_change_new({ label, to }) : m.experiment_run_change({ label, from, to })}</li>)}
      </ul>
      <Actions><button type="button" className={PRIMARY_PILL} disabled={controls.pending} onClick={controls.confirm}>{m.experiment_run_loaded()}</button></Actions>
    </Message>
  );
}

function pauseText({ pauseReason }: ExperimentRunView): string {
  if (pauseReason === "restarted") return m.experiment_run_paused_restarted();
  return pauseReason === "identity-unknown" ? m.experiment_run_paused_unknown() : m.experiment_run_paused_disconnected();
}

/** The average of the tested version against the one it is compared with. */
function resultNote({ comparedVersion, cleanLaps, verdict, verdictDeltaSec }: ExperimentRunView): string | undefined {
  if (!comparedVersion || cleanLaps < RUN_MIN_CLEAN_LAPS || verdictDeltaSec == null) return undefined;
  const delta = Math.abs(verdictDeltaSec).toFixed(3);
  if (verdict === "faster") return m.experiment_run_average_faster({ delta });
  return verdict === "slower" ? m.experiment_run_average_slower({ delta }) : undefined;
}

interface TestCardProps {
  run: ExperimentRunView;
  controls: RunControls;
  /** Undefined while the test has no laps to review. */
  onReview?: () => void;
  onChangedSetup: () => void;
  onNextChange: () => void;
  onStartAnother: () => void;
}

function EndedMessage({ run, review, onNextChange, onStartAnother }: Pick<TestCardProps, "run" | "onNextChange" | "onStartAnother"> & { review: ReactNode }) {
  return (
    <Message title={verdictText(run)} note={resultNote(run)}>
      {run.endReason === "identity-changed" && <p className="text-app-detail text-status-warning">{m.experiment_run_identity_ended()}</p>}
      <Actions>
        {review}
        <button type="button" className={CARD_PILL} onClick={onNextChange}>{m.experiment_run_next_change()}</button>
        <button type="button" className={CARD_PILL} onClick={onStartAnother}>{m.experiment_run_start_another()}</button>
      </Actions>
    </Message>
  );
}

function InPitsMessage({ run, review, changed }: { run: ExperimentRunView; review: ReactNode; changed: ReactNode }) {
  const { version } = run;
  const again = run.outings.length > 0;
  return (
    <Message title={m.experiment_test_drive_out({ number: nextRunNumber(run) })} note={version ? (again ? m.experiment_test_same_setup : m.experiment_test_counts)({ version: version.label }) : undefined}>
      <Actions>{again && review}{changed}</Actions>
    </Message>
  );
}

function RunMessage({ run, controls, onReview, onChangedSetup, onNextChange, onStartAnother }: TestCardProps) {
  const { version } = run;
  const review = onReview && <button type="button" className={CARD_PILL} onClick={onReview}>{m.experiment_run_review()}</button>;
  if (run.state === "waiting-setup" && version) return <LoadSetup run={run} version={version} controls={controls} />;
  if (run.state === "paused") {
    return (
      <Message title={m.experiment_run_paused()} note={pauseText(run)}>
        <Actions><button type="button" className={PRIMARY_PILL} disabled={controls.pending} onClick={controls.resume}>{m.experiment_run_resume()}</button></Actions>
      </Message>
    );
  }
  if (run.state === "ended") return <EndedMessage run={run} review={review} onNextChange={onNextChange} onStartAnother={onStartAnother} />;
  const changed = version && <button type="button" className={CARD_PILL} onClick={onChangedSetup}>{m.experiment_test_changed_setup()}</button>;
  if (run.inPits) return <InPitsMessage run={run} review={review} changed={changed} />;
  return (
    <>
      <p role="status" className="text-app-subtext text-app-text">{run.lastLap ? lastLapText(run.lastLap, formatLapTime(run.lastLap.lapTimeSec)) : m.review_no_laps_yet()}</p>
      <Actions>{review}{changed}</Actions>
    </>
  );
}

/** Progress of the test and what the driver can do now. */
export function TestCard(props: TestCardProps) {
  const { run, controls } = props;
  return (
    <section aria-label={m.experiment_test_progress()} className={`${CARD} shrink-0 px-4.5 py-3.5`}>
      <LapProgress done={run.cleanLaps} target={run.targetLaps} />
      <div className="mt-3 grid gap-2.5">
        <RunMessage {...props} />
        {!run.version && run.state !== "ended" && <p className={QUIET}>{m.experiment_run_no_setup()}</p>}
        <UnassignedLaps run={run} controls={controls} />
        {controls.pending && <p role="status" className={QUIET}>{m.experiment_run_wait()}</p>}
        {controls.error && <p role="alert" className="text-app-detail text-status-danger">{runErrorText(controls.error)}</p>}
      </div>
    </section>
  );
}

/** The laps of the live session, for games without tests. */
export function StintCard({ laps, target, onReview }: { laps: number; target: number; onReview: () => void }) {
  return (
    <section aria-label={m.experiment_test_progress()} className={`${CARD} shrink-0 px-4.5 py-3.5`}>
      <LapProgress done={laps} target={target} />
      <button type="button" className={`mt-3 ${CARD_PILL}`} disabled={laps === 0} onClick={onReview}>{m.experiment_run_review()}</button>
    </section>
  );
}
