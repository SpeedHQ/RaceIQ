import type { SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { useSessionsPageHost } from "./host";

export function AnalyseButton({ session, primary, analyseSession }: { session: SessionMeta; primary?: boolean; analyseSession: (session: SessionMeta) => void }) {
  const { m, Button } = useSessionsPageHost();
  const isRemoved = session.telemetryAvailable === false;
  return (
    <Button
      className={`ses-btn ${primary ? "ses-pri" : ""}`}
      aria-label={m.sessions_analyse_session()}
      disabled={isRemoved || session.processing.state !== "ready"}
      title={isRemoved ? m.sessions_raw_telemetry_removed() : undefined}
      onClick={(event) => {
        event.stopPropagation();
        analyseSession(session);
      }}
    >
      {m.sessions_analyse()}
    </Button>
  );
}
