import { expect, test } from "bun:test";
import { applyRaceFinish } from "../../../racing/live/race-finish";
import type { LivePitData } from "../../../racing/live/types";
import type { TelemetryPacket } from "../../../telemetry/types";

const packet = { Fuel: 0.5, CurrentLap: 45, LastLap: 90, BestLap: 90 } as TelemetryPacket;

/** Half a lap is driven, so 10 laps to go leave 9.5 to run. */
function finish(overrides: Partial<LivePitData>) {
  const pit = { raceLapsRemaining: 10, fuelPerLap: 0.05, fuelLapsRemaining: 10, tireLapsToBad: 6, tireLapsToCritical: 12, pitInLaps: 6, limitedBy: "tires", ...overrides } as LivePitData;
  applyRaceFinish(pit, packet);
  return { required: pit.pitRequired, pitInLaps: pit.pitInLaps };
}

test("no stop is called when fuel and tires outlast the race, even past the tire cliff", () => {
  expect(finish({})).toEqual({ required: false, pitInLaps: null });
  expect(finish({ fuelLapsRemaining: 9.5 })).toEqual({ required: false, pitInLaps: null });
});

test("a stop is called when the fuel or a tire ends before the race does", () => {
  expect(finish({ fuelLapsRemaining: 9.4 })).toEqual({ required: true, pitInLaps: 6 });
  expect(finish({ tireLapsToCritical: 9 })).toEqual({ required: true, pitInLaps: 6 });
});

test("without a race length the stop stays, because the finish is unknown", () => {
  expect(finish({ raceLapsRemaining: null })).toEqual({ required: null, pitInLaps: 6 });
});
