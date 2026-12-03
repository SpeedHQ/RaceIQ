import { describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { parseDump } from "@raceiq/backend-core/test-support/recordings/parse-dump";
import { getRecordingFixture } from "@raceiq/backend-core/test-support/recordings/fixtures";
import { WATTS_PER_HORSEPOWER } from "@raceiq/shared/games/telemetry";
import { generatePowerbandSvg } from "../../../../test/helpers/powerband-svg";
import { computeGearingStateRaw } from "../../../../client/src/lib/session-gearing";
import { fmRecordingSupport } from "../support/recordings";

function generatePowerbandVisualization(recordingFile: string, rawPackets: Parameters<typeof generatePowerbandSvg>[0]): void {
  const outputDir = join("test/e2e/output", recordingFile.replace(/\.bin(\.gz)?$/, ""));
  mkdirSync(outputDir, { recursive: true });
  generatePowerbandSvg(rawPackets, outputDir);
}

describe("FM-2023 powerband", () => {
  for (const recordingFile of [
    "fm-2023-2026-04-19T06-46-55-724Z_indycar.bin.gz",
    "fm-2023-2026-04-19T07-05-07-682Z_mx5.bin.gz",
  ]) {
    test(`${recordingFile} computes a power band`, async () => {
      const recording = getRecordingFixture(recordingFile);
      if (!recording) {
        console.log(`Recording not found: ${recordingFile}`);
        return;
      }
      const { laps, rawPackets } = await parseDump(fmRecordingSupport, recording);
      expect(laps.length).toBeGreaterThanOrEqual(0);
      expect(rawPackets.length).toBeGreaterThan(0);
      const state = computeGearingStateRaw(rawPackets, "fm-2023");
      expect(state.powerCurve.length).toBeGreaterThan(0);
      expect(state.torqueCurve.length).toBeGreaterThan(0);
      const peakPower = state.powerCurve.reduce((peak, point) => (point.powerW > peak.powerW ? point : peak), state.powerCurve[0]!);
      const peakTorque = state.torqueCurve.reduce((peak, point) => (point.nm > peak.nm ? point : peak), state.torqueCurve[0]!);
      expect(peakPower.powerW).toBeGreaterThan(0);
      expect(peakTorque.nm).toBeGreaterThan(0);
      console.log(`Peak power: ${(peakPower.powerW / WATTS_PER_HORSEPOWER).toFixed(1)} hp @ ${peakPower.rpm.toFixed(0)} rpm`);
      console.log(`Peak torque: ${peakTorque.nm.toFixed(1)} Nm @ ${peakTorque.rpm.toFixed(0)} rpm`);
      generatePowerbandVisualization(recordingFile, rawPackets);
    }, { timeout: 30_000 });
  }
});
