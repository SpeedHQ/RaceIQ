import type { ILapDetector } from "@raceiq/game-sdk/lap-detection/types";
import type { LiveEngineerDeliveryStatusV3 } from "@raceiq/live-engineer-core/contracts/engineer-contracts";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";

export interface RemoteLiveState {
  session: ILapDetector["session"];
  fuelHistory: ILapDetector["fuelHistory"];
  tireWearHistory: ILapDetector["tireWearHistory"];
  sessionLaps: readonly LapMeta[];
  active: boolean;
  recordingSessionIds: readonly number[];
}

/** The live pipeline of a worker thread, as seen from the main thread. */
export interface RemoteLivePipeline {
  readonly state: RemoteLiveState;
  recoverDeletedSessions(sessionIds: readonly number[]): Promise<boolean>;
  clearStrategyHistory(sessionId: number, driverKey: string): Promise<number>;
  awaitSessionCaptureClosed(sessionId: number): Promise<boolean>;
  setLiveIssuesEnabled(enabled: boolean): void;
  handleLiveEngineerMessage(message: LiveEngineerDeliveryStatusV3): void;
}

let remote: RemoteLivePipeline | null = null;

export function setRemoteLivePipeline(pipeline: RemoteLivePipeline | null): void {
  remote = pipeline;
}

export function getRemoteLivePipeline(): RemoteLivePipeline | null {
  return remote;
}
