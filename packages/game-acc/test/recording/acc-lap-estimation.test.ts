import { accRecordingSupport } from "../support/recordings";
import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { LiveSectorData } from "@raceiq/shared/racing/live/types";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { SectorTracker } from "@raceiq/backend-core/live-strategy/sector-tracker";
import { parseDumpOnce } from "@raceiq/test-support/recordings/parse-dump-once";
import { RECORDINGS_DIR } from "../support/recording";

const recordingFile = "acc-2026-04-10T02-59-28-972Z.bin.gz";
const recording = join(RECORDINGS_DIR, recordingFile);

interface CheckpointResult {
  result: LiveSectorData | null;
  distance: number;
}

/** Feeds a lap through the tracker, keeping the last estimate and the one nearest each lap-progress checkpoint. */
function trackCheckpoints(tracker: SectorTracker, packets: TelemetryPacket[], checkpoints: number[]) {
  const start = packets[0]!.DistanceTraveled;
  const length = packets.at(-1)!.DistanceTraveled - start;
  const checkpointResults: CheckpointResult[] = checkpoints.map(() => ({ result: null, distance: Infinity }));
  let finalResult: LiveSectorData | null = null;
  for (const packet of packets) {
    const result = tracker.feed(packet);
    if (!result || result.estimatedLap <= 0) continue;
    finalResult = result;
    const progress = (packet.DistanceTraveled - start) / length;
    for (const [index, checkpoint] of checkpoints.entries()) {
      const distance = Math.abs(progress - checkpoint);
      if (distance < checkpointResults[index]!.distance) checkpointResults[index] = { result, distance };
    }
  }
  return { checkpointResults, finalResult };
}

describe(`${recordingFile} lap estimation`, () => {
  test("projects slower following lap delta at multiple positions", async () => {
    if (!existsSync(recording)) return;

    const { laps } = await parseDumpOnce(accRecordingSupport, recording);
    const reference = laps[2];
    const target = laps[3];
    if (!reference || !target || !reference.isValid || !target.isValid) {
      throw new Error("Fixture missing required valid reference and target laps");
    }

    const tracker = new SectorTracker();
    await tracker.reset(
      target.packets[0]!.trackId,
      "acc",
      target.packets[0]!.carId,
    );
    tracker.updateRefLap(reference.packets, reference.lapTime, reference.sectors);
    tracker.feed(reference.packets[0]!);

    const { checkpointResults, finalResult } = trackCheckpoints(tracker, target.packets, [0.25, 0.5, 0.75]);

    expect(target.lapTime).toBeGreaterThan(reference.lapTime);
    expect(finalResult).not.toBeNull();
    expect(finalResult!.estimatedLap).toBeCloseTo(target.lapTime, 0);
    for (const { result } of checkpointResults) {
      expect(result).not.toBeNull();
      expect(result!.bestLapTime).toBeCloseTo(reference.lapTime, 3);
      expect(result!.deltaToBest).toBeGreaterThan(0);
      expect(result!.estimatedLap).toBeGreaterThan(reference.lapTime);
    }
  }, 300_000);
});
