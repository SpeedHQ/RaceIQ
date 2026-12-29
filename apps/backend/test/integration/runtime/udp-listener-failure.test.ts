import { afterAll, expect, test } from "bun:test";
import { createSocket } from "node:dgram";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { decompressIfGzipSync, iterateSessionCaptureRecords } from "@raceiq/capture-formats/session/framing";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "../../../src/games/init";
import { UdpListener } from "../../../src/runtime/udp-listener";

const rejected = Promise.withResolvers<void>();
let calls = 0;
const listener = new UdpListener(async () => {
  if (++calls === 3) rejected.resolve();
  throw new Error("Recording detector queue capacity exhausted");
});

afterAll(() => listener.stop());

test("UDP listener survives packet processing failures and counts them as dropped", async () => {
  initGameAdapters();
  initServerGameAdapters();
  const fixture = await readFile(resolve(import.meta.dir, "../../../../../packages/test-fixtures/artifacts/sessions/f1-2025-2026-04-09T21-34-10-190Z.bin.gz"));
  const frames: Buffer[] = [];
  for (const record of iterateSessionCaptureRecords(decompressIfGzipSync(fixture))) {
    if (record.kind === "frame") frames.push(Buffer.from(record.frame));
    if (frames.length === 1_000) break;
  }
  await listener.start(0, "127.0.0.1");

  const socket = createSocket("udp4");
  try {
    for (const frame of frames) socket.send(frame, listener.port, "127.0.0.1");
    await rejected.promise;
    await nextTurn();
  } finally {
    socket.close();
  }

  expect(listener.droppedPackets).toBeGreaterThanOrEqual(3);
});
