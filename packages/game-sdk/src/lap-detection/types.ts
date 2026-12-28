/**
 * Shared contract for lap detector implementations. Games choose their
 * detector through the server adapter factory; implementations may use
 * protocol-specific detectors or shared detector state machines.
 */
import type { DbAdapter } from "../telemetry/pipeline-ports";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { LapDetectorPolicy } from "@raceiq/telemetry-core/processor/lap-policy";
import type { TraceLogger } from "../runtime/trace-logger";

// Re-export all event/state types so callers only need one import point
export type {
  SessionState,
  LapSavedEvent,
  LapSavedNotification,
  LapCompleteEvent,
  LapFuelData,
  LapTireWearData,
} from "./detector";

import type {
  SessionState,
  LapSavedEvent,
  LapSavedNotification,
  LapCompleteEvent,
  LapFuelData,
  LapTireWearData,
} from "./detector";

import type {
  DetectorOwnershipState,
  DetectorOwnershipTransition,
  DetectorOwnershipWindow,
} from "@raceiq/telemetry-core/processor/ordinal-engine";

export type { DetectorOwnershipState, DetectorOwnershipTransition, DetectorOwnershipWindow };
export type LapOwnershipTransition = DetectorOwnershipTransition;
export interface LapOwnershipSource {
  getOwnershipState(): DetectorOwnershipState;
  subscribeOwnership(listener: (transition: LapOwnershipTransition) => void): () => void;
}


/** Optional event callbacks available to every detector implementation. */
export interface LapDetectorCallbacks {
  onLapSaved?: (event: LapSavedEvent | LapSavedNotification) => void;
  onSessionStart?: (session: SessionState) => void | Promise<void>;
  /** Every closed recorded lap, including invalid/pit laps, before onLapSaved. Partial tails are excluded. */
  onLapComplete?: (event: LapCompleteEvent) => void;
}

/** Unified constructor options accepted by all lap detector implementations. */
export interface LapDetectorOptions {
  db: DbAdapter;
  callbacks?: LapDetectorCallbacks;
  /** Bypass an implementation's packet-rate guard when supported (used in tests). */
  bypassPacketRateFilter?: boolean;
  policy?: LapDetectorPolicy;
  /** Optional structured trace sink for capture diagnostics. */
  logger?: TraceLogger;
}


/** Common interface implemented by all lap detector variants. */
export interface ILapDetector {
  readonly detectorId: string;
  readonly session: SessionState | null;
  /** Completion context may finish a lap but does not own the next lap. */
  feed(packet: TelemetryPacket, rawByteOffset?: number, rawOrdinal?: number, completionContextOnly?: boolean): Promise<void>;
  /** Rolling fuel data when the detector tracks per-lap consumption. */
  readonly fuelHistory?: LapFuelData[];
  /** Rolling tire-wear data when the detector tracks per-lap wear. */
  readonly tireWearHistory?: LapTireWearData[];
  /** Flush a stale in-progress lap when the detector supports timeout finalization. */
  flushStaleLap?(): Promise<void>;
  /** Flush any in-progress lap at end-of-stream as an invalid incomplete lap. */
  flushIncompleteLap?(): Promise<void>;
  /** Deliver a completed lap still waiting for its reported time, without ending the in-progress lap. */
  settlePendingLap?(): Promise<void>;
  /** Persist a replaceable incomplete-lap snapshot while telemetry is paused. */
  snapshotIncompleteLap?(): Promise<void>;
  /** Finalize current session immediately (e.g., when game disconnects). */
  finalizeCurrentSession?(): Promise<void>;
  /**
   * Overwrite the current in-progress lap's byte offset. Called by the
   * pipeline when the session recorder is created mid-feed and the first
   * packet is retroactively written — without this, lap 1's byte offset is
   * stuck at null.
   */
  setCurrentLapByteOffset?(offset: number, rawOrdinal?: number): void;
  observeSourceRecord?(offset: number, endOffset: number, ordinal: number): void;
  drainOwnershipTransitions?(): LapOwnershipTransition[];
  /** Whether this source record may begin or reset a lap; queried before recording bytes. */
  shouldCheckpointBeforeWrite(packet: TelemetryPacket): boolean;
  /** Treat the first observed lap as complete rather than an attach-mid-lap fragment. */
  expectCompleteLapStart?(): void;
  /** Return implementation-specific debug state for the dev panel. */
  getDebugState?(): Record<string, unknown>;
}

/** Factory function type — each game adapter provides one of these. */
export type LapDetectorFactory = (opts: LapDetectorOptions) => ILapDetector;
