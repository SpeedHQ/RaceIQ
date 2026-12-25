import { describe, expect, test } from "bun:test";

import { supportsGameFeature } from "@raceiq/client-platform/routes/game-routes";

describe("supportsGameFeature", () => {
  test("FM 2023 has no experiments but keeps driver and setups", () => {
    expect(supportsGameFeature("fm23", "experiments")).toBe(false);
    expect(supportsGameFeature("fm23", "driver")).toBe(true);
    expect(supportsGameFeature("fm23", "setups")).toBe(true);
  });

  test("ACC supports experiments", () => {
    expect(supportsGameFeature("acc", "experiments")).toBe(true);
  });
});
