import type { ExperimentRunView, RunGameId } from "@raceiq/shared/racing/experiments/run";

/** Published only after the change it describes is committed. */
export type ExperimentRunEvent =
  | { kind: "updated" | "started" | "lap-counted" | "lap-rejected" | "target-reached"; run: ExperimentRunView }
  | { kind: "setup-found"; experimentId: number; gameId: RunGameId; fileName: string };

type Listener = (event: ExperimentRunEvent) => void;
const listeners = new Set<Listener>();

export function onExperimentRunEvent(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function publishExperimentRunEvent(event: ExperimentRunEvent): void {
  for (const listener of listeners) listener(event);
}
