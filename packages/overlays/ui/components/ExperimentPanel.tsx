import type { ExperimentRunView } from "@raceiq/shared/racing/experiments/run";
import { useExperimentActions } from "../hooks/useExperimentPanel";
import { REJECT_REASON_KEYS, enoughLapsToCompare, experimentRunComplete } from "../lib/experiment-run";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";

type Tone = "warning" | "success" | "info";

const TONE_CLASS: Record<Tone, string> = { warning: "text-status-warning", success: "text-status-success", info: "text-app-accent" };

function statusLine(run: ExperimentRunView): { label: string; badge: string; tone: Tone } {
  if (run.state === "waiting-setup") return { label: m.overlays_experiment_status_waiting(), badge: m.overlays_experiment_badge_waiting(), tone: "warning" };
  if (run.state === "paused") return { label: m.overlays_experiment_status_paused(), badge: m.overlays_experiment_status_paused(), tone: "warning" };
  if (run.state === "ended") return { label: m.overlays_experiment_status_ended(), badge: m.overlays_experiment_status_ended(), tone: "info" };
  if (experimentRunComplete(run)) return { label: m.overlays_experiment_status_complete(), badge: m.overlays_experiment_status_complete(), tone: "info" };
  return { label: m.overlays_experiment_status_recording(), badge: m.overlays_experiment_status_recording(), tone: "success" };
}

function verdictText(run: ExperimentRunView): string | null {
  const version = run.comparedVersion?.label;
  if (run.verdict === "not-enough-data") return m.overlays_experiment_verdict_not_enough();
  if (!version) return null;
  if (run.verdict === "faster") return m.overlays_experiment_verdict_faster({ version });
  if (run.verdict === "slower") return m.overlays_experiment_verdict_slower({ version });
  if (run.verdict === "no-difference") return m.overlays_experiment_verdict_same({ version });
  return null;
}

function pauseText(reason: ExperimentRunView["pauseReason"]): string {
  if (reason === "restarted") return m.overlays_experiment_paused_restarted();
  if (reason === "game-disconnected") return m.overlays_experiment_paused_disconnected();
  return m.overlays_experiment_paused_identity();
}

function averageText(run: ExperimentRunView): string[] {
  return run.verdictDeltaSec === null ? [] : [m.overlays_experiment_average({ seconds: Math.abs(run.verdictDeltaSec).toFixed(3) })];
}

type Summary = { value: string; lines: string[] };

function waitingSummary(run: ExperimentRunView, laps: string): Summary {
  return {
    value: run.version ? m.overlays_experiment_load({ version: run.version.label }) : laps,
    lines: [
      ...run.changes.map((change) => `${change.label} ${change.from === null ? "" : `${change.from} `}→ ${change.to}`),
      ...(run.version?.setupFileName ? [m.overlays_experiment_file({ file: run.version.setupFileName })] : []),
    ],
  };
}

function endedSummary(run: ExperimentRunView, verdict: string | null): Summary {
  if (!enoughLapsToCompare(run)) {
    return { value: m.overlays_experiment_not_enough(), lines: [m.overlays_experiment_not_enough_detail({ clean: run.cleanLaps })] };
  }
  return verdict
    ? { value: verdict, lines: averageText(run) }
    : { value: m.overlays_experiment_run_ended(), lines: [m.overlays_experiment_review({ clean: run.cleanLaps })] };
}

function bestText(run: ExperimentRunView): string {
  const best = run.version?.bestLapSec;
  if (best == null) return m.overlays_experiment_first_lap();
  const compared = run.comparedVersion;
  return compared?.bestLapSec == null
    ? m.overlays_experiment_best({ time: formatLapTime(best) })
    : m.overlays_experiment_best_compared({ time: formatLapTime(best), version: compared.label, compared: formatLapTime(compared.bestLapSec) });
}

function recordingLines(run: ExperimentRunView): string[] {
  const lines = [bestText(run)];
  if (run.lastLap && !run.lastLap.counted) {
    lines.push(m.overlays_experiment_not_counted({ reason: m[REJECT_REASON_KEYS[run.lastLap.reason ?? "unknown"]]() }));
  }
  return lines;
}

function summary(run: ExperimentRunView): Summary {
  const laps = m.overlays_experiment_progress({ clean: run.cleanLaps, target: run.targetLaps });
  const verdict = verdictText(run);
  if (run.state === "waiting-setup") return waitingSummary(run, laps);
  if (run.state === "paused") return { value: laps, lines: [pauseText(run.pauseReason)] };
  if (run.state === "ended") return endedSummary(run, verdict);
  if (experimentRunComplete(run)) return { value: verdict ?? laps, lines: [...averageText(run), m.overlays_experiment_box()] };
  return { value: laps, lines: recordingLines(run) };
}

