import type { SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { sessionStageKind } from "./events";
import { useSessionsPageHost } from "./host";

/** A position is only a result for qualifying and races. */
export function resultPosition(session: SessionMeta | undefined): number | null {
  const kind = sessionStageKind(session?.sessionType);
  return kind === "race" || kind === "qualifying" ? session?.finishingPosition ?? null : null;
}

/** Why a confirmed result is not a finish, or null. */
export function useRetirementLabel(): (session: SessionMeta | undefined) => string | null {
  const { m } = useSessionsPageHost();
  return (session) => {
    if (session?.resultOutcomeStatus !== "confirmed") return null;
    switch (session.resultClassification) {
      case "dnf": return m.race_result_dnf();
      case "retired": return m.race_result_retired();
      case "disqualified": return m.race_result_disqualified();
      case "not-classified": return m.race_result_not_classified();
      default: return null;
    }
  };
}

function PositionChange({ session, position }: { session: SessionMeta; position: number }) {
  const { m } = useSessionsPageHost();
  const retirement = useRetirementLabel()(session);
  if (retirement) return <small>{retirement}</small>;
  const grid = session.qualifyingPosition;
  if (grid == null || sessionStageKind(session.sessionType) !== "race") {
    return session.resultOutcomeStatus === "confirmed" ? null : <small>{m.sessions_result_last_seen()}</small>;
  }
  if (grid === position) return <small>{m.sessions_result_held()}</small>;
  return grid > position
    ? <small className="ses-up">{m.sessions_result_gained({ count: grid - position })}</small>
    : <small className="ses-down">{m.sessions_result_lost({ count: position - grid })}</small>;
}

export function Position({ position }: { position: number }) {
  return <span className="ses-pos" data-place={position}>P{position}</span>;
}

export function SessionResultMeta({ session }: { session: SessionMeta }) {
  const position = resultPosition(session);
  if (position === null) return null;
  return <><Position position={position} /><PositionChange session={session} position={position} /></>;
}
