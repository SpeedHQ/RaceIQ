import type { SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { analysisSession, type SessionRun, type SessionStage, type SessionStageKind } from "./events";
import { useSessionsPageHost } from "./host";
import { LapPaceBars } from "./LapPaceBars";
import { RecordGap } from "./RecordGap";
import { SessionCaptureSplitStatus } from "./SessionCaptureSplitStatus";

const STAGE_BORDERS = {
  practice: "border-t-(--session-stage-practice)",
  qualifying: "border-t-(--session-stage-qualifying)",
  race: "border-t-(--session-stage-race)",
  other: "border-t-app-border",
} satisfies Record<SessionStageKind, string>;

type SessionStageCardProps = {
  stage: SessionStage;
  run: SessionRun;
  isOpen: boolean;
  isBlocked: boolean;
  panelId: string;
  wide: boolean;
  record: number | undefined;
  selected: boolean;
  toggleSelection: () => void;
  showRun: (run: SessionRun | undefined) => void;
  refreshProcessingStatus: () => void;
  analyseSession: (session: SessionMeta) => void;
};

function humanizeType(type: string | null | undefined): string {
  return !type || type.toLowerCase() === "unknown" ? "" : type.replace(/[-_]/g, " ").replace(/^\w/, (letter) => letter.toUpperCase());
}

function stageCardClass(kind: SessionStageKind, wide: boolean, isOpen: boolean, isBlocked: boolean): string {
  return `flex min-w-0 flex-col gap-2 ${wide ? "@3xl/workspace:grid @3xl/workspace:grid-cols-[17rem_10rem_minmax(0,1fr)_auto] @3xl/workspace:items-center @3xl/workspace:gap-x-6" : ""} rounded-lg border border-t-2 border-app-border p-3 transition-colors ${STAGE_BORDERS[kind]} ${isOpen ? "bg-app-surface-alt" : "bg-app-surface-alt/40"} ${isBlocked ? "" : "cursor-pointer hover:bg-app-surface-alt"}`;
}

export function SessionStageCard({ stage, run, isOpen, isBlocked, panelId, wide, record, selected, toggleSelection, showRun, refreshProcessingStatus, analyseSession }: SessionStageCardProps) {
  const { m } = useSessionsPageHost();
  const target = analysisSession(run);
  const favorite = run.sessions.find((session) => session.isFavorite) ?? run.sessions[0]!;
  const labels = { practice: m.sessions_event_practice, qualifying: m.sessions_event_qualifying, race: m.sessions_event_race };
  const label = stage.kind === "other" ? humanizeType(target.sessionType) || m.sessions_event_session() : labels[stage.kind]();
  const toggle = () => { if (!isBlocked) showRun(isOpen ? undefined : run); };
  return (
    // oxlint-disable-next-line a11y/noStaticElementInteractions, a11y/useKeyWithClickEvents: the lap-count button is the keyboard control
    <div
      data-session-stage={stage.kind}
      data-state={isOpen ? "open" : "closed"}
      aria-busy={run.sessions.some((session) => session.processing.state === "queued" || session.processing.state === "processing") || undefined}
      onClick={toggle}
      className={stageCardClass(stage.kind, wide, isOpen, isBlocked)}
    >
      <StageHead stage={stage} run={run} label={label} favorite={favorite} selected={selected} toggleSelection={toggleSelection} showRun={showRun} />
      <StageSummary stage={stage} run={run} wide={wide} record={record} isBlocked={isBlocked} />
      <StageFooter run={run} target={target} isOpen={isOpen} isBlocked={isBlocked} panelId={panelId} toggle={toggle} analyseSession={analyseSession} />
      <div className="col-span-full empty:hidden">
        {run.sessions.map((session) => <SessionCaptureSplitStatus key={session.id} status={session.captureSplit} sessionId={session.id} processing={session.processing} onRefreshProcessing={refreshProcessingStatus} />)}
      </div>
    </div>
  );
}

function StageHead({ stage, run, label, favorite, selected, toggleSelection, showRun }: Pick<SessionStageCardProps, "stage" | "run" | "selected" | "toggleSelection" | "showRun"> & { label: string; favorite: SessionMeta }) {
  const { m, FavoriteToggleButton } = useSessionsPageHost();
  return (
    // oxlint-disable-next-line a11y/noStaticElementInteractions: containment prevents card toggle
    <div role="presentation" className="flex items-center gap-2" onClick={(event) => event.stopPropagation()}>
      <input type="checkbox" aria-label={`${m.sessions_event_select()} ${label}`} checked={selected} onChange={toggleSelection} className="h-4 w-4 shrink-0 accent-app-accent" />
      <h3 className="shrink-0 text-sm font-semibold text-app-text">{label}</h3>
      <span className="ml-auto" />
      {stage.runs.length > 1 && <AttemptPicker runs={stage.runs} shown={run} showRun={showRun} />}
      <FavoriteToggleButton target="session" id={favorite.id} isFavorite={Boolean(favorite.isFavorite)} />
    </div>
  );
}

function StageSummary({ stage, run, wide, record, isBlocked }: Pick<SessionStageCardProps, "stage" | "run" | "wide" | "record" | "isBlocked">) {
  const { m, formatLapTime } = useSessionsPageHost();
  return (
    <div className={`flex flex-col gap-2 ${wide ? "@3xl/workspace:contents" : ""}`}>
      <div className="min-w-0">
        <div className="font-mono text-2xl tabular-nums text-app-text">{run.bestLapTime ? formatLapTime(run.bestLapTime) : "—"}</div>
        {run.bestLapTime ? <RecordGap best={run.bestLapTime} record={record} /> : !isBlocked && <p className="text-app-label text-app-text/90">{m.sessions_event_no_time()}</p>}
        <ResultLine session={run.sessions.findLast((session) => session.finishingPosition != null)} kind={stage.kind} />
      </div>
      <LapPaceBars laps={run.laps} best={run.bestLapTime} />
    </div>
  );
}

function StageFooter({ run, target, isOpen, isBlocked, panelId, toggle, analyseSession }: Pick<SessionStageCardProps, "run" | "isOpen" | "isBlocked" | "panelId" | "analyseSession"> & { target: SessionMeta; toggle: () => void }) {
  const { m, Button } = useSessionsPageHost();
  const lapCount = run.sessions.reduce((total, session) => total + (session.lapCount ?? run.laps.filter((lap) => lap.sessionId === session.id).length), 0);
  return (
    <div className="mt-auto flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <button
        type="button"
        disabled={isBlocked}
        aria-expanded={isOpen}
        aria-controls={isOpen ? panelId : undefined}
        onClick={(event) => { event.stopPropagation(); toggle(); }}
        className="font-mono text-xs text-app-text/90 hover:text-app-text disabled:cursor-not-allowed"
      >
        {lapCount} {m.sessions_count_laps()} <span aria-hidden="true">{isOpen ? "▾" : "▸"}</span>
      </button>
      <Button
        variant="app-primary"
        size="app-sm"
        disabled={target.telemetryAvailable === false || target.processing.state !== "ready"}
        title={target.telemetryAvailable === false ? m.sessions_raw_telemetry_removed() : undefined}
        onClick={(event) => { event.stopPropagation(); analyseSession(target); }}
      >
        {m.sessions_analyse_session()}
      </Button>
    </div>
  );
}

const MAX_ATTEMPT_BUTTONS = 5;

function AttemptPicker({ runs, shown, showRun }: { runs: SessionRun[]; shown: SessionRun; showRun: (run: SessionRun) => void }) {
  const { m } = useSessionsPageHost();
  if (runs.length > MAX_ATTEMPT_BUTTONS) {
    return (
      <select aria-label={m.sessions_event_attempt()} value={runs.indexOf(shown)} onChange={(event) => showRun(runs[Number(event.target.value)]!)} className="rounded border border-app-border bg-app-bg px-1.5 py-0.5 font-mono text-xs text-app-text">
        {runs.map((run, index) => <option key={run.sessions[0]!.id} value={index}>{index + 1} / {runs.length}</option>)}
      </select>
    );
  }
  return (
    <div role="group" aria-label={m.sessions_event_attempts()} className="flex gap-1">
      {runs.map((run, index) => (
        <button
          key={run.sessions[0]!.id}
          type="button"
          aria-label={`${m.sessions_event_attempt()} ${index + 1}`}
          aria-pressed={run === shown}
          onClick={() => showRun(run)}
          className={`min-w-6 rounded border px-1.5 py-0.5 font-mono text-xs ${run === shown ? "border-app-accent text-app-accent" : "border-app-border text-app-text/90 hover:border-app-accent"}`}
        >
          {index + 1}
        </button>
      ))}
    </div>
  );
}

/** Only a confirmed result is called a finish; otherwise the position is where the recording last saw the car. */
function ResultLine({ session, kind }: { session: SessionMeta | undefined; kind: SessionStageKind }) {
  const { m } = useSessionsPageHost();
  if (session?.finishingPosition == null || kind === "practice" || kind === "other") return null;
  const position = session.finishingPosition;
  const retirement = session.resultClassification ? { dnf: m.race_result_dnf, retired: m.race_result_retired, disqualified: m.race_result_disqualified, "not-classified": m.race_result_not_classified }[session.resultClassification] : undefined;
  const confirmed = session.resultOutcomeStatus === "confirmed";
  const text = confirmed && retirement ? `${retirement()} · P${position}`
    : confirmed && session.resultClassification === "finished" ? m.sessions_event_finished({ position })
      : m.sessions_event_last_seen({ position });
  return <p className="text-sm text-app-text">{text}</p>;
}
