/**
 * Fake telemetry data for Storybook stories.
 * All values are plausible real-world racing data.
 */

import type { LivePitData, LiveSectorData } from "@raceiq/shared/racing/live/types";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { LiveTelemetryFrameMessageV1, LiveTelemetrySchemaMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { buildLiveTelemetryView } from "../lib/live-telemetry-view";
import { convertPacket, type DisplayPacket } from "../lib/convert-packet";

import { initGameAdapters } from "@raceiq/game-catalogs/games/init";

// Display fixtures are precomputed through the shared converter, which
// resolves against the adapter registry. Register eagerly so the module is
// self-sufficient regardless of import order (app startup and Storybook
// re-register the same adapters later; registration is idempotent).
initGameAdapters();
import type { LiveTelemetryView } from "../lib/live-telemetry-view";

// ── Shared base packet fields ────────────────────────────────────────────────

const basePacket = {
  IsRaceOn: 1,
  TimestampMS: 123456789,
  EngineMaxRpm: 18000,
  EngineIdleRpm: 3000,
  CurrentEngineRpm: 14200,
  AccelerationX: 0.12,
  AccelerationY: 9.81,
  AccelerationZ: 0.05,
  VelocityX: 1.2,
  VelocityY: 0.0,
  VelocityZ: 65.5,
  AngularVelocityX: 0.01,
  AngularVelocityY: 0.03,
  AngularVelocityZ: -0.02,
  Yaw: 0.15,
  Pitch: -0.02,
  Roll: 0.01,
  NormSuspensionTravelFL: 0.42,
  NormSuspensionTravelFR: 0.44,
  NormSuspensionTravelRL: 0.48,
  NormSuspensionTravelRR: 0.46,
  TireSlipRatioFL: 0.02,
  TireSlipRatioFR: 0.02,
  TireSlipRatioRL: 0.04,
  TireSlipRatioRR: 0.04,
  WheelRotationSpeedFL: 180.5,
  WheelRotationSpeedFR: 181.2,
  WheelRotationSpeedRL: 183.4,
  WheelRotationSpeedRR: 182.8,
  WheelOnRumbleStripFL: 0,
  WheelOnRumbleStripFR: 0,
  WheelOnRumbleStripRL: 0,
  WheelOnRumbleStripRR: 0,
  WheelInPuddleDepthFL: 0,
  WheelInPuddleDepthFR: 0,
  WheelInPuddleDepthRL: 0,
  WheelInPuddleDepthRR: 0,
  SurfaceRumbleFL_2: 0,
  SurfaceRumbleFR_2: 0,
  SurfaceRumbleRL_2: 0,
  SurfaceRumbleRR_2: 0,
  TireSlipCombinedFL_2: 0,
  Boost: 0.6,
  Fuel: 42.5, // litres remaining for litre-native fixtures
  DistanceTraveled: 3240,
  BestLap: 92.341,
  LastLap: 92.341, // lap 4
  CurrentLap: 61.645, // S1 29.845 + S2 31.8 elapsed so far
  CurrentRaceTime: 445.2,
  LapNumber: 5,
  RacePosition: 3,
  Accel: 220,
  Brake: 0,
  Clutch: 0,
  HandBrake: 0,
  Gear: 7,
  Steer: 4,
  NormDrivingLine: 0,
  NormAIBrakeDiff: 0,
  // TireWear is 0–1 fraction worn (0 = new, 1 = dead)
  TireWearFL: 0.18,
  TireWearFR: 0.19,
  TireWearRL: 0.22,
  TireWearRR: 0.21,
  SurfaceRumbleFL: 0,
  SurfaceRumbleFR: 0,
  SurfaceRumbleRL: 0,
  SurfaceRumbleRR: 0,
  TireSlipAngleFL: 0.5,
  TireSlipAngleFR: 0.5,
  TireSlipAngleRL: 0.8,
  TireSlipAngleRR: 0.8,
  TireCombinedSlipFL: 0.6,
  TireCombinedSlipFR: 0.6,
  TireCombinedSlipRL: 0.9,
  TireCombinedSlipRR: 0.9,
  SuspensionTravelMFL: 0.025,
  SuspensionTravelMFR: 0.026,
  SuspensionTravelMRL: 0.028,
  SuspensionTravelMRR: 0.027,
  carId: "42",
  CarClass: 6,
  CarPerformanceIndex: 900,
  DrivetrainType: 1,
  NumCylinders: 4,
  PositionX: 120.5,
  PositionY: 0.0,
  PositionZ: 340.2,
  Speed: 72.3, // m/s ≈ 260 km/h
  Power: 550000,
  Torque: 380,
  trackId: "7",
};

// ── F1 2025 Fake Packet ──────────────────────────────────────────────────────

export const fakeF1Packet: TelemetryPacket = {
  ...basePacket,
  gameId: "f1-2025",
  Fuel: 42.5 / 110, // F1 parser normalizes fuel to tank fraction
  FuelCapacity: 110,
  CurrentEngineRpm: 14200,
  EngineMaxRpm: 15000,
  EngineIdleRpm: 4000,
  TireTempFL: 96,
  TireTempFR: 98,
  TireTempRL: 101,
  TireTempRR: 99,
  TireCarcassTempFL: 104,
  TireCarcassTempFR: 106,
  TireCarcassTempRL: 109,
  TireCarcassTempRR: 107,
  DrsActive: 0,
  ErsStoreEnergy: 2800000,
  ErsDeployMode: 1,
  ErsDeployed: 800000,
  ErsHarvested: 400000,
  WeatherType: 0,
  TrackTemp: 42,
  AirTemp: 28,
  RainPercent: 15,
  TyreCompound: 16, // soft
  BrakeTempFrontLeft: 580,
  BrakeTempFrontRight: 575,
  BrakeTempRearLeft: 420,
  BrakeTempRearRight: 418,
  TirePressureFrontLeft: 23.1,
  TirePressureFrontRight: 23.0,
  TirePressureRearLeft: 21.5,
  TirePressureRearRight: 21.4,
  f1: {
    drsAllowed: true,
    drsActivated: false,
    drsZoneApproaching: true,
    ersStoreEnergy: 2800000,
    ersDeployMode: 1,
    ersDeployedThisLap: 800000,
    ersHarvestedThisLap: 400000,
    tyreCompound: "soft",
    tyreVisualCompound: 16,
    tyreAge: 8,
    weather: 0,
    trackTemperature: 42,
    airTemperature: 28,
    rainPercentage: 15,
    sessionType: "Race",
    totalLaps: 57,
    currentSector: 2, // in sector 2 (1-indexed)
    sector1Time: 29.845,
    sector2Time: 0, // not yet completed
    brakeTempFL: 580,
    brakeTempFR: 575,
    brakeTempRL: 420,
    brakeTempRR: 418,
    tyrePressureFL: 23.1,
    tyrePressureFR: 23.0,
    tyrePressureRL: 21.5,
    tyrePressureRR: 21.4,
    frontLeftWingDamage: 0,
    frontRightWingDamage: 0,
    rearWingDamage: 0,
    floorDamage: 2,
    diffuserDamage: 0,
    sidepodDamage: 0,
    tractionControl: 2,
    antiLockBrakes: 4,
    fuelMix: 1,
    frontBrakeBias: 57,
    pitLimiterStatus: 0,
    fuelRemainingLaps: 15.2,
    drsActivationDistance: 48,
    actualTyreCompound: 19,
    vehicleFIAFlags: 0,
    enginePowerICE: 455000,
    enginePowerMGUK: 120000,
    tyresDamageFL: 0,
    tyresDamageFR: 0,
    tyresDamageRL: 0,
    tyresDamageRR: 0,
    brakesDamageFL: 0,
    brakesDamageFR: 0,
    brakesDamageRL: 0,
    brakesDamageRR: 0,
    tyreBlistersFL: 0,
    tyreBlistsFR: 0,
    tyreBlistersRL: 0,
    tyreBlistersRR: 0,
    drsFault: 0,
    ersFault: 0,
    gearBoxDamage: 0,
    engineDamage: 0,
    engineMGUHWear: 12,
    engineESWear: 8,
    engineCEWear: 5,
    engineICEWear: 3,
    engineMGUKWear: 10,
    engineTCWear: 7,
    tyresInnerTempFL: 102,
    tyresInnerTempFR: 104,
    tyresInnerTempRL: 108,
    tyresInnerTempRR: 106,
    engineTemperature: 105,
    surfaceTypeFL: 0,
    surfaceTypeFR: 0,
    surfaceTypeRL: 0,
    surfaceTypeRR: 0,
    suggestedGear: 7,
    currentLapInvalid: 0,
    penalties: 0,
    totalWarnings: 0,
    cornerCuttingWarnings: 0,
    driverStatus: 1,
    pitLaneTimerActive: 0,
    pitLaneTimeInLaneInMS: 0,
    speedTrapFastestSpeed: 342.5,
    gridPosition: 3,
    safetyCarStatus: 0,
    trackLength: 5412,
    pitSpeedLimit: 80,
    formula: 0,
    sector2LapDistanceStart: 1890,
    sector3LapDistanceStart: 3540,
    pitStopWindowIdealLap: 28,
    pitStopWindowLatestLap: 34,
    lastS1: 29.845,
    lastS2: 0,
    lastS3: 0,
    grid: [
      {
        position: 1,
        driverId: 1,
        teamId: 1,
        name: "M. VERSTAPPEN",
        currentLapTime: 28.1,
        lastLapTime: 92.841,
        bestLapTime: 92.341,
        gapToLeader: 0,
        gapToCarAhead: 0,
        pitStatus: 0,
        numPitStops: 0,
        tyreCompound: "medium",
        tyreAge: 12,
        penalties: 0,
        bestS1: 28.4,
        bestS2: 32.1,
        bestS3: 31.8,
        lastS1: 28.6,
        lastS2: 32.3,
        lastS3: 31.9,
      },
      {
        position: 2,
        driverId: 4,
        teamId: 6,
        name: "C. LECLERC",
        currentLapTime: 28.4,
        lastLapTime: 92.905,
        bestLapTime: 92.68,
        gapToLeader: 0.3,
        gapToCarAhead: 0.3,
        pitStatus: 0,
        numPitStops: 0,
        tyreCompound: "medium",
        tyreAge: 12,
        penalties: 0,
        bestS1: 28.5,
        bestS2: 32.2,
        bestS3: 32.0,
        lastS1: 28.7,
        lastS2: 32.4,
        lastS3: 31.8,
      },
      {
        position: 3,
        driverId: 44,
        teamId: 1,
        name: "L. HAMILTON",
        currentLapTime: 28.5,
        lastLapTime: 93.105,
        bestLapTime: 92.99,
        gapToLeader: 0.8,
        gapToCarAhead: 0.5,
        pitStatus: 0,
        numPitStops: 0,
        tyreCompound: "soft",
        tyreAge: 8,
        penalties: 0,
        bestS1: 29.8,
        bestS2: 32.4,
        bestS3: 31.7,
        lastS1: 29.8,
        lastS2: 32.4,
        lastS3: 30.9,
      },
      {
        position: 4,
        driverId: 16,
        teamId: 6,
        name: "G. RUSSELL",
        currentLapTime: 29.1,
        lastLapTime: 93.421,
        bestLapTime: 93.1,
        gapToLeader: 1.4,
        gapToCarAhead: 0.6,
        pitStatus: 0,
        numPitStops: 0,
        tyreCompound: "soft",
        tyreAge: 8,
        penalties: 0,
        bestS1: 29.5,
        bestS2: 32.5,
        bestS3: 31.1,
        lastS1: 29.8,
        lastS2: 32.6,
        lastS3: 31.0,
      },
      {
        position: 5,
        driverId: 55,
        teamId: 3,
        name: "C. SAINZ",
        currentLapTime: 29.3,
        lastLapTime: 93.812,
        bestLapTime: 93.4,
        gapToLeader: 2.1,
        gapToCarAhead: 0.7,
        pitStatus: 0,
        numPitStops: 1,
        tyreCompound: "hard",
        tyreAge: 4,
        penalties: 0,
        bestS1: 29.7,
        bestS2: 32.7,
        bestS3: 31.0,
        lastS1: 30.0,
        lastS2: 32.8,
        lastS3: 31.0,
      },
    ],
  },
};
const semanticFixtureIds = [
"identity.car-id",
"identity.track-id",
"identity.car-class",
"identity.car-performance-index",
"identity.drivetrain-type",
"motion.speed",
"motion.acceleration-x",
"motion.acceleration-z",
"motion.position-x",
"motion.position-z",
"motion.roll",
"motion.pitch",
"motion.yaw",
"inputs.accel",
"inputs.brake",
"inputs.steer",
"inputs.gear",
"engine.current-engine-rpm",
"engine.engine-max-rpm",
"engine.engine-idle-rpm",
"engine.power",
"engine.torque",
"engine.boost",
"fuel.fuel",
"fuel.fuel-capacity",
"timing.best-lap",
"timing.last-lap",
"timing.current-lap",
"timing.lap-number",
"timing.distance-traveled",
"race.race-position",
"tire.temperature.surface.representative",
"tire.temperature.core",
"tire.temperature.carcass.left",
"tire.temperature.carcass.middle",
"tire.temperature.carcass.right",
"tires.tire-wear",
"tires.tire-pressure",
"brakes.brake-temp",
"aero.drs-active",
"aero.drs-available",
"aero.drs-zone-approaching",
"weather.weather-type",
"weather.track-temp",
"weather.air-temp",
"weather.rain-percent",
"fuel.ers-store-energy",
"fuel.ers-deploy-mode",
"fuel.ers-deployed",
"fuel.ers-harvested",
];

export function makeSemanticFixture(raw: TelemetryPacket) {
  const toCelsius = (value: number | undefined) => (raw.gameId === "fm-2023" && value !== undefined ? ((value - 32) * 5) / 9 : value);
  const values: unknown[] = semanticFixtureIds.map((id) => {
    const f1 = raw.f1 as Record<string, unknown> | undefined;
    const map: Record<string, unknown> = {
      "identity.car-id": raw.carId,
      "identity.track-id": raw.trackId,
      "identity.car-class": raw.CarClass,
      "identity.car-performance-index": raw.CarPerformanceIndex,
      "identity.drivetrain-type": raw.DrivetrainType,
      "motion.speed": raw.Speed,
      "motion.acceleration-x": raw.AccelerationX,
      "motion.acceleration-z": raw.AccelerationZ,
      "motion.position-x": raw.PositionX,
      "motion.position-z": raw.PositionZ,
      "motion.roll": raw.Roll,
      "motion.pitch": raw.Pitch,
      "motion.yaw": raw.Yaw,
      "inputs.accel": raw.Accel,
      "inputs.brake": raw.Brake,
      "inputs.steer": raw.Steer,
      "inputs.gear": raw.Gear,
      "engine.current-engine-rpm": raw.CurrentEngineRpm,
      "engine.engine-max-rpm": raw.EngineMaxRpm,
      "engine.engine-idle-rpm": raw.EngineIdleRpm,
      "engine.power": raw.Power,
      "engine.torque": raw.Torque,
      "engine.boost": raw.Boost,
      "fuel.fuel": raw.Fuel,
      "fuel.fuel-capacity": raw.FuelCapacity,
      "timing.best-lap": raw.BestLap,
      "timing.last-lap": raw.LastLap,
      "timing.current-lap": raw.CurrentLap,
      "timing.lap-number": raw.LapNumber,
      "timing.distance-traveled": raw.DistanceTraveled,
      "race.race-position": raw.RacePosition,
      "tire.temperature.surface.representative": [raw.TireTempFL, raw.TireTempFR, raw.TireTempRL, raw.TireTempRR].map(toCelsius),
      "tire.temperature.core": [raw.TireCarcassTempFL, raw.TireCarcassTempFR, raw.TireCarcassTempRL, raw.TireCarcassTempRR].map(toCelsius),
      "tire.temperature.carcass.representative": [raw.TireCarcassAverageTempFL, raw.TireCarcassAverageTempFR, raw.TireCarcassAverageTempRL, raw.TireCarcassAverageTempRR],
      "tire.temperature.surface.inner": [raw.TireSurfaceTempInnerFL, raw.TireSurfaceTempInnerFR, raw.TireSurfaceTempInnerRL, raw.TireSurfaceTempInnerRR],
      "tire.temperature.surface.middle": [raw.TireSurfaceTempMiddleFL, raw.TireSurfaceTempMiddleFR, raw.TireSurfaceTempMiddleRL, raw.TireSurfaceTempMiddleRR],
      "tire.temperature.surface.outer": [raw.TireSurfaceTempOuterFL, raw.TireSurfaceTempOuterFR, raw.TireSurfaceTempOuterRL, raw.TireSurfaceTempOuterRR],
      "tire.temperature.carcass.left": [raw.TireCarcassTempLeftFL, raw.TireCarcassTempLeftFR, raw.TireCarcassTempLeftRL, raw.TireCarcassTempLeftRR],
      "tire.temperature.carcass.middle": [raw.TireCarcassTempMiddleFL, raw.TireCarcassTempMiddleFR, raw.TireCarcassTempMiddleRL, raw.TireCarcassTempMiddleRR],
      "tire.temperature.carcass.right": [raw.TireCarcassTempRightFL, raw.TireCarcassTempRightFR, raw.TireCarcassTempRightRL, raw.TireCarcassTempRightRR],
      "tires.tire-wear": raw.gameId === "acc" ? undefined : [raw.TireWearFL, raw.TireWearFR, raw.TireWearRL, raw.TireWearRR],
      "tires.tire-pressure": [
        f1?.tyrePressureFL ?? raw.TirePressureFrontLeft,
        f1?.tyrePressureFR ?? raw.TirePressureFrontRight,
        f1?.tyrePressureRL ?? raw.TirePressureRearLeft,
        f1?.tyrePressureRR ?? raw.TirePressureRearRight,
      ],
      "brakes.brake-temp": [
        f1?.brakeTempFL ?? raw.BrakeTempFrontLeft,
        f1?.brakeTempFR ?? raw.BrakeTempFrontRight,
        f1?.brakeTempRL ?? raw.BrakeTempRearLeft,
        f1?.brakeTempRR ?? raw.BrakeTempRearRight,
      ],
      "weather.weather-type": f1?.weather,
      "weather.track-temp": f1?.trackTemperature,
      "weather.air-temp": f1?.airTemperature,
      "weather.rain-percent": f1?.rainPercentage,
      "aero.drs-active": f1?.drsActivated,
      "aero.drs-available": f1?.drsAllowed,
      "aero.drs-zone-approaching": f1?.drsZoneApproaching,
      "fuel.ers-store-energy": f1?.ersStoreEnergy,
      "fuel.ers-deploy-mode": f1?.ersDeployMode,
      "fuel.ers-deployed": f1?.ersDeployedThisLap,
      "fuel.ers-harvested": f1?.ersHarvestedThisLap,
    };
    return map[id];
  });
  const schema: LiveTelemetrySchemaMessageV1 = {
    type: "telemetry-schema",
    protocolVersion: 1,
    schemaId: `storybook-${raw.gameId}`,
    simulator: raw.gameId,
    catalogVersion: "storybook",
    catalogHash: "storybook",
    catalogSchemaVersion: "1",
    parserVersion: "storybook",
    resolverVersion: "storybook",
    derivationVersion: "storybook",
    definitions: semanticFixtureIds.map((semanticId) => ({
      semanticId,
      unit: semanticId.startsWith("tire.temperature.") ? "°C" : null,
      mappingStatus: raw.gameId === "fm-2023" && semanticId === "tire.temperature.surface.representative" ? ("normalized" as const) : ("direct" as const),
      schemaVersion: "1",
      limitations: [],
    })),
  };
  const frame: LiveTelemetryFrameMessageV1 = {
    type: "telemetry-frame",
    protocolVersion: 1,
    schemaId: schema.schemaId,
    streamId: "storybook",
    sessionId: 1,
    sequence: 1,
    observedAt: { domain: "session", milliseconds: raw.TimestampMS },
    receivedAtMs: raw.TimestampMS,
    values: values as never[],
    context: {},
  };
  return { schema, frame, view: buildLiveTelemetryView(schema, frame)! };
}

export const fakeF1SemanticFixture = makeSemanticFixture(fakeF1Packet);

// ── Forza Motorsport Fake Packet ─────────────────────────────────────────────

export const fakeForzaPacket: TelemetryPacket = {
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
export const fakeAcEvoPacket: TelemetryPacket = {
  ...fakeAccPacket,
  gameId: "ac-evo",
  carId: "lamborghini_huracan_gt3_evo2",
  trackId: JSON.stringify(["Spa", ""]),
  acEvoIdentity: { carName: "lamborghini_huracan_gt3_evo2", trackName: "Spa", trackConfiguration: "" },
  TireTempFL: 82,
  TireTempFR: 85,
  TireTempRL: 80,
  TireTempRR: 83,
  TireCarcassTempFL: 88,
  TireCarcassTempFR: 91,
  TireCarcassTempRL: 86,
  TireCarcassTempRR: 89,
};

export const fakeIRacingPacket: TelemetryPacket = {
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

function makeDisplayPacket(raw: TelemetryPacket): DisplayPacket {
  // Same canonical conversion the app uses — story fixtures stay honest.
  return convertPacket(raw, "kmh", "C");
}

export const fakeF1DisplayPacket: DisplayPacket = makeDisplayPacket(fakeF1Packet);
export const fakeForzaDisplayPacket: DisplayPacket = makeDisplayPacket(fakeForzaPacket);
export const fakeAccDisplayPacket: DisplayPacket = makeDisplayPacket(fakeAccPacket);
export const fakeAcEvoDisplayPacket: DisplayPacket = makeDisplayPacket(fakeAcEvoPacket);
export const fakeForzaSemanticFixture = makeSemanticFixture(fakeForzaPacket);
export const fakeAccSemanticFixture = makeSemanticFixture(fakeAccPacket);
export const fakeAcEvoSemanticFixture = makeSemanticFixture(fakeAcEvoPacket);
export const fakeIRacingSemanticFixture = makeSemanticFixture(fakeIRacingPacket);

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
    position: { x: 120.5, z: 340.2 },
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
// ── Sector Data ──────────────────────────────────────────────────────────────
// We are on lap 5, partway through S2.
// Last completed lap = lap 4: S1=29.845 S2=32.21 S3=30.286 → 92.341
// Best sectors across all laps: S1=29.8 (lap3), S2=32.21 (lap4), S3=30.286 (lap4)
// Current lap: S1=29.845 done, S2 running at ~31.8 (on pace for purple)

export const fakeSectors: LiveSectorData = {
  sectorCount: 3,
  currentSector: 1, // 0-indexed: in sector 2
  currentSectorTime: 31.8, // elapsed time in current sector (S2)
  currentTimes: [29.845, 31.8, 0], // S1 done, S2 in progress
  lastTimes: [29.845, 32.21, 30.286], // lap 4 sectors (sum = 92.341)
  bestTimes: [29.8, 32.21, 30.286], // best S1 from lap3, S2+S3 from lap4
  lastLapTime: 92.341, // lap 4
  bestLapTime: 92.341, // lap 4 is best
  estimatedLap: 92.686, // S1=29.845 + S2~31.8 + bestS3=30.286 est → ≈91.9 optimistic; use 92.686
  deltaToBest: 0.345, // on track for +0.345 vs best
  deltaToLast: 0.345, // same as best this session
};

// ── Pit Data ─────────────────────────────────────────────────────────────────

export const fakePit: LivePitData = {
  fuelPerLap: 2.8,
  fuelLapsRemaining: 15.2, // 42.5L ÷ 2.8L/lap
  currentLapFuelUsed: 1.4,
  tireLapsToBad: 12,
  tireLapsToCritical: 22,
  tireEstimates: {
    toCliff: [13, 13, 11, 12],
    toDead: [23, 23, 21, 22],
    wearPerLap: [0.028, 0.029, 0.032, 0.031], // fraction per lap (×100 = % per lap)
  },
  tireWearPerLap: 0.032,
  pitInLaps: 12,
  limitedBy: "tires",
  trackLength: 5412,
  estimateSource: "session",
  cliffPct: 40,
  deadPct: 20,
  tireLapsRemaining: 12,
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

// ── Session Laps ─────────────────────────────────────────────────────────────

export const fakeSessionLaps: LapMeta[] = [
  { id: 1, sessionId: 1, lapNumber: 1, lapTime: 95.42, isValid: true, classification: null, createdAt: "2026-04-13T10:00:00Z", carId: "42", trackId: "7", sectorTimes: [30.1, 33.5, 31.82], processing: { state: "ready", stage: null, error: null } },
  { id: 2, sessionId: 1, lapNumber: 2, lapTime: 93.841, isValid: true, classification: null, createdAt: "2026-04-13T10:02:00Z", carId: "42", trackId: "7", sectorTimes: [29.9, 32.6, 31.34], processing: { state: "ready", stage: null, error: null } },
  { id: 3, sessionId: 1, lapNumber: 3, lapTime: 93.105, isValid: true, classification: null, createdAt: "2026-04-13T10:04:00Z", carId: "42", trackId: "7", sectorTimes: [29.8, 32.4, 30.9], processing: { state: "ready", stage: null, error: null } },
  { id: 4, sessionId: 1, lapNumber: 4, lapTime: 92.341, isValid: true, classification: null, createdAt: "2026-04-13T10:06:00Z", carId: "42", trackId: "7", sectorTimes: [29.845, 32.21, 30.286], processing: { state: "ready", stage: null, error: null } },
  { id: 5, sessionId: 1, lapNumber: 5, lapTime: 92.655, isValid: true, classification: null, createdAt: "2026-04-13T10:08:00Z", carId: "42", trackId: "7", sectorTimes: [29.88, 32.34, 30.435], processing: { state: "ready", stage: null, error: null } },
  { id: 6, sessionId: 1, lapNumber: 6, lapTime: 92.58, isValid: true, classification: null, createdAt: "2026-04-13T10:10:00Z", carId: "42", trackId: "7", sectorTimes: [29.86, 32.31, 30.41], processing: { state: "ready", stage: null, error: null } },
  { id: 7, sessionId: 1, lapNumber: 7, lapTime: 93.02, isValid: true, classification: null, createdAt: "2026-04-13T10:12:00Z", carId: "42", trackId: "7", sectorTimes: [29.95, 32.55, 30.52], processing: { state: "ready", stage: null, error: null } },
  { id: 8, sessionId: 1, lapNumber: 8, lapTime: 92.401, isValid: true, classification: null, createdAt: "2026-04-13T10:14:00Z", carId: "42", trackId: "7", sectorTimes: [29.8, 32.22, 30.381], processing: { state: "ready", stage: null, error: null } },
  { id: 9, sessionId: 1, lapNumber: 9, lapTime: 92.278, isValid: true, classification: null, createdAt: "2026-04-13T10:16:00Z", carId: "42", trackId: "7", sectorTimes: [29.81, 32.19, 30.278], processing: { state: "ready", stage: null, error: null } },
  { id: 10, sessionId: 1, lapNumber: 10, lapTime: 91.98, isValid: true, classification: null, createdAt: "2026-04-13T10:18:00Z", carId: "42", trackId: "7", sectorTimes: [29.68, 32.05, 30.25], processing: { state: "ready", stage: null, error: null } },
];

// Deterministic PRNG (mulberry32) so generated laps stay stable across renders.
function mulberry32(seed: number) {
  return () => {
    seed += 0x6d2b79f5;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function generateFakeSessionLaps(count: number, seed = 1): LapMeta[] {
  const rand = mulberry32(seed);
  const baseS1 = 29.7;
  const baseS2 = 32.1;
  const baseS3 = 30.25;
  const start = Date.parse("2026-04-13T10:00:00Z");
  const laps: LapMeta[] = [];
  for (let i = 0; i < count; i++) {
    const driftS1 = (rand() - 0.5) * 0.6 + Math.sin(i / 7) * 0.15;
    const driftS2 = (rand() - 0.5) * 0.8 + Math.cos(i / 9) * 0.2;
    const driftS3 = (rand() - 0.5) * 0.5 + Math.sin(i / 5) * 0.1;
    const s1 = +(baseS1 + driftS1).toFixed(3);
    const s2 = +(baseS2 + driftS2).toFixed(3);
    const s3 = +(baseS3 + driftS3).toFixed(3);
    laps.push({
      id: i + 1,
      sessionId: 1,
      lapNumber: i + 1,
      lapTime: +(s1 + s2 + s3).toFixed(3),
      classification: null,
      isValid: rand() > 0.05,
      createdAt: new Date(start + i * 120_000).toISOString(),
      carId: "42",
      trackId: "7",
      sectorTimes: [s1, s2, s3],
      processing: { state: "ready", stage: null, error: null },
    });
  }
  return laps;
}
