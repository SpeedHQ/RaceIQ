import { afterAll, expect, mock, test } from "bun:test";
import { createSocket } from "node:dgram";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import * as livePipeline from "@raceiq/backend-core/telemetry/live-pipeline";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "../../src/games/init";
import { udpListener } from "../../src/runtime/udp-listener";
import { fixtureFrames } from "../benchmarks/live-lossless-release.bench";

const rejected = Promise.withResolvers<void>();
let calls = 0;
mock.module("@raceiq/backend-core/telemetry/live-pipeline", () => ({
  ...livePipeline,
  processPacket: async () => {
    if (++calls === 3) rejected.resolve();
    throw new Error("Recording detector queue capacity exhausted");
  },
}));

afterAll(async () => {
  await udpListener.stop();
  mock.restore();
});

test("UDP listener survives packet processing failures and counts them as dropped", async () => {
  initGameAdapters();
  initServerGameAdapters();
  const fixture = await readFile(resolve(import.meta.dir, "../../../../packages/test-fixtures/artifacts/sessions/f1-2025-2026-04-09T21-34-10-190Z.bin.gz"));
  const frames = fixtureFrames(fixture, "f1-2025", 400);
  await udpListener.start(0, "127.0.0.1");
  const before = udpListener.droppedPackets;

  const socket = createSocket("udp4");
  try {
    for (const frame of frames) socket.send(frame.bytes, udpListener.port, "127.0.0.1");
    await rejected.promise;
    await nextTurn();
  } finally {
    socket.close();
  }

  expect(udpListener.droppedPackets - before).toBeGreaterThanOrEqual(3);
});
