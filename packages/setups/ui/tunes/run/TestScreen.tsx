import type { ExperimentRunView } from "@raceiq/shared/racing/experiments/run";
import { parseUtcTimestamp } from "@raceiq/frontend-pure/utc-date";
import { Sparkles, X } from "lucide-react";
import { type ComponentType, type ReactNode, useMemo, useState } from "react";
import type { Experiment, ExperimentGameId, ExperimentVersion } from "../../../contracts";
import { m } from "@raceiq/client-platform/messages";
import { useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { type ComparedVersion, countedLaps, versionFigures } from "@raceiq/session-analyse/ui";
import { useExperimentVersionSummary } from "../../queries/experiments";
import { PAGE_PILL } from "../../tune/browser/styles";
import { LiveTestDashboard, type TestedVersion } from "../LiveTestDashboard";
import { PAGE_CLASS, PageHeader } from "../PageHeader";
import type { TrackPanelProps } from "../track-panel";
import type { ExperimentLaps } from "../useExperimentLaps";
import { runStateLabel } from "./run-text";
import { StintCard, TestCard } from "./TestCard";
import { useRunControls } from "./useRunControls";

const DEFAULT_TARGET_LAPS = 3;

function useComparedVersion(experimentId: number, version: { id: number } | null | undefined, label: string, laps: ExperimentLaps) {
  const summary = useExperimentVersionSummary(experimentId, version?.id).data;
  const versionLaps = laps.of(version?.id).laps;
  return useMemo(() => {
    const counted = countedLaps(versionLaps, summary);
    const compared: ComparedVersion = { label, figures: versionFigures(counted, summary) };
    return { counted, compared, laps: versionLaps };
  }, [versionLaps, summary, label]);
}

/** The run being driven, or the last one with laps while the car stands in the pits. Numbers restart with every test. */
function useTestedVersion(run: ExperimentRunView | null, experimentId: number, versions: readonly ExperimentVersion[], laps: ExperimentLaps): TestedVersion | null {
  const version = run?.version;
  const compared = run?.comparedVersion;
  const comparedNumber = versions.find(({ id }) => id === compared?.id)?.version;
  const current = useComparedVersion(experimentId, version, version?.label ?? "", laps);
  const base = useComparedVersion(experimentId, compared, comparedNumber == null ? (compared?.label ?? "") : m.experiment_test_version({ number: comparedNumber }), laps);
  const { metricsById } = laps;
  return useMemo(() => {
    if (!run) return null;
    const runNumber = run.state === "recording" && !run.inPits ? run.outing : (run.outings.at(-1)?.number ?? run.outing);
    const startedAt = parseUtcTimestamp(run.startedAt).getTime();
    return {
      run,
      runNumber,
      laps: current.laps.filter((lap) => lap.experimentOuting === runNumber && parseUtcTimestamp(lap.createdAt).getTime() >= startedAt),
      counted: current.counted,
      current: current.compared,
      base: run.comparedVersion ? base.compared : null,
      metricsById,
    };
  }, [run, current, base, metricsById]);
}

function badgeText(run: ExperimentRunView): string {
  if (run.state !== "recording") return runStateLabel(run);
  return run.inPits ? m.pit_call_in_pit() : m.experiment_test_recording({ number: run.outing });
}

function StateBadge({ run }: { run: ExperimentRunView }) {
  const recording = run.state === "recording" && !run.inPits;
  const waiting = run.state === "waiting-setup" || run.state === "paused";
  return (
    <span role="status" className={`inline-flex items-center gap-2 rounded-full bg-app-card-raised px-3 py-1 text-app-detail font-medium ${recording ? "text-status-success" : waiting ? "text-status-warning" : "text-app-text"}`}>
      {recording && <i aria-hidden="true" className="size-2 rounded-full bg-status-success" />}
      {badgeText(run)}
    </span>
  );
}

interface TestScreenProps {
  TrackPanel: ComponentType<TrackPanelProps>;
  gameId: ExperimentGameId;
  experiment: Experiment;
  /** Null for games without tests: the screen then follows the live session. */
  run: ExperimentRunView | null;
  versions: ExperimentVersion[];
  subtitle: string;
  laps: ExperimentLaps;
  chat: ReactNode;
  notices?: ReactNode;
  onBack: () => void;
  onReview: (search: { versionId?: number; laps?: string }) => void;
  onChangedSetup: () => void;
  onNextChange: () => void;
}

/** The only place with test controls. It is the same for every run, and it follows the test without a click. */
export function TestScreen({ TrackPanel, gameId, experiment, run, versions, subtitle, laps, chat, notices, onBack, onReview, onChangedSetup, onNextChange }: TestScreenProps) {
  const [chatOpen, setChatOpen] = useState(false);
  const controls = useRunControls(run);
  const tested = useTestedVersion(run, experiment.id, versions, laps);
  const sessionLaps = useTelemetryStore((state) => state.sessionLaps);
  const version = versions.find((test) => test.id === run?.version?.id);

  const reviewSearch = run?.version ? (run.outings.length > 0 ? { versionId: run.version.id } : undefined) : run && run.unassignedLapIds.length > 0 ? { laps: run.unassignedLapIds.join(",") } : undefined;
  return (
    <div className={PAGE_CLASS}>
      <PageHeader title={run?.version?.label ?? experiment.name} subtitle={[version && m.experiment_test_version({ number: version.version }), subtitle].filter(Boolean).join(", ")} back={{ label: m.review_back_to_experiment(), onClick: onBack }}>
        {run && <StateBadge run={run} />}
        {run && run.state !== "ended" && <button type="button" className={PAGE_PILL} disabled={controls.pending} onClick={controls.end}>{m.experiment_test_finish()}</button>}
        <button type="button" className={`${PAGE_PILL} aria-expanded:bg-app-selected`} aria-expanded={chatOpen} onClick={() => setChatOpen((open) => !open)}>
          <Sparkles aria-hidden="true" className="size-4" />
          {m.ai_chat_title()}
        </button>
      </PageHeader>
      {notices}
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        <LiveTestDashboard TrackPanel={TrackPanel} gameId={gameId} trackId={experiment.trackId ?? null} tested={tested}>
          {run ? (
            <TestCard run={run} controls={controls} onReview={reviewSearch && (() => onReview(reviewSearch))} onChangedSetup={onChangedSetup} onNextChange={onNextChange} onStartAnother={onBack} />
          ) : (
            <StintCard laps={sessionLaps.length} target={experiment.lapTarget ?? DEFAULT_TARGET_LAPS} onReview={() => onReview({ laps: sessionLaps.map((lap) => lap.id).join(",") })} />
          )}
        </LiveTestDashboard>
        {chatOpen && (
          <aside aria-label={m.ai_chat_title()} className="absolute inset-y-0 right-0 z-20 flex max-h-[80cqh] w-full flex-col bg-app-bg @min-[1000px]/workspace:max-h-none @min-[1000px]/workspace:w-[calc((100%-28px)*5/17)] @min-[1000px]/workspace:min-w-[290px]">
            <button type="button" aria-label={m.ai_chat_close()} title={m.ai_chat_close()} onClick={() => setChatOpen(false)} className={`mb-2 w-[38px] self-end !px-0 ${PAGE_PILL}`}><X aria-hidden="true" className="size-4" /></button>
            {chat}
          </aside>
        )}
      </div>
    </div>
  );
}
