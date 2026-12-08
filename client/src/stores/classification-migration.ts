import { createStore, useSelector } from "@tanstack/react-store";
import type { ClassificationMigrationRecording, ClassificationMigrationStatus } from "@raceiq/shared/racing/laps/classification-migration";

export type ClassificationMigrationDismissal = {
  dismissedRevision: number | null;
  dismissedTerminalResult: string | null;
  /** Version of the running migration the dismissal covers until it reaches a terminal status. */
  dismissedRunVersion: number | null;
};

export type ClassificationMigrationState = ClassificationMigrationDismissal & {
  status: ClassificationMigrationStatus | null;
  recordings: ClassificationMigrationRecording[];
  recordingsLoaded: boolean;
  error: string | null;
  retrying: string[];
};

const DISMISSAL_KEY = "raceiq-classification-migration-dismissal";
const NO_DISMISSAL: ClassificationMigrationDismissal = { dismissedRevision: null, dismissedTerminalResult: null, dismissedRunVersion: null };

export function readPersistedClassificationMigrationDismissal(): ClassificationMigrationDismissal {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(DISMISSAL_KEY) ?? "null");
    if (!parsed || typeof parsed !== "object") return NO_DISMISSAL;
    const { dismissedRevision, dismissedTerminalResult, dismissedRunVersion } = parsed as Record<string, unknown>;
    return {
      dismissedRevision: typeof dismissedRevision === "number" ? dismissedRevision : null,
      dismissedTerminalResult: typeof dismissedTerminalResult === "string" ? dismissedTerminalResult : null,
      dismissedRunVersion: typeof dismissedRunVersion === "number" ? dismissedRunVersion : null,
    };
  } catch {
    return NO_DISMISSAL;
  }
}

function terminalSummary(status: ClassificationMigrationStatus) {
  return [status.version, status.status, status.total, status.completed, status.limited, status.failed];
}

function terminalResult(status: ClassificationMigrationStatus, recordings: ClassificationMigrationRecording[]): string {
  const results = recordings.map(({ recordingId, state, reason, retryable }) => [recordingId, state, reason, retryable] as const)
    .sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify([terminalSummary(status), results]);
}

const restoredDismissal = readPersistedClassificationMigrationDismissal();
const initial: ClassificationMigrationState = { status: null, recordings: [], recordingsLoaded: false, error: null, retrying: [], ...restoredDismissal };
export const classificationMigrationStore = createStore(initial);

let persistedDismissal = JSON.stringify(restoredDismissal);
classificationMigrationStore.subscribe(() => {
  const { dismissedRevision, dismissedTerminalResult, dismissedRunVersion } = classificationMigrationStore.get();
  const serialized = JSON.stringify({ dismissedRevision, dismissedTerminalResult, dismissedRunVersion });
  if (serialized === persistedDismissal) return;
  persistedDismissal = serialized;
  try {
    localStorage.setItem(DISMISSAL_KEY, serialized);
  } catch {
    // Storage can be full or blocked; the dismissal still applies for this page.
  }
});

export const classificationMigrationActions = {
  applyStatus(status: ClassificationMigrationStatus) {
    classificationMigrationStore.setState((state) => {
      if (status.revision < (state.status?.revision ?? -1)) return state;
      // Dismissing an active run also dismisses its later progress and completion,
      // including after a page reload. A subsequent run remains visible because the
      // dismissal ends once the dismissed run reports a terminal status.
      const continuedDismissal = state.dismissedRunVersion === status.version && status.revision >= (state.dismissedRevision ?? Infinity);
      const dismissedRevision = continuedDismissal ? status.revision : state.dismissedRevision;
      const dismissedRunVersion = continuedDismissal && status.status === "running" ? status.version : null;
      const dismissedTerminalResult = status.status === "running"
        ? null
        : continuedDismissal
          ? terminalResult(status, state.recordings)
          : state.dismissedTerminalResult;
      return { ...state, status, dismissedRevision, dismissedRunVersion, dismissedTerminalResult };
    });
  },
  applyRecordings(revision: number, recordings: ClassificationMigrationRecording[]) {
    classificationMigrationStore.setState((state) => {
      if (revision < (state.status?.revision ?? -1)) return state;
      if (state.status && revision !== state.status.revision) return state;
      return {
        ...state,
        recordings,
        recordingsLoaded: true,
        dismissedTerminalResult: state.status && state.status.status !== "running" && state.dismissedRevision === revision
          ? terminalResult(state.status, recordings)
          : state.dismissedTerminalResult,
      };
    });
  },
  setError(error: string) { classificationMigrationStore.setState((state) => ({ ...state, error })); },
  clearError() { classificationMigrationStore.setState((state) => ({ ...state, error: null })); },
  dismiss(revision: number) {
    classificationMigrationStore.setState((state) => ({
      ...state,
      dismissedRevision: revision,
      dismissedRunVersion: state.status?.revision === revision && state.status.status === "running" ? state.status.version : state.dismissedRunVersion,
      dismissedTerminalResult: state.status?.revision === revision && state.status.status !== "running"
        ? terminalResult(state.status, state.recordings)
        : state.dismissedTerminalResult,
    }));
  },
  setRetrying(recordingId: string, retrying: boolean) {
    classificationMigrationStore.setState((state) => ({ ...state, retrying: retrying ? [...new Set([...state.retrying, recordingId])] : state.retrying.filter((id) => id !== recordingId) }));
  },
};

export function isClassificationMigrationDismissed(state: ClassificationMigrationState): boolean {
  const status = state.status;
  if (!status || status.status === "idle") return false;
  if (state.dismissedRevision === status.revision) return true;
  if (status.status === "running" || state.dismissedTerminalResult === null) return false;
  // Recordings arrive after the status on page load; until then compare only the run summary.
  if (!state.recordingsLoaded) return JSON.stringify((JSON.parse(state.dismissedTerminalResult) as unknown[])[0]) === JSON.stringify(terminalSummary(status));
  return state.dismissedTerminalResult === terminalResult(status, state.recordings);
}

export function useClassificationMigration<T>(selector: (state: ClassificationMigrationState) => T): T {
  return useSelector(classificationMigrationStore, selector, { compare: Object.is });
}