function endQuestion(run: ExperimentRunView): Summary {
  return {
    value: m.overlays_experiment_end_question(),
    lines: [run.state === "waiting-setup" && run.cleanLaps === 0
      ? m.overlays_experiment_no_laps()
      : (enoughLapsToCompare(run) ? m.overlays_experiment_end_enough : m.overlays_experiment_end_too_few)({ clean: run.cleanLaps, target: run.targetLaps })],
  };
}

type Actions = ReturnType<typeof useExperimentActions>;
interface ActionButtonsProps { run: ExperimentRunView; actions: Actions; menu: boolean; size: "sm" | "app-sm" }

function EndConfirmButtons({ actions, size }: Pick<ActionButtonsProps, "actions" | "size">) {
  return <>
    <Button type="button" size={size} variant="destructive" disabled={actions.pending} onClick={actions.end}>{m.overlays_experiment_end()}</Button>
    <Button type="button" size={size} variant="app-primary" onClick={actions.keepGoing}>{m.overlays_experiment_keep_going()}</Button>
  </>;
}

function RunButtons({ run, actions, menu, size }: ActionButtonsProps) {
  const unconfirmed = run.state === "waiting-setup" ? run.version : null;
  return <>
    {unconfirmed ? <Button type="button" size={size} variant="app-primary" disabled={actions.pending} onClick={actions.confirmSetup}>{m.overlays_experiment_loaded()}</Button> : null}
    {run.state === "paused" ? <Button type="button" size={size} variant="app-primary" disabled={actions.pending} onClick={actions.resume}>{m.common_resume()}</Button> : null}
    <Button type="button" size={size} variant="app-outline" disabled={actions.pending} onClick={actions.askEnd}>{m.overlays_experiment_end()}</Button>
    {menu && unconfirmed ? <span className="text-app-detail text-app-text-muted">{m.overlays_experiment_confirm_hint({ version: unconfirmed.label })}</span> : null}
  </>;
}

function headerBadge(run: ExperimentRunView, menu: boolean): string {
  const status = statusLine(run);
  if (menu) return status.badge;
  return run.version ? `${status.label} · ${run.version.label}` : status.label;
}

/** Run state and actions, shared by the progress widget and the overlay menu tab. */
export function ExperimentPanel({ run, variant, interactive }: { run: ExperimentRunView; variant: "widget" | "menu"; interactive: boolean }) {
  const actions = useExperimentActions(run);
  const menu = variant === "menu";
  const confirming = actions.confirmingEnd;
  const { value, lines } = confirming ? endQuestion(run) : summary(run);
  const size = menu ? "sm" : "app-sm";
  return (
    <section aria-label={m.overlays_experiment_title()} className="flex h-full min-h-0 flex-col gap-1.5 px-3.5 pt-2 pb-3 text-app-text [&_button]:rounded-none">
      <header className="flex items-center justify-between gap-2 text-app-detail">
        <span className="truncate font-medium text-app-text-secondary">{menu ? run.experimentName : m.overlays_experiment_title()}</span>
        <span className={`shrink-0 ${TONE_CLASS[statusLine(run).tone]}`}>{headerBadge(run, menu)}</span>
      </header>
      <div className="min-h-0 flex-1 overflow-hidden">
        <p className="text-xl font-semibold leading-tight">{value}</p>
        {lines.map((line) => <p key={line} className="truncate text-app-detail text-app-text-secondary">{line}</p>)}
        {actions.failure && interactive ? <p role="alert" className="truncate text-app-detail text-status-danger">{actions.failure}</p> : null}
      </div>
      {!confirming && run.state !== "waiting-setup" ? (
        <progress aria-label={m.overlays_experiment_progress({ clean: run.cleanLaps, target: run.targetLaps })} className="h-1.5 w-full shrink-0 appearance-none [&::-webkit-progress-bar]:bg-app-selected [&::-webkit-progress-value]:bg-app-accent" value={Math.min(run.cleanLaps, run.targetLaps)} max={run.targetLaps} />
      ) : null}
      {interactive && run.state !== "ended" ? (
        <div className="pointer-events-auto flex shrink-0 flex-wrap items-center gap-2">
          {confirming ? <EndConfirmButtons actions={actions} size={size} /> : <RunButtons run={run} actions={actions} menu={menu} size={size} />}
        </div>
      ) : null}
    </section>
  );
}
