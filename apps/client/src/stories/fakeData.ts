/**
 * Fake telemetry data for Storybook stories.
 * All values are plausible real-world racing data.
 */

import type { LivePitData } from "@raceiq/shared/racing/live/types";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { LastPitTires } from "@raceiq/shared/telemetry/live/last-pit-tires";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { basePacket, fakePit, makeSemanticFixture } from "@raceiq/overlays/sample-telemetry";

// ── Forza Motorsport Fake Packet ─────────────────────────────────────────────

const fakeForzaPacket: TelemetryPacket = {
  ...basePacket,
  gameId: "fm-2023",
  CurrentEngineRpm: 6850,
  EngineMaxRpm: 8200,
  EngineIdleRpm: 950,
  // Forza sends tire temps in Fahrenheit
  TireTempFL: 205, // ~96°C
  TireTempFR: 208,
  TireTempRL: 215,
  TireTempRR: 212,
  Accel: 230,
  Brake: 0,
  Gear: 4,
  Speed: 55.6, // m/s ≈ 200 km/h
  Power: 380000,
  Torque: 520,
  carId: "1742", // BMW M4
  CarClass: 5,
  CarPerformanceIndex: 820,
  DrivetrainType: 1, // RWD
  NumCylinders: 6,
  Fuel: 0.68, // Forza: 0–1 fraction of tank
  LapNumber: 3,
  RacePosition: 1,
  TireWearFL: 0.08,
  TireWearFR: 0.09,
  TireWearRL: 0.12,
  TireWearRR: 0.11,
};

// ── ACC Fake Packet ──────────────────────────────────────────────────────────

export const fakeAccPacket: TelemetryPacket = {
  ...basePacket,
  gameId: "acc",
  CurrentEngineRpm: 7800,
  EngineMaxRpm: 9000,
  EngineIdleRpm: 1200,
  // ACC sends tire temps in Celsius
  TireTempFL: 88,
  TireTempFR: 91,
  TireTempRL: 86,
  TireTempRR: 89,
  BrakeTempFrontLeft: 380,
  BrakeTempFrontRight: 375,
  BrakeTempRearLeft: 280,
  BrakeTempRearRight: 275,
  TirePressureFrontLeft: 27.8,
  TirePressureFrontRight: 27.6,
  TirePressureRearLeft: 26.2,
  TirePressureRearRight: 26.0,
  WeatherType: 0,
  TrackTemp: 36,
  AirTemp: 22,
  Speed: 66.7, // m/s ≈ 240 km/h
  Power: 430000,
  Torque: 580,
  carId: "301", // Lamborghini Huracan GT3
  CarClass: 0,
  Gear: 5,
  Accel: 200,
  Brake: 0,
  Fuel: 38.2, // ACC: litres remaining
  FuelCapacity: 120, // ACC static shared-memory maxFuel
  LapNumber: 8,
  RacePosition: 2,
  TireWearFL: 0.25,
  TireWearFR: 0.26,
  TireWearRL: 0.3,
  TireWearRR: 0.29,
  acc: {
    tireCompound: "DHF",
    tireCoreTemp: [88, 91, 86, 89],
    tireInnerTemp: [92, 95, 90, 93],
    tireOuterTemp: [84, 87, 82, 85],
    tireCamber: [-0.052, -0.052, -0.035, -0.035],
    tireRadius: [0.33, 0.33, 0.33, 0.33],
    tireContactHeading: [
      [0.0, 0.0, 1.0],
      [0.0, 0.0, 1.0],
      [0.0, 0.0, 1.0],
      [0.0, 0.0, 1.0],
    ],
    brakePadCompound: 1,
    brakePadWear: [28.4, 28.2, 28.6, 28.5], // mm remaining (new = 29mm → ~98% health)
    tc: 3,
    tcCut: 0,
    abs: 4,
    engineMap: 2,
    brakeBias: 58.5,
    tcIntervention: 0,
    absIntervention: 0,
    tcRaw: 0.0,
    absRaw: 0.0,
    slipVibrations: 0.0,
    absVibrations: 0.0,
    rainIntensity: 0,
    trackGripStatus: "Green",
    windSpeed: 8.2,
    windDirection: 245,
    flagStatus: "Green",
    drsAvailable: false,
    drsEnabled: false,
    pitStatus: "None",
    fuelPerLap: 3.2,
    currentSectorIndex: 0,
    lastSectorTime: 42350,
    carDamage: {
      front: 0,
      rear: 0,
      left: 0,
      right: 0,
      centre: 0,
    },
    isValidLap: true,
  },
};

