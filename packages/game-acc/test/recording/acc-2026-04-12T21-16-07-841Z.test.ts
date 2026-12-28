import { accRecordingSupport, readAccPackets } from "../support/recordings";
import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseDumpOnce } from "@raceiq/test-support/recordings/parse-dump-once";
import { lapSummary, RECORDINGS_DIR } from "../support/recording";
import type { LapSavedNotification } from "@raceiq/game-sdk/lap-detection/types"

const recordingFile = "acc-2026-04-12T21-16-07-841Z.bin.gz";
const recording = join(RECORDINGS_DIR, recordingFile);

describe(recordingFile, () => {
  test("detects laps correctly with no duplicates", async () => {
    if (!existsSync(recording)) return;

    const { laps, wsNotifications } = await parseDumpOnce(accRecordingSupport, recording, {
      capturePackets: false,
    });
    const lapSaved = wsNotifications.filter((notification): notification is LapSavedNotification => notification.type === "lap-saved");

    for (const l of laps) console.log(lapSummary(l));
    console.log(`lap-saved notifications: ${lapSaved.map((notification) => `lap${notification.lapNumber}`).join(", ")}`);

    expect(laps.map((lap) => lap.lapNumber)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(lapSaved.map((notification) => notification.lapNumber)).toEqual([1, 2, 3, 4, 5, 6]);
  }, 120_000); // replays a full recorded UDP session through the pipeline; slow on CI

  test("steering sign matches Brands Hatch GP corner directions", () => {
    if (!existsSync(recording)) return;
    // Windows are fractions of each timed lap's distance with sustained steering.
    const corners = [
      { name: "Paddock Hill Bend", from: 0.045, to: 0.09, direction: "right" },
      { name: "Druids", from: 0.14, to: 0.165, direction: "right" },
      { name: "Surtees", from: 0.3, to: 0.335, direction: "left" },
      { name: "Westfield Bend", from: 0.59, to: 0.615, direction: "right" },
      { name: "Stirling's Bend", from: 0.755, to: 0.775, direction: "left" },
    ] as const;
    const { packets, trackName } = readAccPackets(recording);
    expect(trackName).toBe("brands_hatch");
    expect(packets.find((p) => p.nativeInputs)?.nativeInputs?.steeringPositive).toBe("right");
    for (const lapNumber of [2, 3, 4, 5, 6]) {
      const lap = packets.filter((p) => p.LapNumber === lapNumber);
      const start = lap[0]!.DistanceTraveled, length = lap.at(-1)!.DistanceTraveled - start;
      for (const corner of corners) {
        const inCorner = lap.filter((p) => {
          const fraction = (p.DistanceTraveled - start) / length;
          return p.Speed > 10 && fraction >= corner.from && fraction <= corner.to;
        });
        expect(inCorner.length).toBeGreaterThan(50);
        const native = inCorner.reduce((sum, p) => sum + p.nativeInputs!.steering, 0);
        const canonical = inCorner.reduce((sum, p) => sum + p.Steer, 0);
        const expected = corner.direction === "right" ? 1 : -1;
        expect({ lapNumber, corner: corner.name, native: Math.sign(native), canonical: Math.sign(canonical) })
          .toEqual({ lapNumber, corner: corner.name, native: expected, canonical: expected });
      }
    }
  }, 120_000);
});
