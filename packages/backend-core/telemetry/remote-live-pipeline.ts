import type { ILapDetector } from "@raceiq/game-sdk/lap-detection/types";
import type { NativeBindingCandidateCache } from "@raceiq/game-sdk/lap-detection/native-attribution";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";

export interface RemoteLiveState {
  session: ILapDetector["session"];
  fuelHistory: ILapDetector["fuelHistory"];
  tireWearHistory: ILapDetector["tireWearHistory"];
  sessionLaps: readonly LapMeta[];
  active: boolean;
  recordingSessionIds: readonly number[];
}

export type NativeBindingCandidates = ReturnType<NativeBindingCandidateCache["listCandidates"]>;
export type ResolvedNativeBindingCandidate = ReturnType<NativeBindingCandidateCache["resolveCandidate"]>;

/** The live pipeline of a worker thread, as seen from the main thread. */
export interface RemoteLivePipeline {
  readonly state: RemoteLiveState;
  recoverDeletedSessions(sessionIds: readonly number[]): Promise<boolean>;
  clearStrategyHistory(sessionId: number, driverKey: string): Promise<number>;
  awaitSessionCaptureClosed(sessionId: number): Promise<boolean>;
  setLiveIssuesEnabled(enabled: boolean): void;
  listNativeBindingCandidates(): Promise<NativeBindingCandidates>;
  resolveNativeBindingCandidate(candidateId: string, expectedBindingRevision: number): Promise<ResolvedNativeBindingCandidate>;
  consumeNativeBindingCandidate(candidateId: string, sourceRevision: number): Promise<void>;
}

let remote: RemoteLivePipeline | null = null;

export function setRemoteLivePipeline(pipeline: RemoteLivePipeline | null): void {
  remote = pipeline;
}

export function getRemoteLivePipeline(): RemoteLivePipeline | null {
  return remote;
}