// AC Evo exposes continuous surface, core, pressure, and wear channels.
// AC Evo IDs use native trimmed model name and JSON [track, layout] tuple.
const fakeAcEvoPacket: TelemetryPacket = {
  ...fakeAccPacket,
  gameId: "ac-evo",
  carId: "lamborghini_huracan_gt3_evo2",
  trackId: JSON.stringify(["Spa", ""]),
  acEvoIdentity: { carName: "lamborghini_huracan_gt3_evo2", trackName: "Spa", trackConfiguration: "" },
  acc: { ...fakeAccPacket.acc!, sessionTimeLeftMs: 1_512_000 },
  TireTempFL: 82,
  TireTempFR: 85,
  TireTempRL: 80,
  TireTempRR: 83,
  TireCarcassTempFL: 88,
  TireCarcassTempFR: 91,
  TireCarcassTempRL: 86,
  TireCarcassTempRR: 89,
  TireSurfaceTempInnerFL: 92,
  TireSurfaceTempInnerFR: 95,
  TireSurfaceTempInnerRL: 88,
  TireSurfaceTempInnerRR: 91,
  TireSurfaceTempMiddleFL: 83,
  TireSurfaceTempMiddleFR: 86,
  TireSurfaceTempMiddleRL: 81,
  TireSurfaceTempMiddleRR: 84,
  TireSurfaceTempOuterFL: 74,
  TireSurfaceTempOuterFR: 76,
  TireSurfaceTempOuterRL: 72,
  TireSurfaceTempOuterRR: 75,
};

const fakeIRacingPacket: TelemetryPacket = {
  ...basePacket,
  gameId: "iracing",
  CurrentEngineRpm: 6400,
  EngineMaxRpm: 7600,
  EngineIdleRpm: 900,
  Speed: 61.1,
  Gear: 4,
  Accel: 205,
  Fuel: 44.8,
  FuelCapacity: 110,
  LapNumber: 12,
  RacePosition: 4,
  carId: "1001",
  trackId: "101",
  TirePressureFrontLeft: 27.2,
  TirePressureFrontRight: 27.4,
  TirePressureRearLeft: 26.8,
  TirePressureRearRight: 26.9,
  TireWearFL: 0.12,
  TireWearFR: 0.14,
  TireWearRL: 0.1,
  TireWearRR: 0.11,
  TireTempFL: 90,
  TireTempFR: 92,
  TireTempRL: 88,
  TireTempRR: 89,
  TireCarcassTempLeftFL: 70,
  TireCarcassTempLeftFR: 105,
  TireCarcassTempLeftRL: 68,
  TireCarcassTempLeftRR: 103,
  TireCarcassTempMiddleFL: 90,
  TireCarcassTempMiddleFR: 92,
  TireCarcassTempMiddleRL: 88,
  TireCarcassTempMiddleRR: 89,
  TireCarcassTempRightFL: 105,
  TireCarcassTempRightFR: 72,
  TireCarcassTempRightRL: 102,
  TireCarcassTempRightRR: 70,
};

export const fakeForzaSemanticFixture = makeSemanticFixture(fakeForzaPacket);
export const fakeAccSemanticFixture = makeSemanticFixture(fakeAccPacket);
export const fakeAcEvoSemanticFixture = makeSemanticFixture(fakeAcEvoPacket);
export const fakeIRacingSemanticFixture = makeSemanticFixture(fakeIRacingPacket);
export const fakeLastPitTires: LastPitTires = {
  carcassMiddleC: { wheels: { fl: 90, fr: 92, rl: 88, rr: 89 }, unchangedForMs: 125_000 },
  wear: { wheels: { fl: 0.12, fr: 0.14, rl: 0.1, rr: 0.11 }, unchangedForMs: 3_725_000 },
};

