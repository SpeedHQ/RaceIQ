import { expect, test } from "bun:test";
import { f1Adapter } from "@raceiq/game-f1-2025-metadata/index";
import { iracingAdapter } from "@raceiq/game-iracing-metadata/index";
import { runInsightScanWithCoverage } from "@raceiq/analysis-core/racing/analysis/laps/insights/scan";
import type { GameId } from "@raceiq/shared/games/ids";
import { registerGame } from "@raceiq/shared/games/registry";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

registerGame(f1Adapter);
registerGame(iracingAdapter);

function unavailable(gameId: GameId, values: Partial<TelemetryPacket> = {}): Record<string, string | undefined> {
  const telemetry = Array.from({ length: 60 }, (_, index) => ({
    gameId, TimestampMS: index * 1000 / 60, CurrentLap: index / 60,
    Speed: 30, Accel: 100, Brake: 0, Steer: 0, AccelerationX: 0, AngularVelocityY: 0, Gear: 3,
    SuspensionTravelMFL: 0.01, SuspensionTravelMFR: 0.01, SuspensionTravelMRL: 0.01, SuspensionTravelMRR: 0.01,
    ...values,
  } as TelemetryPacket));
  return Object.fromEntries(runInsightScanWithCoverage(telemetry, gameId).detectorCoverage
    .filter(({ status }) => status === "unavailable").map(({ id, reason }) => [id, reason]));
}

test("channels a game never provides explain every detector that needs them", () => {
  const reasons = unavailable("iracing");
  const wheelRotation = "Continuous direct wheel-rotation telemetry unavailable";
  const tirePressure = "Continuous direct tire-pressure telemetry unavailable";
  expect(reasons).toMatchObject({
    "susp-overload": "Continuous direct suspension-travel channel unavailable",
    "susp-imbalance": "Continuous direct suspension-travel channel unavailable",
    "tire-overheat": "Tire temperature channel unavailable",
    "tire-temp-split": "Tire temperature channel unavailable",
    "tire-core-overheat": "Tire carcass-temperature channel unavailable",
    "tire-surface": "Continuous direct tire surface profile unavailable",
    "tire-lockup": wheelRotation,
    "tire-spin": wheelRotation,
    "driving-brake-traction-loss": wheelRotation,
    "driving-throttle-traction-loss": wheelRotation,
    "tire-rapid-pressure-loss": tirePressure,
    "tire-pressure-imbalance": tirePressure,
    "driving-abs-activation": "Neither native ABS activity nor wheel-rotation inference is available",
    "driving-traction-control-activation": "Neither native traction-control activity nor wheel-rotation inference is available",
    "driving-unused-drs": "F1 telemetry capability unavailable",
    "mech-ers-depletion": "F1 telemetry capability unavailable",
    "driving-throttle-micro-lifts": "Wheel-rotation evidence for rear slip unavailable",
  });
  const usesOtherEvidence = ["driving-steering-sawing", "driving-late-braking-overshoot", "driving-understeer-scrub"];
  for (const id of ["driving-coasting", "driving-kerb-riding", "driving-low-pedal-window", ...usesOtherEvidence]) expect(reasons).not.toHaveProperty(id);
});

test("channels missing from one lap are told apart from channels the game lacks", () => {
  const samplesMissing = "Wheel-rotation samples unavailable in this lap";
  const reasons = unavailable("f1-2025");
  expect(reasons).toMatchObject({
    "tire-lockup": samplesMissing,
    "tire-spin": samplesMissing,
    "driving-brake-traction-loss": samplesMissing,
    "driving-throttle-traction-loss": samplesMissing,
    "driving-throttle-micro-lifts": samplesMissing,
    "driving-abs-activation": "Neither native ABS activity nor wheel-rotation samples are available",
    "driving-traction-control-activation": "Neither native traction-control activity nor wheel-rotation samples are available",
    "driving-unused-drs": "F1 extension telemetry unavailable in this lap",
    "mech-ers-depletion": "F1 extension telemetry unavailable in this lap",
  });
  for (const id of ["tire-overheat", "tire-core-overheat", "tire-rapid-pressure-loss", "driving-steering-sawing"]) expect(reasons).not.toHaveProperty(id);
});

test("unusable suspension travel and lap time are reported from the samples", () => {
  expect(unavailable("iracing", {
    CurrentLap: Number.NaN, SuspensionTravelMFL: 0, SuspensionTravelMFR: 0, SuspensionTravelMRL: 0, SuspensionTravelMRR: 0,
  })).toMatchObject({
    "driving-kerb-riding": "Direct suspension travel unavailable",
    "driving-low-pedal-window": "Lap time, speed or pedal inputs unavailable",
  });
});
