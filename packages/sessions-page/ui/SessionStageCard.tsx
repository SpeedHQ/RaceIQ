import type { SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { AnalyseButton } from "./AnalyseButton";
import { analysisSession, type SessionRun, type SessionStage } from "./events";
import { m } from "@raceiq/client-platform/messages";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { DotNumber } from "@raceiq/client-ui/dot-number";
import { FavoriteToggleButton } from "./FavoriteToggleButton";
import { LapPaceBars } from "./LapPaceBars";
import { RecordGap } from "./RecordGap";
import { SessionCaptureSplitStatus } from "./SessionCaptureSplitStatus";
import { Position, resultPosition, useRetirementLabel } from "./SessionResultMeta";
import { SessionType, useStageLabel } from "./SessionType";
import { useCountLabels } from "./useCountLabels";

type SessionStageCardProps = {
  stage: SessionStage;
  isOpen: boolean;
  isBlocked: boolean;
  panelId: string | undefined;
  record: number | undefined;
  selected: boolean;
  selectedLaps: ReadonlySet<number>;
  toggleSelection: () => void;
  toggle: () => void;
  refreshProcessingStatus: () => void;
  analyseSession: (session: SessionMeta) => void;
};

/** One stage of an event, summarised by its best attempt. */
export function SessionStageCard({ stage, isOpen, isBlocked, panelId, record, selected, selectedLaps, toggleSelection, toggle, refreshProcessingStatus, analyseSession }: SessionStageCardProps) {
  const run = stage.bestRun;
  return (
    // oxlint-disable-next-line a11y/noStaticElementInteractions, a11y/useKeyWithClickEvents: the lap-count button is the keyboard control
    <div
      data-session-stage={stage.kind}
      data-state={isOpen ? "open" : "closed"}
      data-blocked={isBlocked ? "" : undefined}
      aria-busy={run.sessions.some((session) => session.processing.state === "queued" || session.processing.state === "processing") || undefined}
      onClick={isBlocked ? undefined : toggle}
      className="ses-stage"
    >
      <div className="ses-head">
        <StageTitle run={run} />
        {!isBlocked && <StageTime run={run} record={record} />}
        {run.sessions.map((session) => <SessionCaptureSplitStatus key={session.id} status={session.captureSplit} sessionId={session.id} processing={session.processing} onRefreshProcessing={refreshProcessingStatus} />)}
      </div>
      {!isBlocked && <LapPaceBars laps={run.laps} best={run.bestLapTime} selectedLaps={selectedLaps} />}
      <StageFooter stage={stage} isOpen={isOpen} isBlocked={isBlocked} panelId={panelId} selected={selected} toggleSelection={toggleSelection} toggle={toggle} analyseSession={analyseSession} />
    </div>
  );
}

function StageTitle({ run }: { run: SessionRun }) {
  const retirementLabel = useRetirementLabel();
  const result = run.sessions.findLast((session) => resultPosition(session) !== null);
  const position = resultPosition(result);
  const retirement = retirementLabel(result);
  return (
    <div className="ses-line">
      <SessionType type={run.sessions[0]!.sessionType} />
      {position !== null && <span><Position position={position} />{retirement && <span className="ses-sub"> {retirement}</span>}</span>}
    </div>
  );
}

function StageTime({ run, record }: { run: SessionRun; record: number | undefined }) {
  if (!run.bestLapTime) {
    return <><span className="ses-time">{m.sessions_event_no_time()}</span>{run.laps.length > 0 && <span className="ses-sub">{m.sessions_event_no_time_reason()}</span>}</>;
  }
  return (
    <>
      <span className={`ses-time ${run.bestLapTime === record ? "ses-best" : ""}`}><DotNumber value={formatLapTime(run.bestLapTime)} /></span>
      <span className="ses-sub"><RecordGap best={run.bestLapTime} record={record} /></span>
    </>
  );
}

function StageFooter({ stage, isOpen, isBlocked, panelId, selected, toggleSelection, toggle, analyseSession }: Pick<SessionStageCardProps, "stage" | "isOpen" | "isBlocked" | "panelId" | "selected" | "toggleSelection" | "toggle" | "analyseSession">) {
  const counts = useCountLabels();
  const stageLabel = useStageLabel();
  const run = stage.bestRun;
  const favorite = run.sessions.find((session) => session.isFavorite) ?? run.sessions[0]!;
  const lapCount = run.sessions.reduce((total, session) => total + (session.lapCount ?? run.laps.filter((lap) => lap.sessionId === session.id).length), 0);
  const laps = stage.runs.length > 1 ? `${counts.laps(lapCount)}, ${m.sessions_attempt_count({ count: stage.runs.length })}` : counts.laps(lapCount);
  return (
    <div className="ses-line ses-foot">
      <div>
        <input type="checkbox" aria-label={`${m.sessions_event_select()} ${stageLabel(stage.kind, run.sessions[0]!.sessionType)}`} checked={selected} onChange={toggleSelection} onClick={(event) => event.stopPropagation()} />
        <button type="button" className="ses-link" disabled={isBlocked} aria-expanded={isOpen} aria-controls={isOpen ? panelId : undefined} onClick={(event) => { event.stopPropagation(); toggle(); }}>
          {isOpen ? m.sessions_hide_laps() : laps}
        </button>
      </div>
      <div>
        <span className="ses-star"><FavoriteToggleButton target="session" id={favorite.id} isFavorite={Boolean(favorite.isFavorite)} /></span>
        <AnalyseButton session={analysisSession(run)} analyseSession={analyseSession} />
      </div>
    </div>
  );
}
