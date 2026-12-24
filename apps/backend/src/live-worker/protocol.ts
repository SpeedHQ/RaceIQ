import type { GameId } from "@raceiq/shared/games/ids";
import type { StrategyHistoryUpdatedMessage } from "@raceiq/shared/racing/live/strategy";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { LiveEngineerDeliveryStatusV3 } from "@raceiq/live-engineer-core/contracts/engineer-contracts";
import type { PipelineEvent } from "@raceiq/event-pipeline";
import type { RemoteLiveState } from "@raceiq/backend-core/telemetry/remote-live-pipeline";
import type { LiveTelemetryUpdate } from "@raceiq/backend-core/runtime/websocket-manager";
import type { WriteLeaseRequest, WriteLeaseResponse } from "@raceiq/db/write-coordination";

export interface LiveWorkerData {
  /** Address clients use for `/ws`; the live socket applies that address's access rules. */
  mainHttpPort: number;
  authenticated: boolean;
  activeExperimentId: number | null;
  liveIssuesEnabled: boolean;
}

export interface SharedMemoryBuffers {
  physics: Buffer;
  graphics: Buffer;
  staticData: Buffer;
}

/** Operations the main thread runs on the worker's pipeline. */
export interface LiveWorkerCalls {
  recoverDeletedSessions(sessionIds: readonly number[]): Promise<boolean>;
  clearStrategyHistory(sessionId: number, driverKey: string): Promise<number>;
  awaitSessionCaptureClosed(sessionId: number): Promise<boolean>;
  getDebugBuffers(): Promise<SharedMemoryBuffers | null>;
}

/** Operations the worker runs on the main thread. */
export interface LiveHostCalls {
  acquireMaintenanceLock(): Promise<number>;
  finalizeSessionResult(sessionId: number, gameId: GameId): Promise<void>;
}

export type CallRequest<Calls> = {
  [Method in keyof Calls]: Calls[Method] extends (...args: infer Args) => Promise<unknown>
    ? { type: "call"; id: number; method: Method; args: Args }
    : never;
}[keyof Calls];
export type CallReply = { type: "reply"; id: number; value: unknown } | { type: "reply"; id: number; error: string };

export interface RelayDemand {
  devTelemetry: boolean;
  devState: boolean;
  devEvents: boolean;
}

export type LogLevel = "debug" | "info" | "warn" | "error";

export type WorkerToMain =
  | WriteLeaseRequest
  | CallReply
  | CallRequest<LiveHostCalls>
  | { type: "ready"; socketPort: number | null }
  | { type: "state"; state: RemoteLiveState; strategySessionId: number | null }
  | { type: "relay"; update: LiveTelemetryUpdate; packets: number; samples: TelemetryPacket[]; devPacket?: TelemetryPacket }
  | { type: "idle" }
  | { type: "notification"; payload: Record<string, unknown> }
  | { type: "dev-state"; payload: Record<string, unknown> }
  | { type: "pipeline-event"; event: PipelineEvent }
  | { type: "strategy-history"; event: StrategyHistoryUpdatedMessage }
  | { type: "dashboard-updated" }
  | { type: "driver-profile-lap"; gameId: GameId }
  | { type: "maintenance-lock-release"; lockId: number }
  | { type: "log"; level: LogLevel; text: string }
  | { type: "stopped" };

export type MainToWorker =
  | WriteLeaseResponse
  | CallReply
  | CallRequest<LiveWorkerCalls>
  | { type: "relay-ack"; demand: RelayDemand }
  | { type: "settings-saved" }
  | { type: "active-experiment"; id: number | null }
  | { type: "live-issues"; enabled: boolean }
  | { type: "engineer-message"; message: LiveEngineerDeliveryStatusV3 }
  | { type: "strategy-history"; event: StrategyHistoryUpdatedMessage }
  | { type: "race-plans"; gameId: GameId }
  | { type: "stop" };
