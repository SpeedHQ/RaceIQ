import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  parseRawLapFrames,
  parseSessionLapsBatchedForTest,
} from "@raceiq/backend-core/db/telemetry-replay-storage";
import { initServerGameAdapters } from "../../../src/games/init";
import { initMotecTargets } from "../../../src/games/motec-init";
import { encodeMotecSourceArchive } from "@raceiq/backend-core/motec/source-archive";
import type { SessionCaptureSource } from "@raceiq/backend-core/session-capture/source-loader";
import { stopMaintenanceTasks } from "@raceiq/backend-core/telemetry/live-pipeline";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { buildLd, buildLdx, syntheticStint } from "@raceiq/test-support/motec/ld";

initGameAdapters();
initServerGameAdapters();
initMotecTargets();

const LAP_SECONDS = 40;
const RAW_FRAME_COUNT = LAP_SECONDS * 60;
let directory: string;
let source: SessionCaptureSource;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "raceiq-motec-replay-"));
  const rawFile = join(directory, "session.motec.zip");
  const { spec, beacons } = syntheticStint({
    laps: 3,
    lapSeconds: LAP_SECONDS,
    hz: 60,
  });
  await writeFile(
    rawFile,
    await encodeMotecSourceArchive(buildLd(spec), Buffer.from(buildLdx(beacons))),
  );
  source = {
    rawFile,
    source: "motec",
    gameId: "ac-evo",
    carId: "1",
    trackId: "",
  };
});

afterAll(async () => {
  stopMaintenanceTasks();
  await rm(directory, { recursive: true, force: true });
});
function expectDelayedFinish(packets: TelemetryPacket[]): void {
  expect(packets).toHaveLength(RAW_FRAME_COUNT + 1);
  expect(packets.at(-1)).toMatchObject({
    CurrentLap: LAP_SECONDS,
    LastLap: LAP_SECONDS,
    LapNumber: 1,
  });
}

describe("canonical MoTeC replay", () => {
  test("individual lap replay preserves the next-lap finish trigger", async () => {
    const packets = await parseRawLapFrames(source, 0, RAW_FRAME_COUNT);

    expectDelayedFinish(packets);
  });

  test("batched lap replay preserves the next-lap finish trigger", async () => {
    const batches = await parseSessionLapsBatchedForTest(source, [{
      id: 1,
      rawByteOffset: 0,
      rawFrameCount: RAW_FRAME_COUNT,
    }]);

    expectDelayedFinish(batches.get(1)!);
  });
});
