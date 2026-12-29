import { describe, expect, test } from "bun:test";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryFrameView } from "@raceiq/shared/telemetry/resolver/contracts";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { compileTelemetryResolver } from "@raceiq/telemetry-core/telemetry/resolver/compile";
import { packet } from "../../../support/resolver";

function fuelPerLapSeries(gameId: GameId, frames: readonly { lap: number; fuel: number; currentLap: number }[]) {
  const resolver = compileTelemetryResolver({ simulator: gameId, requested: [{ semanticId: "fuel.fuel-per-lap" }] });
  const slot = resolver.slot("fuel.fuel-per-lap");
  let view: TelemetryFrameView<TelemetryPacket> | undefined;
  return frames.map(({ lap, fuel, currentLap }, index) => {
    view = resolver.createFrameView(
      packet(gameId, { LapNumber: lap, Fuel: fuel, CurrentLap: currentLap }),
      { timestamp: { domain: "session", milliseconds: 1_000 + index }, updateSequence: BigInt(index + 1) },
      view,
    );
    const value = view.resolveNumber(slot);
    return value.state === "ok" ? Number(value.value?.toFixed(3)) : value.state;
  });
}

describe("derived fuel per lap", () => {
  for (const gameId of ["iracing", "lmu", "ams2"] as const) {
    test(`${gameId} averages fuel used between lap crossings once a clean lap completes`, () => {
      expect(fuelPerLapSeries(gameId, [
        { lap: 1, fuel: 50, currentLap: 0 },
        { lap: 1, fuel: 47.5, currentLap: 90 },
        { lap: 2, fuel: 47, currentLap: 0 },
        { lap: 2, fuel: 44.5, currentLap: 91 },
        { lap: 3, fuel: 44, currentLap: 0 },
      ])).toEqual(["missing", "missing", 3, 3, 3]);
    });
  }

  test("excludes refuelled and abnormally slow laps", () => {
    expect(fuelPerLapSeries("iracing", [
      { lap: 1, fuel: 50, currentLap: 0 },
      { lap: 1, fuel: 48, currentLap: 90 },
      { lap: 2, fuel: 48, currentLap: 90 },
      { lap: 2, fuel: 46, currentLap: 90 },
      { lap: 3, fuel: 46, currentLap: 90 },
      { lap: 3, fuel: 80, currentLap: 120 },
      { lap: 4, fuel: 80, currentLap: 0 },
      { lap: 4, fuel: 70, currentLap: 400 },
      { lap: 5, fuel: 70, currentLap: 0 },
      { lap: 5, fuel: 68, currentLap: 90 },
      { lap: 6, fuel: 67, currentLap: 0 },
    ]).at(-1)).toBe(2.333);
  });

  test("restarts history when the lap number goes backwards", () => {
    expect(fuelPerLapSeries("lmu", [
      { lap: 4, fuel: 50, currentLap: 0 },
      { lap: 5, fuel: 46, currentLap: 0 },
      { lap: 1, fuel: 60, currentLap: 0 },
      { lap: 2, fuel: 58, currentLap: 0 },
    ])).toEqual(["missing", 4, "missing", 2]);
  });
});

describe("derived fuel laps remaining", () => {
  test("fm-2023 divides fuel percentage by the percentage used per clean lap", () => {
    const resolver = compileTelemetryResolver({ simulator: "fm-2023", requested: [{ semanticId: "fuel.laps-remaining" }] });
    const slot = resolver.slot("fuel.laps-remaining");
    let view: TelemetryFrameView<TelemetryPacket> | undefined;
    const series = [
      { lap: 1, fuel: 0.5, currentLap: 0 },
      { lap: 1, fuel: 0.42, currentLap: 90 },
      { lap: 2, fuel: 0.4, currentLap: 0 },
      { lap: 2, fuel: 0.31, currentLap: 91 },
      { lap: 3, fuel: 0.3, currentLap: 0 },
    ].map(({ lap, fuel, currentLap }, index) => {
      view = resolver.createFrameView(
        packet("fm-2023", { LapNumber: lap, Fuel: fuel, CurrentLap: currentLap }),
        { timestamp: { domain: "session", milliseconds: 1_000 + index }, updateSequence: BigInt(index + 1) },
        view,
      );
      const value = view.resolveNumber(slot);
      return value.state === "ok" ? Number(value.value?.toFixed(3)) : value.state;
    });
    expect(series).toEqual(["missing", "missing", 4, 3.1, 3]);
  });
});
