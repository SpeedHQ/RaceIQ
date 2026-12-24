import { sessionStageKind, type SessionStageKind } from "./events";
import { useSessionsPageHost } from "./host";

function humanizeType(type: string | null | undefined): string {
  return !type || type.toLowerCase() === "unknown" ? "" : type.replace(/[-_]/g, " ").replace(/^\w/, (letter) => letter.toUpperCase());
}

export function useStageLabel(): (kind: SessionStageKind, type?: string | null) => string {
  const { m } = useSessionsPageHost();
  return (kind, type) => {
    if (kind === "practice") return m.sessions_event_practice();
    if (kind === "qualifying") return m.sessions_event_qualifying();
    if (kind === "race") return m.sessions_event_race();
    return humanizeType(type) || m.sessions_event_session();
  };
}

/** The colour tick and name of a session type; the exact type the game reported is the tooltip. */
export function SessionType({ type, label }: { type?: string | null; label?: string }) {
  const stageLabel = useStageLabel();
  const kind = sessionStageKind(type);
  return <span className="ses-type" data-session-type={type ?? ""} data-kind={kind} title={humanizeType(type) || undefined}><i />{label ?? stageLabel(kind, type)}</span>;
}
