import type { OverlayHostStatus } from "@raceiq/shared/overlays/layout";
import { queryClient } from "./queryClient";
import { isDevTelemetryPacketMessageV1, isDevTelemetrySubscriptionMessageV1, isLiveTelemetryFrameMessageV1, isLiveTelemetrySchemaMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import { devTelemetryStore } from "../stores/dev-telemetry";
import { telemetryStore } from "../stores/telemetry";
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
    return false;
  }
  if (isDevTelemetryPacketMessageV1(data)) {
    const packet = decodeLmuPacket(data.packet);
    if (packet) devTelemetryStore.actions.setPacket(packet);
  }
  return false;
}
