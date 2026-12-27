import { expect, test } from "bun:test";
import { normalizeIRacingFrame } from "../../src/normalizer";
import { IRACING_TELEMETRY_VARIABLES } from "../../src/sdk-reader";

test("Pitch is requested from the SDK and reaches the packet", () => {
  expect(IRACING_TELEMETRY_VARIABLES).toContain("Pitch");
  const packet = normalizeIRacingFrame({
    session: {
      sessionId: 1, subSessionId: 1, sessionNum: 0, driverCarIdx: 0, trackId: 1, trackLengthM: 1000,
      carId: 1, carClassId: 1, engineIdleRpm: 800, engineRedlineRpm: 7000, engineCylinderCount: 4,
      trackName: "t", carName: "c", carClassName: "c",
    },
    values: { Pitch: 0.12 },
  } as unknown as Parameters<typeof normalizeIRacingFrame>[0]);
  expect(packet.Pitch).toBeCloseTo(0.12);
});
