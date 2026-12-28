import type { QueryClient } from "@tanstack/react-query";

export function invalidateExperimentVersions(qc: QueryClient, sessionId: number): void {
  qc.invalidateQueries({ queryKey: ["experiment", sessionId] });
  qc.invalidateQueries({ queryKey: ["experiment-tests", sessionId] });
  qc.invalidateQueries({ queryKey: ["experiment-chat-history", sessionId] });
}
