import { describe, expect, test } from "bun:test";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { getGame } from "@raceiq/shared/games/registry";
import {
  getFuelDisplay,
} from "@raceiq/shared/games/telemetry";

initGameAdapters();
describe("telemetry interpretation helpers", () => {
  test("fraction fuel resolves to percentage and includes a fill ratio at zero", () => {
    const display = getFuelDisplay(
      { Fuel: 0, FuelCapacity: undefined },
      getGame("fm-2023").telemetry.fuel,
    );

    expect(display).toEqual({ amount: 0, unit: "%", fillRatio: 0 });
  });

  test("litre fuel uses a real capacity when available", () => {
    const display = getFuelDisplay(
      { Fuel: 40, FuelCapacity: 100 },
      getGame("acc").telemetry.fuel,
    );

    expect(display).toEqual({ amount: 40, unit: "L", fillRatio: 0.4 });
  });

  test("litre fuel does not invent a fill ratio without capacity", () => {
    const display = getFuelDisplay(
      { Fuel: 40, FuelCapacity: undefined },
      getGame("iracing").telemetry.fuel,
    );

    expect(display).toEqual({ amount: 40, unit: "L" });
  });

});
