import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { readAMS2DumpFrames } from "@raceiq/capture-formats/ams2/dump";
import { readLMUFramesFromBuffer } from "@raceiq/capture-formats/lmu/dump";
import { decompressIfGzipSync } from "@raceiq/capture-formats/session/framing";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { toVehicleOffset, yawRightOf } from "@raceiq/shared/telemetry/world-frame";
import { normalizeTelemetryPacket } from "@raceiq/telemetry-core/telemetry/normalization";
import { readSessionPackets } from "@raceiq/test-support/recordings/session-frames";
import { initServerGameAdapters } from "../../../src/games/init";

initGameAdapters();
initServerGameAdapters();

const SESSIONS = resolve(import.meta.dir, "../../../../../packages/test-fixtures/artifacts/sessions");
const MIN_STEP_M = 2;
const MAX_STEP_M = 60;
const MIN_TURN = 0.01;
const MIN_STEER = 20;
const MAX_YAW_ERROR = 0.5;
const MIN_SAMPLES = 100;
const MIN_STEER_AGREEMENT = 0.75;
const MIN_YAW_AGREEMENT = 0.9;

async function parseFrames(gameId: GameId, frames: Iterable<Buffer> | AsyncIterable<Buffer>): Promise<TelemetryPacket[]> {
  const adapter = getServerGame(gameId);
  const state = adapter.createParserState?.() ?? null;
  const packets: TelemetryPacket[] = [];
  for await (const frame of frames) {
    const packet = adapter.tryParse(frame, state);
    if (packet) packets.push(packet);
  }
  return packets;
}

const RECORDINGS: { gameId: GameId; file: string; read: (path: string) => Promise<TelemetryPacket[]> }[] = [
  { gameId: "fm-2023", file: "fm-2023-with-pitting.bin.gz", read: async (path) => readSessionPackets(path, getServerGame("fm-2023")) },
  { gameId: "f1-2025", file: "f1-2025-2026-04-22T11-42-43-029Z.bin.gz", read: async (path) => readSessionPackets(path, getServerGame("f1-2025")) },
  { gameId: "acc", file: "acc-2026-04-23T16-42-16-158Z.bin.gz", read: async (path) => readSessionPackets(path, getServerGame("acc")) },
  { gameId: "ac-evo", file: "session-ac-evo-mid-2026-04-21T20-24-34-810Z.bin.gz", read: async (path) => readSessionPackets(path, getServerGame("ac-evo")) },
  { gameId: "ams2", file: "ams2-qualifying.bin.gz", read: (path) => parseFrames("ams2", readAMS2DumpFrames(path)) },
  { gameId: "lmu", file: "lmu-spa-iron-lynx-gte.bin.gz", read: (path) => parseFrames("lmu", readLMUFramesFromBuffer(decompressIfGzipSync(readFileSync(path)))) },
];

/** Checks the recorded path, seen through the canonical frame, against the driver's steering and the reported yaw. */
function measure(packets: readonly TelemetryPacket[]) {
  let previous: TelemetryPacket | null = null;
  let heading: { x: number; z: number } | null = null;
  let steerAgree = 0, steerTotal = 0, yawAligned = 0, yawTotal = 0;
  for (const packet of packets) {
    if (!Number.isFinite(packet.PositionX) || !Number.isFinite(packet.PositionZ)) continue;
    if (!previous) { previous = packet; continue; }
    const dx = packet.PositionX - previous.PositionX;
    const dz = packet.PositionZ - previous.PositionZ;
    const step = Math.hypot(dx, dz);
    if (step < MIN_STEP_M) continue;
    if (step > MAX_STEP_M) { previous = packet; heading = null; continue; }
    const next = { x: dx / step, z: dz / step };
    if (Number.isFinite(packet.Yaw)) {
      yawTotal++;
      if (Math.abs(yawRightOf(Math.atan2(next.x, next.z), packet.Yaw)) < MAX_YAW_ERROR) yawAligned++;
    }
    if (heading && Math.abs(packet.Steer) > MIN_STEER) {
      const turnRight = toVehicleOffset(next.x, next.z, heading).rightM;
      if (Math.abs(turnRight) > MIN_TURN) {
        steerTotal++;
        if (Math.sign(packet.Steer) === Math.sign(turnRight)) steerAgree++;
      }
    }
    heading = next;
    previous = packet;
  }
  return { steerAgree, steerTotal, yawAligned, yawTotal };
}

for (const { gameId, file, read } of RECORDINGS) {
  test(`${gameId} positions and yaw follow the canonical world frame`, async () => {
    const packets = await read(resolve(SESSIONS, file));
    for (const packet of packets) normalizeTelemetryPacket(packet);
    const result = measure(packets);
    expect(result.steerTotal).toBeGreaterThan(MIN_SAMPLES);
    expect(result.steerAgree / result.steerTotal).toBeGreaterThan(MIN_STEER_AGREEMENT);
    expect(result.yawTotal).toBeGreaterThan(MIN_SAMPLES);
    expect(result.yawAligned / result.yawTotal).toBeGreaterThan(MIN_YAW_AGREEMENT);
  }, { timeout: 60_000 });
}
