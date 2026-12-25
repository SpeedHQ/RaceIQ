import type { OverlayHostStatus } from "@raceiq/overlays/contracts";
import { queryClient } from "@raceiq/client-platform/query/queryClient";
import type { DevPipelineEventMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import { isDevTelemetryPacketMessageV1, isDevTelemetrySubscriptionMessageV1, isLiveTelemetryFrameMessageV1, isLiveTelemetrySchemaMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import { devTelemetryStore } from "@raceiq/client-platform/stores/dev-telemetry";
import { devEventsStore } from "@raceiq/live-engineer/ui";
import { telemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { decodeLmuPacket, isLmuLiveContextWire } from "@raceiq/shared/telemetry/lmu-context";
type TypedMessage = { type: string } & Record<string, unknown>;

const typedHandlers: Record<string, (message: TypedMessage) => boolean> = {
  "opponent-recording-failed": (message) => {
    telemetryStore.actions.setOpponentRecordingError(typeof message.error === "string" ? message.error : "Unknown error");
    return true;
  },
  "lmu-context": (message) => {
    if (!isLmuLiveContextWire(message.lmu)) return false;
    telemetryStore.actions.setLmuLiveContext(message.lmu);
    return true;
  },
  "overlay-layout-updated": () => {
    void queryClient.invalidateQueries({ queryKey: ["overlays", "layout"] });
    return true;
  },
  "overlay-presets-updated": () => {
    void queryClient.invalidateQueries({ queryKey: ["overlays", "presets"] });
    return true;
  },
  "overlay-host-status": (message) => {
    if (!("status" in message)) return false;
    queryClient.setQueryData(["overlays", "host"], message.status as OverlayHostStatus);
    return true;
  },
};

function handleTypedMessage(data: unknown): boolean {
  if (data === null || typeof data !== "object" || !("type" in data) || typeof data.type !== "string") return false;
  const handler = Object.hasOwn(typedHandlers, data.type) ? typedHandlers[data.type] : undefined;
  return handler ? handler(data as TypedMessage) : false;
}

function isDevPipelineEventMessageV1(value: unknown): value is DevPipelineEventMessageV1 {
  if (typeof value !== "object" || value === null) return false;
  const message = value as { type?: unknown; event?: unknown };
  if (message.type !== "dev-pipeline-event" || typeof message.event !== "object" || message.event === null) return false;
  const event = message.event as { source?: unknown; type?: unknown };
  return typeof event.source === "string" && typeof event.type === "string";
}

export function handleWebSocketMessage(data: unknown): boolean {
  if (handleTypedMessage(data)) return false;
  if (isLiveTelemetrySchemaMessageV1(data)) {
    telemetryStore.actions.setTelemetrySchema(data);
    return false;
  }
  const schema = telemetryStore.get().telemetrySchema;
  if (isLiveTelemetryFrameMessageV1(data, schema ?? undefined)) {
    telemetryStore.actions.setTelemetryFrame(data);
    return true;
  }
  if (isDevTelemetrySubscriptionMessageV1(data)) {
    if (data.channel === "dev-telemetry") devTelemetryStore.actions.setSubscription(data.subscribed, data.error ?? null);
    else if (data.channel === "dev-events") devEventsStore.actions.setSubscription(data.subscribed);
    return false;
  }
  if (isDevPipelineEventMessageV1(data)) {
    devEventsStore.actions.receive(data.event);
    return false;
  }
  if (isDevTelemetryPacketMessageV1(data)) {
    const packet = decodeLmuPacket(data.packet);
    if (packet) devTelemetryStore.actions.setPacket(packet);
  }
  return false;
}
