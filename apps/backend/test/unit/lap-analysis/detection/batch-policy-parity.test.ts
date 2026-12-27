import { describe, expect, test } from "bun:test";
import { DEFAULT_LAP_DETECTOR_POLICY } from "@raceiq/telemetry-core/processor/lap-policy";
import { batchLapPolicy } from "@raceiq/telemetry-processor/batch";
import { serverGameAdapters } from "../../../../src/games/init";

describe("batch lap policy", () => {
  for (const adapter of serverGameAdapters()) {
    test(`${adapter.id} batch processing uses the adapter's lap policy`, () => {
      const adapterPolicy = "lapPolicy" in adapter ? adapter.lapPolicy : undefined;
      expect(batchLapPolicy(adapter.id)).toBe(adapterPolicy ?? DEFAULT_LAP_DETECTOR_POLICY);
    });
  }
});
