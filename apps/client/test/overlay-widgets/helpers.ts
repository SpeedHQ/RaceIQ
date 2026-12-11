import type { GameId } from "@raceiq/shared/games/ids";
import type { LiveTelemetryFrameMessageV1, LiveTelemetrySchemaMessageV1 } from "@raceiq/shared/telemetry/live/contracts";

export interface TestChannel { id: string; unit?: string | null; mappingStatus?: string }

export function makeSchema(channels: readonly (string | TestChannel)[], game: GameId = "acc"): LiveTelemetrySchemaMessageV1 {
  return {
    type: "telemetry-schema", protocolVersion: 1, schemaId: "schema", simulator: game, catalogVersion: "v", catalogHash: "h",
    catalogSchemaVersion: "1", parserVersion: "p", resolverVersion: "r", derivationVersion: "d",
    definitions: channels.map((channel) => {
      const item = typeof channel === "string" ? { id: channel } as TestChannel : channel;
      return { semanticId: item.id, unit: item.unit ?? null, mappingStatus: (item.mappingStatus ?? "direct") as never, schemaVersion: "1", limitations: [] };
    }),
  };
}

export function makeFrame(schema: LiveTelemetrySchemaMessageV1, values: unknown[], context: LiveTelemetryFrameMessageV1["context"] = {}): LiveTelemetryFrameMessageV1 {
  return {
    type: "telemetry-frame", protocolVersion: 1, schemaId: schema.schemaId, streamId: "stream", sessionId: 1, sequence: 1,
    observedAt: { domain: "session", milliseconds: 1 }, receivedAtMs: 1, values: values as never[], context,
  };
}
