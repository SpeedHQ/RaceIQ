import type { MessagePort } from "node:worker_threads";
import type { GameId } from "@raceiq/shared/games/ids";
import type { EngineerBrief, EngineerToolArgs, EngineerToolData, EngineerToolResult } from "@raceiq/shared/racing/live/engineer-questions";
import type { StrategyHistoryUpdatedMessage } from "@raceiq/shared/racing/live/strategy";
import type { PersonalRacingLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { PipelineEvent } from "@raceiq/event-pipeline";
import type { EngineerLapInfo, EngineerLiveTool, EngineerPlan, EngineerQueryContext } from "@raceiq/backend-core/live-strategy/engineer-queries";
import type { ScreenStandingsLivePort } from "@raceiq/backend-core/live-strategy/screen-standings/service";
import type { ExperimentRunEventKind, LiveSessionIdentity } from "@raceiq/backend-core/experiments/run-service";
import type { NativeBindingCandidates, RemoteLiveState, ResolvedNativeBindingCandidate } from "@raceiq/backend-core/telemetry/remote-live-pipeline";
import type { MarkerLapJob } from "@raceiq/backend-core/live-strategy/input-marker-tracker";
import type { MarkerReferenceLap } from "@raceiq/backend-core/live-strategy/input-markers";
import type { RacingLineBuildJob } from "@raceiq/backend-core/racing-line/worker";
import type { HistorySample, LiveTelemetryUpdate } from "@raceiq/backend-core/runtime/websocket-manager";
import type { WriteLeaseRequest, WriteLeaseResponse } from "@raceiq/db/write-coordination";
import type { IRacingSessionSnapshot } from "@raceiq/capture-formats/iracing/source-frame";
import type { LmuLiveContext } from "@raceiq/shared/telemetry/lmu";
import type { UdpCounters } from "../runtime/udp-receiver";

export interface LiveWorkerData {
  /** Address clients use for `/ws`; the live socket applies that address's access rules. */
  mainHttpPort: number;
  authenticated: boolean;
  liveIssuesEnabled: boolean;
  inputs: LiveInputs;
  /** Counts driver binding candidate changes for main and the Online worker. */
  nativeSourceRevisionBuffer: SharedArrayBuffer;
}

/** Games read from shared memory. Forza and F1 arrive over UDP. */
export const NATIVE_GAMES = ["acc", "ac-evo", "iracing", "lmu", "ams2", "raceroom"] as const satisfies readonly GameId[];
export type NativeGame = (typeof NATIVE_GAMES)[number];

export interface UdpAddress {
  port: number;
  hostname: string;
}

/** What the worker should read. Main sends the whole set, so a restarted worker resumes from it. */
export interface LiveInputs {
  games: readonly NativeGame[];
  /** Any registered game main detected, including UDP games. */
  runningGameId: string | null;
  udp: UdpAddress | null;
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
  listNativeBindingCandidates(): Promise<NativeBindingCandidates>;
  resolveNativeBindingCandidate(candidateId: string, expectedBindingRevision: number): Promise<ResolvedNativeBindingCandidate>;
  consumeNativeBindingCandidate(candidateId: string, sourceRevision: number): Promise<void>;
  getDebugBuffers(game: NativeGame): Promise<SharedMemoryBuffers | null>;
  startUdp(address: UdpAddress): Promise<number>;
  stopUdp(): Promise<void>;
  engineerBrief(plan: EngineerPlan | null): Promise<EngineerBrief | null>;
  engineerQuery(tool: EngineerLiveTool, args: EngineerToolArgs[EngineerLiveTool], context: EngineerQueryContext): Promise<EngineerToolResult<EngineerToolData[EngineerLiveTool]>>;
  engineerLapInfo(): Promise<EngineerLapInfo | null>;
  screenStandingsRead: ScreenStandingsLivePort["read"];
  screenStandingsState: ScreenStandingsLivePort["state"];
  screenStandingsQuestion(): Promise<void>;
}

/** Operations the worker runs on the main thread. */
export interface LiveHostCalls {
  acquireMaintenanceLock(): Promise<number>;
  finalizeSessionResult(sessionId: number, gameId: GameId): Promise<void>;
  /** The analysis worker pool belongs to the main thread. */
  buildRacingLine(job: RacingLineBuildJob): Promise<PersonalRacingLine>;
  loadMarkerLap(job: MarkerLapJob): Promise<MarkerReferenceLap | null>;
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
  lmuContext: boolean;
}

export type LogLevel = "debug" | "info" | "warn" | "error";

export type WorkerToMain =
  | WriteLeaseRequest
  | CallReply
  | CallRequest<LiveHostCalls>
  | { type: "ready"; socketPort: number | null }
  | { type: "state"; state: RemoteLiveState; strategySessionId: number | null }
  | { type: "relay"; update: LiveTelemetryUpdate; packets: number; samples: HistorySample[]; devPacket?: TelemetryPacket }
  | { type: "idle" }
  | { type: "notification"; payload: Record<string, unknown> }
  | { type: "dev-state"; payload: Record<string, unknown> }
  | { type: "pipeline-event"; event: PipelineEvent }
  | { type: "strategy-history"; event: StrategyHistoryUpdatedMessage }
  | { type: "dashboard-updated" }
  /** The reading gate or the read request changed. */
  | { type: "screen-standings-changed" }
  | { type: "online-sync" }
  | { type: "native-bindings-changed"; sourceRevision: number }
  | { type: "source-mutation"; sessionId: number; active: boolean }
  | { type: "driver-profile-lap"; gameId: GameId }
  | { type: "maintenance-lock-release"; lockId: number }
  | { type: "experiment-run"; runId: number; kind: ExperimentRunEventKind }
  | { type: "experiment-live-session"; session: LiveSessionIdentity | null }
  | { type: "experiment-in-pits"; inPits: boolean | null }
  | { type: "udp-counters"; counters: UdpCounters }
  | { type: "iracing-logging"; values: Record<string, unknown>; frameTimeMs: number }
  | { type: "iracing-identity"; identity: Pick<IRacingSessionSnapshot, "carId" | "carName" | "trackId" | "trackName"> }
  | { type: "lmu-context"; context: LmuLiveContext }
  | { type: "opponent-source"; id: number; path: string; kind: "live" | "import" }
  | { type: "opponent-source-release"; id: number }
  | { type: "opponent-index"; path: string }
  | { type: "log"; level: LogLevel; text: string }
  | { type: "stopped" };

export type MainToWorker =
  | WriteLeaseResponse
  | CallReply
  | CallRequest<LiveWorkerCalls>
  | { type: "relay-ack"; demand: RelayDemand }
  /** Subscriptions changed; main may not have a relay to acknowledge. */
  | { type: "relay-demand"; demand: RelayDemand }
  | { type: "settings-saved" }
  | { type: "live-issues"; enabled: boolean }
  /** Direct channel to the radio worker; null while there is none. */
  | { type: "radio-port"; port: MessagePort | null }
  | { type: "strategy-history"; event: StrategyHistoryUpdatedMessage }
  | { type: "race-plans"; gameId: GameId }
  | { type: "inputs"; inputs: LiveInputs }
  | { type: "stop" };
