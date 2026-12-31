import { expect, test } from "bun:test";
import { getSetupCapabilities } from "@raceiq/game-sdk/setups/rules/catalog";
import { initServerGameAdapters } from "../../../src/games/init";

initServerGameAdapters();

test("AC EVO Audi capabilities separate fixed, adjustable and unavailable controls", () => {
  const capabilities = getSetupCapabilities("ac-evo", "audi_r8_lms_gt3_evo_2");
  expect(capabilities.find((c) => c.control === "diffPower")?.status).toBe("fixed");
  expect(capabilities.find((c) => c.control === "frontRideHeight")).toMatchObject({
    status: "adjustable", unit: "mm", min: 54, max: 70, step: 1,
  });
  expect(capabilities.find((c) => c.control === "engineMap")?.status).toBe("unavailable");
});
