import { expect, test } from "bun:test";
import { HISTORY_SAMPLE_INTERVAL, WebSocketManager } from "@raceiq/backend-core/runtime/websocket-manager";
import type { LmuLiveContext } from "@raceiq/shared/telemetry/lmu";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { RelayDemand, WorkerToMain } from "../../../src/live-worker/protocol";
import { createTelemetryRelay } from "../../../src/live-worker/relay";

const NO_DEMAND: RelayDemand = { devTelemetry: false, devState: false, devEvents: false, lmuContext: false };
const context = (captureSequence: string): LmuLiveContext => ({
  schemaVersion: 1,
  key: { sessionKey: "session", captureSequence, frameTime: { domain: "session", milliseconds: 1 } },
  playerVehicleId: 1,
  status: "active",
  supplemental: [],
});

test("posts LMU context only on demand, starting with the newest one", () => {
  const sent: WorkerToMain[] = [];
  const relay = createTelemetryRelay((message) => sent.push(message));
  relay.lmuContext(context("1"));
  relay.lmuContext(context("2"));
  expect(sent).toEqual([]);
  relay.updateDemand({ ...NO_DEMAND, lmuContext: true });
  relay.updateDemand({ ...NO_DEMAND, lmuContext: true });
  relay.lmuContext(context("3"));
  relay.updateDemand(NO_DEMAND);
  relay.lmuContext(context("4"));
  expect(sent).toEqual([{ type: "lmu-context", context: context("2") }, { type: "lmu-context", context: context("3") }]);
});

test("a demand change does not acknowledge the relay in flight", () => {
  const sent: WorkerToMain[] = [];
  const relay = createTelemetryRelay((message) => sent.push(message));
  relay.packet({} as TelemetryPacket);
  relay.telemetry({});
  relay.packet({} as TelemetryPacket);
  relay.updateDemand({ ...NO_DEMAND, devEvents: true });
  expect(relay.wantsDevEvents).toBe(true);
  expect(sent).toHaveLength(1);
  relay.acknowledge(NO_DEMAND);
  expect(sent).toHaveLength(2);
});

test("relayed history equals history sampled from whole packets", () => {
  const local = new WebSocketManager();
  const remote = new WebSocketManager();
  const relay = createTelemetryRelay((message) => {
    if (message.type !== "relay") return;
    const { packets, samples } = structuredClone(message);
    for (const sample of samples) expect(Object.values(sample).every((value) => typeof value === "number")).toBe(true);
    remote.recordRemotePackets(packets, samples);
  });
  const corners = (prefix: string, base: number) => ({ [`${prefix}FL`]: -base, [`${prefix}FR`]: base + 1, [`${prefix}RL`]: base + 2, [`${prefix}RR`]: base + 3 });
  for (let index = 1; index <= HISTORY_SAMPLE_INTERVAL * 3; index++) {
    const packet = {
      gameId: "lmu",
      lmuContext: context(String(index)),
      ...corners("TireCombinedSlip", index),
      ...corners("TireTemp", index * 10),
      ...corners("TireWear", index * 20),
      ...corners("TireSlipAngle", index * 30),
      ...corners("TireSlipRatio", index * 40),
      ...corners("NormSuspensionTravel", index * 50),
      Accel: index,
      Brake: index * 2,
      Speed: index * 3,
    } as unknown as TelemetryPacket;
    local.broadcast(packet);
    relay.packet(packet);
  }
  relay.telemetry({});
  expect(remote.packetCount).toBe(local.packetCount);
  expect(remote.getTelemetryHistory().speed).toHaveLength(3);
  expect(remote.getTelemetryHistory()).toEqual(local.getTelemetryHistory());
  expect(remote.getGripHistory()).toEqual(local.getGripHistory());
});
