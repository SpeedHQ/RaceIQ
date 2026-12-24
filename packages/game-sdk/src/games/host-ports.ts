import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { TraceLogger } from "../runtime/trace-logger";

/** Raw frame, stored offset, or frame with capture-prefix callbacks for the packet being processed. */
export type PacketSourceReference = Buffer | { rawOffset: number } | {
  frame: Buffer;
  capturePrefixRecords: () => readonly Buffer[];
  captureSessionContextRecords?: () => readonly Buffer[];
  acknowledgeRecorded: () => void;
};

/**
 * Host-supplied ingress for native telemetry sources. Game packages parse and
 * normalize their own frames; the host (backend) owns the packet registry,
 * pipeline, and lap-detector singletons behind this port.
 */
export interface GameIngestPort {
  /** Parse a raw source frame through the registered game adapter. */
  parsePacket(buf: Buffer, timestampMs?: number): TelemetryPacket | null;
  /** Feed a parsed packet (and its raw source frame) into the live pipeline. */
  processPacket(packet: TelemetryPacket, source?: PacketSourceReference, frameTimeMs?: number): Promise<void>;
  /** Parse a raw source frame and publish it to live clients without capture, lap detection, or session persistence. */
  publishLiveFrame(buf: Buffer, frameTimeMs?: number): Promise<void>;
  /** Reset mutable parser state and its replay anchor at an explicit source boundary. */
  resetParserState(gameId: string): void;
  /** Track ingress for frame-local parsers that bypass `parsePacket`. */
  trackFrameLocalParserInput(gameId: string, frame: Buffer, timestampMs?: number, deferCapture?: boolean): number | null;
  /** Drop active-driver evidence held by the parser without resetting other parser state. */
  invalidateParserDriverEvidence(gameId: GameId, timestampMs?: number): void;
  /** Drop pending driver bindings when the native source loses its evidence. */
  invalidateNativeBindingCandidates(gameId: GameId, receivedAtMs: number): void;
  /** Finalize the active session when it belongs to `gameId`. */
  finalizeActiveSession(gameId: GameId): Promise<void>;
}

/** Host-supplied persistence for car/track names discovered from a running game. */
export interface DiscoveredIdentityPort {
  registerCar(gameId: string, carId: string, name: string): Promise<void>;
  registerTrack(gameId: string, trackId: string, name: string): Promise<void>;
  getCarName(gameId: string, carId: string): Promise<string | undefined>;
  getTrackName(gameId: string, trackId: string): Promise<string | undefined>;
}

export interface GameHostPorts {
  ingest: GameIngestPort;
  identities: DiscoveredIdentityPort;
  /** Optional structured trace sink for capture diagnostics. */
  logger?: TraceLogger;
}

/** Sources constructed without ports can only run with every dependency overridden. */
export function requireHostPort<K extends "ingest" | "identities">(
  ports: GameHostPorts | undefined,
  key: K,
  consumer: string,
): GameHostPorts[K] {
  const port = ports?.[key];
  if (!port) throw new Error(`${consumer} requires host ports.${key}`);
  return port;
}
