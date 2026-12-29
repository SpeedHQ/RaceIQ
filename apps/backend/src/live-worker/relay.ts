import { HISTORY_SAMPLE_INTERVAL, historySample, type HistorySample, type LiveTelemetryForwarder, type LiveTelemetryUpdate } from "@raceiq/backend-core/runtime/websocket-manager";
import type { LmuLiveContext } from "@raceiq/shared/telemetry/lmu";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { RelayDemand, WorkerToMain } from "./protocol";

interface TelemetryRelay extends LiveTelemetryForwarder {
  readonly demand: RelayDemand;
  acknowledge(demand: RelayDemand): void;
  /** Applies demand that changed between acknowledgements. */
  updateDemand(demand: RelayDemand): void;
}

/**
 * Hands telemetry to main one message at a time. While main is blocked, only the
 * newest frame and the history samples accumulate.
 */
export function createTelemetryRelay(send: (message: WorkerToMain) => void): TelemetryRelay {
  let demand: RelayDemand = { devTelemetry: false, devState: false, devEvents: false, lmuContext: false };
  let awaitingMain = false;
  let totalPackets = 0;
  let packets = 0;
  let samples: HistorySample[] = [];
  let update: LiveTelemetryUpdate = {};
  let devPacket: TelemetryPacket | undefined;
  let lmuContext: LmuLiveContext | undefined;

  function flush(): void {
    if (awaitingMain || (packets === 0 && !update.schema && !update.frame)) return;
    awaitingMain = true;
    send({ type: "relay", update, packets, samples, devPacket });
    packets = 0;
    samples = [];
    update = {};
    devPacket = undefined;
  }

  function updateDemand(next: RelayDemand): void {
    const contextWanted = next.lmuContext && !demand.lmuContext;
    demand = next;
    if (contextWanted && lmuContext) send({ type: "lmu-context", context: lmuContext });
  }

  return {
    get demand() { return demand; },
    get wantsDevTelemetry() { return demand.devTelemetry; },
    get wantsDevState() { return demand.devState; },
    get wantsDevEvents() { return demand.devEvents; },
    packet(packet) {
      packets++;
      if (++totalPackets % HISTORY_SAMPLE_INTERVAL === 0) samples.push(historySample(packet));
    },
    telemetry({ schema, frame }) {
      if (schema && schema.simulator !== "lmu") lmuContext = undefined;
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
    lmuContext(context) {
      lmuContext = context;
      if (demand.lmuContext) send({ type: "lmu-context", context });
    },
    updateDemand,
    acknowledge(next) {
      updateDemand(next);
      awaitingMain = false;
      flush();
    },
  };
}