// Canonical visual-contract fixture. `simulator` satisfies telemetry-view
// identity only; snapshot stories never derive field availability from it.
export const fakeAllDataTelemetryView: LiveTelemetryView = {
  simulator: "f1-2025",
  streamId: "storybook-all-data",
  sessionId: 1,
  sequence: 1,
  observedAtMs: basePacket.TimestampMS,
  receivedAtMs: basePacket.TimestampMS,
  identity: {
    carId: basePacket.carId,
    trackId: basePacket.trackId,
    carClass: 6,
    performanceIndex: 900,
    drivetrainType: 1,
  },
  motion: {
    speedMps: 66.7,
    acceleration: { x: 0.12, z: 0.05 },
    position: { x: basePacket.PositionX, z: basePacket.PositionZ },
    attitude: { roll: 0.01, pitch: -0.02, yaw: 0.15 },
    distanceM: 3240,
  },
  inputs: { throttle: 0.78, brake: 0, steer: 0.03, gear: 7 },
  engine: { rpm: 7800, idleRpm: 1200, maxRpm: 9000, powerW: 430000, torqueNm: 580, boost: 0.6 },
  fuel: { amount: 42.5, capacity: 110 },
  timing: {
    lapNumber: 8,
    currentLapS: 61.645,
    lastLapS: 92.341,
    bestLapS: 91.98,
    totalLaps: 24,
    lapFraction: 0.6,
    racePosition: 3,
  },
  tires: {
    surfaceTemperatureC: {
      fl: { representative: 96 },
      fr: { representative: 98 },
      rl: { representative: 101 },
      rr: { representative: 99 },
    },
    coreTemperatureC: { fl: 104, fr: 106, rl: 109, rr: 107 },
    wear: { fl: 0.18, fr: 0.19, rl: 0.22, rr: 0.21 },
    pressurePsi: { fl: 23.1, fr: 23, rl: 21.5, rr: 21.4 },
    slipAngleRad: { fl: 0.5, fr: 0.5, rl: 0.8, rr: 0.8 },
    slipRatio: { fl: 0.02, fr: 0.02, rl: 0.04, rr: 0.04 },
    combinedSlip: { fl: 0.6, fr: 0.6, rl: 0.9, rr: 0.9 },
    rotationRadS: { fl: 180.5, fr: 181.2, rl: 183.4, rr: 182.8 },
    suspensionNormalized: { fl: 0.42, fr: 0.44, rl: 0.48, rr: 0.46 },
    suspensionTravelM: { fl: 0.025, fr: 0.026, rl: 0.028, rr: 0.027 },
    brakeTemperatureC: { fl: 580, fr: 575, rl: 420, rr: 418 },
    brakePadRemainingMm: { fl: 28.4, fr: 28.2, rl: 28.6, rr: 28.5 },
    radiusM: { fl: 0.33, fr: 0.33, rl: 0.33, rr: 0.33 },
    surfaceRumble: { fl: 0, fr: 0, rl: 0, rr: 0 },
    puddleDepth: { fl: 0, fr: 0, rl: 0, rr: 0 },
    onRumbleStrip: { fl: 0, fr: 0, rl: 0, rr: 0 },
    compound: "soft",
  },
  weather: { kind: 0, airTemperatureC: 28, trackTemperatureC: 42, rainPercent: 15 },
  aero: { drsActive: false, drsAvailable: true },
  hybrid: {},
  ers: { storeJ: 2800000, deployMode: 1, deployedThisLapJ: 800000, harvestedThisLapJ: 400000 },
  damage: {
    frontLeftWingPct: 0,
    frontRightWingPct: 0,
    rearWingPct: 0,
    floorPct: 2,
    diffuserPct: 0,
    sidepodPct: 0,
  },
  session: { type: "Race" },
  race: { pitStatus: 0 },
  competitors: [],
  statusBySemanticId: {},
  valuesBySemanticId: {},
  unitsBySemanticId: {},
};

export const fakeFuelOnlyPit: LivePitData = {
  ...fakePit,
  tireLapsToBad: null,
  tireLapsToCritical: null,
  tireEstimates: {
    toCliff: [null, null, null, null],
    toDead: [null, null, null, null],
    wearPerLap: [0, 0, 0, 0],
  },
  tireWearPerLap: 0,
  pitInLaps: fakePit.fuelLapsRemaining,
  limitedBy: "fuel",
  tireLapsRemaining: null,
};
