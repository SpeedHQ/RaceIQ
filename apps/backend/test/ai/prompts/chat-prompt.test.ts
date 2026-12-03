import { describe, expect, test } from "bun:test";
import { resolveCarName } from "@raceiq/game-catalogs/racing/cars/resolve-name";
import { resolveTrackName } from "@raceiq/game-catalogs/racing/tracks/resolve-name";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "../../../src/games/init";
import { buildChatSystemPrompt, formatLapChatIdentity } from "@raceiq/assistant/ai/chat-prompt";

initGameAdapters();
initServerGameAdapters();

describe("lap chat prompt", () => {
  test("keeps internal lap reference distinct from driver-facing lap number", () => {
    const identity = formatLapChatIdentity({
      id: 5,
      lapNumber: 2,
      lapTime: 79.328,
    });

    expect(identity).toContain("Internal lap reference");
    expect(identity).toContain("5");
    expect(identity).not.toContain("Lap ID:");
    expect(identity).toContain("Lap #2 — 79.328s");
  });

  test("builds without referencing missing optional tune or game context", () => {
    const _prompt = buildChatSystemPrompt({
      id: 5,
      lapNumber: 2,
      lapTime: 79.328,
      isValid: true,
      carId: "",
      trackId: "",
      gameId: "fm-2023",
    }, [{
      gameId: "fm-2023",
      carId: "0",
      CarClass: 0,
      CarPerformanceIndex: 0,
      DrivetrainType: 0,
      VelocityX: 0,
      VelocityY: 0,
      VelocityZ: 0,
      CurrentEngineRpm: 0,
      Accel: 0,
      Brake: 0,
      TireTempFL: 32,
      TireTempFR: 32,
      TireTempRL: 32,
      TireTempRR: 32,
      TireWearFL: 0,
      TireWearFR: 0,
      TireWearRL: 0,
      TireWearRR: 0,
      Gear: 1,
      SuspensionTravelMFL: 0,
      SuspensionTravelMFR: 0,
      SuspensionTravelMRL: 0,
      SuspensionTravelMRR: 0,
    } as never], []);
  });

  test("keeps chat prose instructions separate from analyst JSON instructions", () => {
    const prompt = buildChatSystemPrompt({
      id: 5,
      lapNumber: 2,
      lapTime: 79.328,
      isValid: true,
      carId: "",
      trackId: "",
      gameId: "fm-2023",
    }, [{
      gameId: "fm-2023",
      carId: "0",
      CarClass: 0,
      CarPerformanceIndex: 0,
      DrivetrainType: 0,
      VelocityX: 0,
      VelocityY: 0,
      VelocityZ: 0,
      CurrentEngineRpm: 0,
      Accel: 0,
      Brake: 0,
      TireTempFL: 32,
      TireTempFR: 32,
      TireTempRL: 32,
      TireTempRR: 32,
      TireWearFL: 0,
      TireWearFR: 0,
      TireWearRL: 0,
      TireWearRR: 0,
      Gear: 1,
      SuspensionTravelMFL: 0,
      SuspensionTravelMFR: 0,
      SuspensionTravelMRL: 0,
      SuspensionTravelMRR: 0,
    } as never], []);
    expect(prompt).toContain("Internal lap reference");
    expect(prompt).toContain("No JSON output.");
    expect(prompt).toContain("--- TELEMETRY DATA ---");
    expect(prompt).not.toContain("Your response MUST be valid JSON");
  });

  test("identifies game and car in session identity", () => {
    const prompt = buildChatSystemPrompt({
      id: 5,
      lapNumber: 2,
      lapTime: 79.328,
      isValid: true,
      carId: "1",
      trackId: "19",
      gameId: "f1-2025",
    }, [{
      gameId: "f1-2025",
      carId: "1",
      DistanceTraveled: 0,
      VelocityX: 0,
      VelocityY: 0,
      VelocityZ: 0,
      CurrentEngineRpm: 0,
      Accel: 0,
      Brake: 0,
      TireTempFL: 0,
      TireTempFR: 0,
      TireTempRL: 0,
      TireTempRR: 0,
      TireWearFL: 0,
      TireWearFR: 0,
      TireWearRL: 0,
      TireWearRR: 0,
      Gear: 1,
    } as never], []);

    expect(prompt).toContain("Game: F1 2025");
    expect(prompt).toContain("Game ID: f1-2025");
    expect(prompt).toContain("Car: ");
    expect(prompt).toContain("Car ID: 1");
    expect(prompt).toContain("Track ID: 19");
    expect(prompt).toContain("Track: ");
  });

  test("uses native ACC car and track keys throughout session identity", () => {
    const prompt = buildChatSystemPrompt({
      id: 8,
      lapNumber: 1,
      lapTime: 89,
      isValid: true,
      gameId: "acc",
      carId: "mclaren_720s_gt3_evo",
      trackId: "brands_hatch",
    }, [{
      gameId: "acc",
      CarOrdinal: -1,
      TrackOrdinal: -1,
      DistanceTraveled: 0,
      Speed: 0,
      VelocityX: 0,
      VelocityY: 0,
      VelocityZ: 0,
      CurrentEngineRpm: 0,
      Accel: 0,
      Brake: 0,
      Gear: 1,
    } as never], []);
    expect(prompt).toContain("Car ID: mclaren_720s_gt3_evo");
    expect(prompt).toContain("Track ID: brands_hatch");
    expect(prompt).not.toContain("Car ID: -1");
  });

});
