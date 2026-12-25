import { HISTORY_SAMPLE_INTERVAL, type LiveTelemetryForwarder, type LiveTelemetryUpdate } from "@raceiq/backend-core/runtime/websocket-manager";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { RelayDemand, WorkerToMain } from "./protocol";

interface TelemetryRelay extends LiveTelemetryForwarder {
  readonly demand: RelayDemand;
  acknowledge(demand: RelayDemand): void;
}

/**
 * Hands telemetry to main one message at a time. While main is blocked, only the
 * newest frame and the history samples accumulate.
 */
export function createTelemetryRelay(send: (message: WorkerToMain) => void): TelemetryRelay {
  let demand: RelayDemand = { devTelemetry: false, devState: false, devEvents: false };
  let awaitingMain = false;
  let totalPackets = 0;
  let packets = 0;
  let samples: TelemetryPacket[] = [];
  let update: LiveTelemetryUpdate = {};
  let devPacket: TelemetryPacket | undefined;

  function flush(): void {
    if (awaitingMain || (packets === 0 && !update.schema && !update.frame)) return;
    awaitingMain = true;
    send({ type: "relay", update, packets, samples, devPacket });
    packets = 0;
    samples = [];
    update = {};
    devPacket = undefined;
  }

  return {
    get demand() { return demand; },
    get wantsDevTelemetry() { return demand.devTelemetry; },
    get wantsDevState() { return demand.devState; },
    packet(packet) {
      packets++;
      if (++totalPackets % HISTORY_SAMPLE_INTERVAL === 0) samples.push(packet);
    },
    telemetry({ schema, frame }) {
      update = { schema: schema ?? update.schema, frame: frame ?? update.frame };
      flush();
    },
    idle() {
      update.frame = undefined;
      send({ type: "idle" });
    },
    notification: (payload) => send({ type: "notification", payload }),
    devTelemetry(packet) { devPacket = packet; },
    devState: (payload) => send({ type: "dev-state", payload }),
    lmuContext: (context) => send({ type: "lmu-context", context }),
    acknowledge(next) {
      demand = next;
      awaitingMain = false;
      flush();
    },
  };
}
