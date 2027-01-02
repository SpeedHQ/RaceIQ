import { KNOWN_GAME_IDS } from "../../games/ids";
import type { GameId } from "../../games/ids";
import type { LivePitData, LiveSectorData, LiveSegmentTiming } from "../../racing/live/types";
import type { LiveInputMarkers } from "../../racing/live/input-markers";
import type { TuneIssue } from "../../racing/tuning/issues";
import type { MappingStatus } from "../derivations/contracts";
import type { LmuPacketWire } from "../lmu-context";
import type { FreshnessState, ResolutionState } from "../resolver/contracts";
import type { CanonicalTelemetryScalar } from "../replay/contracts";
import type { LiveRadarData } from "./radar";
import type { LiveGapTrendData } from "./gap-trend";
import type { LastPitTires } from "./last-pit-tires";

export const LIVE_TELEMETRY_PROTOCOL_VERSION = 1 as const;
type OpponentSourceStateV1 = "available" | "unavailable" | "stale" | "malformed";
export interface OpponentSourceStatusV1 { source: "acc-broadcast"; state: OpponentSourceStateV1; reasonCode: string; }
export interface LiveTelemetryDefinitionV1 { semanticId: string; unit: string | null; mappingStatus: MappingStatus; schemaVersion: string; limitations: readonly string[]; }
export interface LiveTelemetrySchemaMessageV1 { type: "telemetry-schema"; protocolVersion: 1; schemaId: string; simulator: GameId; catalogVersion: string; catalogHash: string; catalogSchemaVersion: string; parserVersion: string; resolverVersion: string; derivationVersion: string; definitions: readonly LiveTelemetryDefinitionV1[]; }
/** The Time Attack or Sprint route of the free-roam run in progress. */
export interface LiveRunRoute { mapName: string; routeName: string; routeId?: string; }
export interface LiveTelemetryFrameMessageV1 { type: "telemetry-frame"; protocolVersion: 1; schemaId: string; streamId: string; sessionId: number | null; sequence: number; observedAt: { domain: "session" | "wall-clock"; milliseconds: number }; receivedAtMs: number; values: readonly CanonicalTelemetryScalar[]; states?: Readonly<Record<number, Exclude<ResolutionState, "ok">>>; freshness?: Readonly<Record<number, Exclude<FreshnessState, "fresh">>>; context: { sectors?: LiveSectorData; segments?: LiveSegmentTiming; pit?: LivePitData; inputMarkers?: LiveInputMarkers; liveIssues?: readonly TuneIssue[]; runRoute?: LiveRunRoute; /** Read from the game screen. */ practiceTimeLeftS?: number; /** Read from the game screen. */ tireCompound?: "soft" | "medium" | "hard" | "wet"; opponentSource?: OpponentSourceStatusV1 | null; radar?: LiveRadarData | null; gapTrend?: LiveGapTrendData | null; /** Present only for games that report tires at pit stops; empty until a valid reading arrives. */ lastPitTires?: LastPitTires; }; }
type DevChannelV1 = "dev-telemetry" | "dev-state" | "dev-events" | "lmu-context";
export type DevTelemetryControlMessageV1 = { type: "subscribe"; channel: DevChannelV1 } | { type: "unsubscribe"; channel: DevChannelV1 };
export interface DevTelemetrySubscriptionMessageV1 { type: "subscription"; channel: DevChannelV1; subscribed: boolean; error?: "not-available" | "invalid-message"; }
export interface DevTelemetryPacketMessageV1 { type: "dev-telemetry"; protocolVersion: 1; packet: LmuPacketWire; }
export interface DevPipelineEventWireV1 {
  id: string;
  source: string;
  type: string;
  durable: boolean;
  sessionId: number | null;
  lap: number | null;
  createdAt: string;
  payload: unknown;
}
export interface DevPipelineEventMessageV1 { type: "dev-pipeline-event"; event: DevPipelineEventWireV1; }
/** Port of the live worker's telemetry socket; null when frames come only from `/ws`. */
export interface LiveSocketAdvertisementMessageV1 { type: "live-socket"; port: number | null; }
/** Sent on `/ws` by a client that starts or stops reading worker telemetry from the live socket. */
export interface LiveSocketAttachmentMessageV1 { type: "live-socket"; attached: boolean; }
/** How well a dashboard window can play the sector sounds, best first; a blocked page waits for the first click. */
export const SECTOR_SOUND_OUTPUTS = ["desktop", "browser", "blocked"] as const;
export type SectorSoundOutput = (typeof SECTOR_SOUND_OUTPUTS)[number];
/** Sent on `/ws` by a dashboard window; null while its sounds are off. */
export interface SectorSoundOutputMessageV1 { type: "sector-sound-output"; output: SectorSoundOutput | null; }
/** Tells a window whether it is the one that plays the sector sounds. */
export interface SectorSoundOwnerMessageV1 { type: "sector-sound-owner"; owner: boolean; }
const DEV_CHANNELS: readonly unknown[] = ["dev-telemetry", "dev-state", "dev-events", "lmu-context"] satisfies DevChannelV1[];

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" ? value as Record<string, unknown> : undefined;
const scalar = (value: unknown): value is CanonicalTelemetryScalar => {
  if (value === null || typeof value === "boolean" || typeof value === "string") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(scalar);
  if (typeof value === "object") return Object.values(value).every(scalar);
  return false;
};
const sparseStates = (value: unknown): boolean => {
  if (value === undefined) return true;
  const v = record(value);
  const allowed = new Set(["missing", "stale", "invalid", "not-applicable", "error"]);
  return !!v && Object.values(v).every((state) => typeof state === "string" && allowed.has(state));
};
const sparseFreshness = (value: unknown): boolean => {
  if (value === undefined) return true;
  const v = record(value);
  const allowed = new Set(["stale", "unknown"]);
  return !!v && Object.values(v).every((state) => typeof state === "string" && allowed.has(state));
};
const MAPPING_STATUSES: ReadonlySet<unknown> = new Set<MappingStatus>(["direct", "normalized", "derived", "simplified", "unavailable"]);
const isString = (value: unknown): value is string => typeof value === "string";
const isLiveTelemetryDefinition = (definition: unknown): boolean => {
  const d = record(definition);
  return !!d && isString(d.semanticId) && (isString(d.unit) || d.unit === null) && MAPPING_STATUSES.has(d.mappingStatus) &&
    isString(d.schemaVersion) && Array.isArray(d.limitations) && d.limitations.every(isString);
};
const SCHEMA_STRING_FIELDS = [
  "schemaId", "catalogVersion", "catalogHash", "catalogSchemaVersion", "parserVersion", "resolverVersion", "derivationVersion",
] as const;
export function isLiveTelemetrySchemaMessageV1(value: unknown): value is LiveTelemetrySchemaMessageV1 {
  const v = record(value);
  return !!v && v.type === "telemetry-schema" && v.protocolVersion === 1 && SCHEMA_STRING_FIELDS.every((field) => isString(v[field])) &&
    isString(v.simulator) && KNOWN_GAME_IDS.includes(v.simulator as GameId) &&
    Array.isArray(v.definitions) && v.definitions.every(isLiveTelemetryDefinition);
}
const hasValidObservedAt = (value: unknown): boolean => {
  const observed = record(value);
  return !!observed && (observed.domain === "session" || observed.domain === "wall-clock") && finite(observed.milliseconds);
};
const matchesSchema = (v: Record<string, unknown>, schema?: LiveTelemetrySchemaMessageV1): boolean => {
  if (!schema) return true;
  return v.schemaId === schema.schemaId && (v.values as readonly unknown[]).length === schema.definitions.length;
};
export function isLiveTelemetryFrameMessageV1(value: unknown, schema?: LiveTelemetrySchemaMessageV1): value is LiveTelemetryFrameMessageV1 {
  const v = record(value);
  return !!v && v.type === "telemetry-frame" && v.protocolVersion === 1 && isString(v.schemaId) && isString(v.streamId) &&
    (v.sessionId === null || finite(v.sessionId)) && finite(v.sequence) && finite(v.receivedAtMs) && hasValidObservedAt(v.observedAt) &&
    Array.isArray(v.values) && v.values.every(scalar) && sparseStates(v.states) && sparseFreshness(v.freshness) &&
    matchesSchema(v, schema);
}
export function isLiveSocketAdvertisementMessageV1(value: unknown): value is LiveSocketAdvertisementMessageV1 {
  const v = record(value);
  return v?.type === "live-socket" && (v.port === null || Number.isInteger(v.port));
}
export function isLiveSocketAttachmentMessageV1(value: unknown): value is LiveSocketAttachmentMessageV1 {
  const v = record(value);
  return v?.type === "live-socket" && typeof v.attached === "boolean";
}
export function isSectorSoundOutputMessageV1(value: unknown): value is SectorSoundOutputMessageV1 {
  const v = record(value);
  return v?.type === "sector-sound-output" && (v.output === null || SECTOR_SOUND_OUTPUTS.some((output) => output === v.output));
}
export function isSectorSoundOwnerMessageV1(value: unknown): value is SectorSoundOwnerMessageV1 {
  const v = record(value);
  return v?.type === "sector-sound-owner" && typeof v.owner === "boolean";
}
export function isDevTelemetryControlMessageV1(value: unknown): value is DevTelemetryControlMessageV1 {
  const v = record(value);
  return !!v && DEV_CHANNELS.includes(v.channel) && (v.type === "subscribe" || v.type === "unsubscribe");
}
export function isDevTelemetrySubscriptionMessageV1(value: unknown): value is DevTelemetrySubscriptionMessageV1 {
  const v = record(value);
  return !!v && v.type === "subscription" && DEV_CHANNELS.includes(v.channel) && typeof v.subscribed === "boolean" &&
    (v.error === undefined || v.error === "not-available" || v.error === "invalid-message");
}
export function isDevTelemetryPacketMessageV1(value: unknown): value is DevTelemetryPacketMessageV1 {
  const v = record(value);
  const packet = record(v?.packet);
  return !!v && v.type === "dev-telemetry" && v.protocolVersion === 1 && !!packet &&
    typeof packet.gameId === "string" && KNOWN_GAME_IDS.includes(packet.gameId as GameId) && finite(packet.TimestampMS);
}
