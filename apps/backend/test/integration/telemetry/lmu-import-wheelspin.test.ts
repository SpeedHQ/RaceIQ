import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { telemetryToSymptoms, throttleFrac } from "@raceiq/backend-core/ai/tune-symptoms";
import { readLMUFramesFromBuffer } from "@raceiq/capture-formats/lmu/dump";
import { decompressIfGzipSync } from "@raceiq/capture-formats/session/framing";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { initServerGameAdapters } from "../../../src/games/init";

initGameAdapters();
initServerGameAdapters();

const RECORDING = resolve(import.meta.dir, "../../../../../packages/test-fixtures/artifacts/sessions/lmu-spa-iron-lynx-gte.bin.gz");
const WINDOW_M = 100;

test("an early Le Mans Ultimate import shows no wheelspin", async () => {
  const adapter = getServerGame("lmu");
  const state = adapter.createParserState?.() ?? null;
  const packets: TelemetryPacket[] = [];
  for await (const frame of readLMUFramesFromBuffer(decompressIfGzipSync(readFileSync(RECORDING)))) {
    const packet = adapter.tryParse(frame, state);
    if (packet) packets.push(packet);
  }
  const powered = packets.filter((packet) => throttleFrac(packet) >= 0.5 && packet.Speed > 10);
  expect(powered.length).toBeGreaterThan(1_000);
  const slips = powered.map(({ TireSlipRatioRL }) => Math.abs(TireSlipRatioRL)).sort((a, b) => a - b);
  expect(slips[Math.floor(slips.length / 2)]!).toBeLessThan(0.05);

  const start = packets[0]!.DistanceTraveled;
  const length = packets.reduce((furthest, { DistanceTraveled }) => Math.max(furthest, DistanceTraveled - start), 0);
  const corners = Array.from({ length: Math.floor(length / WINDOW_M) }, (_, index) => ({
    index, label: `T${index + 1}`, distanceStart: index * WINDOW_M, distanceEnd: (index + 1) * WINDOW_M,
  }));
  const { corners: symptoms } = telemetryToSymptoms(packets, corners);
  expect(symptoms.length).toBeGreaterThan(20);
  expect(symptoms.filter(({ phases }) => phases.some(({ wheelspin }) => wheelspin)).map(({ label }) => label)).toEqual([]);
});
