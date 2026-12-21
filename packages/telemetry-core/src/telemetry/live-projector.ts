import { createHash } from "node:crypto";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { compileTelemetryResolver } from "./resolver/compile";
import type { CompiledTelemetryResolver, ResolvedValue, SourceTimestampReader, TelemetryFrameView, SemanticSlot } from "@raceiq/shared/telemetry/resolver/contracts";
import { isEngineerSupportedGameId, liveEngineerRequiredSemanticIds, liveRadarSemanticIds, liveSemanticIds } from "./live/semantics";
import type { LiveResolvedSemanticFrame } from "./live/semantic-frame";
import { RACE_ENGINEER_CALLOUT_SEMANTIC_IDS } from "@raceiq/shared/telemetry/live/race-engineer-callout-contract";
import type { LiveRunRoute, LiveTelemetryFrameMessageV1, LiveTelemetrySchemaMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import type { LivePitData, LiveSectorData, LiveSegmentTiming } from "@raceiq/shared/racing/live/types";
import type { TuneIssue } from "@raceiq/shared/racing/tuning/issues";
import type { LiveInputMarkers } from "@raceiq/shared/racing/live/input-markers";
import { lmuSourceTimestamp, lmuTelemetryTimestamp } from "@raceiq/shared/telemetry/lmu-source-time";
import { encodeLiveFrame, encodeLiveSchema } from "./live-wire";
import { encodeLmuContext } from "@raceiq/shared/telemetry/lmu-context";
export interface LiveProjectionInput { packet: TelemetryPacket; /** Native source channels beyond the packet (iRacing CarIdx arrays, session info). */ nativeValues?: Readonly<Record<string, unknown>>; sessionId?: number | null; sectors?: LiveSectorData | null; pit?: LivePitData | null; liveIssues?: readonly TuneIssue[]; inputMarkers?: LiveInputMarkers | null; segments?: LiveSegmentTiming | null; runRoute?: LiveRunRoute | null; receivedAtMs: number; }
export interface LiveTelemetryProjectorOptions { engineerSemanticIds?: readonly string[]; engineerEnabled?: boolean | ((gameId: GameId) => boolean); allowUnsupportedGame?: boolean; }
export interface LiveProjection { schema?: LiveTelemetrySchemaMessageV1; frame?: LiveTelemetryFrameMessageV1; semanticFrame: LiveResolvedSemanticFrame; radarFrame?: LiveResolvedSemanticFrame; }
type StateMap = Record<number, "missing" | "stale" | "invalid" | "not-applicable" | "error">;
type FreshnessMap = Record<number, "stale" | "unknown">;

function observedMilliseconds(gameId: GameId, input: LiveProjectionInput): number {
  const nativeTimestamp = gameId === "lmu" ? lmuTelemetryTimestamp(input.packet) : undefined;
  if (nativeTimestamp?.domain === "session") return nativeTimestamp.milliseconds;
  const lmuFrameTime = gameId === "lmu" ? input.packet.lmuContext?.key.frameTime : undefined;
  if (lmuFrameTime?.domain === "session") return lmuFrameTime.milliseconds;
  return Number.isFinite(input.packet.TimestampMS) ? input.packet.TimestampMS : input.receivedAtMs;
}

function collectStatesAndFreshness(resolved: readonly ResolvedValue<unknown>[]): { states: StateMap; freshness: FreshnessMap } {
  const states: StateMap = {};
  const freshness: FreshnessMap = {};
  resolved.forEach((value, index) => {
    if (value.state !== "ok") states[index] = value.state;
    if (value.freshness !== "fresh") freshness[index] = value.freshness;
  });
  return { states, freshness };
}

function limitationList(limitations: unknown): string[] {
  if (Array.isArray(limitations)) return limitations.filter((limitation): limitation is string => typeof limitation === "string");
  return typeof limitations === "string" ? [limitations] : [];
}

const hash = (parts: readonly string[]) => createHash("sha256").update(parts.join("\0")).digest("hex").slice(0, 32);
const f1SessionSourceTimestamp: SourceTimestampReader<TelemetryPacket> = (packet, sourceChannel) => {
  if (sourceChannel !== "f1.trackLength") return undefined;
  // Both fields originate in the same SESSION packet; this is its native session clock.
  const seconds = packet.f1?.safetyCarStatusUpdatedAt;
  return typeof seconds === "number" && Number.isFinite(seconds) && seconds >= 0
    ? { domain: "session", milliseconds: seconds * 1000 }
    : null;
};

function sourceTimestampReader(gameId: GameId): SourceTimestampReader<TelemetryPacket> | undefined {
  if (gameId === "lmu") return lmuSourceTimestamp;
  return gameId === "f1-2025" ? f1SessionSourceTimestamp : undefined;
}

export class LiveTelemetryProjector {
  private readonly options: LiveTelemetryProjectorOptions;
  constructor(options: LiveTelemetryProjectorOptions = {}) { this.options = options; }
  private resolver: CompiledTelemetryResolver<TelemetryPacket> | null = null;
  private view: TelemetryFrameView<TelemetryPacket> | undefined;
  private gameId: GameId | null = null;
  private sessionId: number | null = null;
  private streamId = "";
  private sequence = -1;
  private schema: LiveTelemetrySchemaMessageV1 | undefined;
  private publicIds: readonly string[] = [];
  private publicSlots: SemanticSlot[] = [];
  private engineerIds: readonly string[] = [];
  private engineerSlots: SemanticSlot[] = [];
  private radarIds: readonly string[] = [];
  private radarSlots: SemanticSlot[] = [];
  private radarValues: ResolvedValue<unknown>[] = [];
  private publicValues: ResolvedValue<unknown>[] = [];
  private engineerValues: ResolvedValue<unknown>[] = [];

  project(input: LiveProjectionInput): LiveProjection {
    const gameId = input.packet.gameId as GameId;
    const sessionId = input.sessionId ?? null;
    if (this.gameId !== gameId || this.sessionId !== sessionId || !this.resolver) this.startStream(gameId, sessionId);
    const resolver = this.resolver!;
    const observedMs = observedMilliseconds(gameId, input);
    const timestampDomain = gameId === "acc" || gameId === "ac-evo" ? "wall-clock" as const : "session" as const;
    const observedAt = { domain: timestampDomain, milliseconds: observedMs } as const;
    const observation = { timestamp: observedAt, updateSequence: BigInt(this.sequence + 1) };
    const native = input.nativeValues ? ({ packet: input.packet, nativeValues: input.nativeValues } as unknown as TelemetryPacket) : input.packet;
    this.view = resolver.createFrameView(native, observation, this.view, sourceTimestampReader(gameId));
    const engineerEnabled = (this.options.allowUnsupportedGame || isEngineerSupportedGameId(gameId)) && (this.options.engineerSemanticIds !== undefined || (typeof this.options.engineerEnabled === "function" ? this.options.engineerEnabled(gameId) : this.options.engineerEnabled ?? true));
    const engineerResolved = engineerEnabled ? this.view.resolveMany(this.engineerSlots, this.engineerValues) : [];
    const radarResolved = this.radarIds.length ? this.view.resolveMany(this.radarSlots, this.radarValues) : undefined;
    const publicResolved = this.view.resolveMany(this.publicSlots, this.publicValues);
    const { states, freshness } = collectStatesAndFreshness(publicResolved);
    if (this.sequence < 0) {
      const { definitions: _oldDefinitions, ...schemaMeta } = this.schema!;
      this.schema = encodeLiveSchema(publicResolved.map((value, index) => ({ semanticId: this.publicIds[index]!, unit: value.unit, mappingStatus: value.mappingStatus, schemaVersion: value.schemaVersion, limitations: limitationList(value.limitations) })), schemaMeta);
    }
    const sequence = this.sequence + 1;
    this.sequence = sequence;
    const opponentSource = gameId === "acc" ? input.packet.acc?.broadcastSource ?? { source: "acc-broadcast" as const, state: "unavailable" as const, reasonCode: "not-connected" } : undefined;
    const frame = encodeLiveFrame({ schemaId: this.schema!.schemaId, streamId: this.streamId, sessionId: this.sessionId, sequence, observedAt, receivedAtMs: input.receivedAtMs, values: publicResolved, ...(Object.keys(states).length ? { states } : {}), ...(Object.keys(freshness).length ? { freshness } : {}), context: { ...(input.sectors ? { sectors: input.sectors } : {}), ...(input.pit ? { pit: input.pit } : {}), ...(input.liveIssues ? { liveIssues: input.liveIssues } : {}), ...(input.inputMarkers ? { inputMarkers: input.inputMarkers } : {}), ...(input.segments ? { segments: input.segments } : {}), ...(input.runRoute ? { runRoute: input.runRoute } : {}), ...(opponentSource ? { opponentSource } : {}) }, ...(gameId === "lmu" && input.packet.lmuContext ? { lmu: encodeLmuContext(input.packet.lmuContext) } : {}) });
    return {
      ...(sequence === 0 ? { schema: this.schema } : {}),
      frame,
      semanticFrame: { simulator: gameId, sessionId: this.sessionId, streamId: this.streamId, sequence, observedAt, ids: this.engineerIds, values: engineerResolved, ...(opponentSource ? { opponentSource } : {}) },
      ...(radarResolved ? { radarFrame: { simulator: gameId, sessionId: this.sessionId, streamId: this.streamId, sequence, observedAt, ids: this.radarIds, values: radarResolved, ...(opponentSource ? { opponentSource } : {}) } } : {}),
    };
  }

  private startStream(gameId: GameId, sessionId: number | null): void {
    this.gameId = gameId; this.sessionId = sessionId; this.sequence = -1; this.view = undefined;
    this.publicIds = liveSemanticIds(gameId);
    const engineerSupported = this.options.allowUnsupportedGame || isEngineerSupportedGameId(gameId);
    this.engineerIds = engineerSupported
      ? (this.options.engineerSemanticIds ? [...this.options.engineerSemanticIds] : [...new Set([...liveEngineerRequiredSemanticIds(gameId), ...RACE_ENGINEER_CALLOUT_SEMANTIC_IDS])])
      : [];
    const enabled = engineerSupported && (this.options.engineerSemanticIds !== undefined || (typeof this.options.engineerEnabled === "function" ? this.options.engineerEnabled(gameId) : this.options.engineerEnabled ?? true));
    if (!enabled) this.engineerIds = [];
    this.radarIds = liveRadarSemanticIds(gameId);
    const compiledIds = [...new Set([...this.publicIds, ...this.engineerIds, ...this.radarIds])];
    this.resolver = compileTelemetryResolver({ simulator: gameId, requested: compiledIds.map((semanticId) => ({ semanticId })), ...(gameId === "f1-2025" ? { staleAfterMs: { "timing.track-length": Number.POSITIVE_INFINITY } } : {}) });
    this.publicSlots = this.publicIds.map((semanticId) => this.resolver!.slot(semanticId)); this.engineerSlots = this.engineerIds.map((semanticId) => this.resolver!.slot(semanticId)); this.radarSlots = this.radarIds.map((semanticId) => this.resolver!.slot(semanticId));
    this.publicValues = new Array(this.publicIds.length); this.engineerValues = new Array(this.engineerIds.length); this.radarValues = new Array(this.radarIds.length);
    const schemaId = hash(["live", "1", gameId, this.resolver.catalogVersion, this.resolver.catalogHash, this.resolver.schemaVersion, this.resolver.parserVersion, this.resolver.resolverVersion, this.resolver.derivationVersion, ...this.publicIds]);
    this.schema = encodeLiveSchema(this.publicIds.map((semanticId) => ({ semanticId, unit: null, mappingStatus: "unavailable", schemaVersion: this.resolver!.schemaVersion, limitations: [] })), { schemaId, simulator: gameId, catalogVersion: this.resolver.catalogVersion, catalogHash: this.resolver.catalogHash, catalogSchemaVersion: this.resolver.schemaVersion, parserVersion: this.resolver.parserVersion, resolverVersion: this.resolver.resolverVersion, derivationVersion: this.resolver.derivationVersion });
    this.streamId = hash(["stream", gameId, sessionId === null ? "none" : String(sessionId), schemaId]);
  }
}
