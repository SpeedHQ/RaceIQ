import type { SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";

export function AnalyseButton({ session, primary, analyseSession }: { session: SessionMeta; primary?: boolean; analyseSession: (session: SessionMeta) => void }) {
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
