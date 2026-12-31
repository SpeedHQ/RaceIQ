import type { GameId } from "@raceiq/shared/games/ids";
import type { KunosExtendedData } from "@raceiq/shared/telemetry/kunos";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { PreparedKunosMotecCapture } from "./motec-synthesis";
import { MOTEC_STEER_LOCK_DEG, prepareKunosMotecCapture } from "./motec-synthesis";
import type { LdLog } from "@raceiq/game-sdk/motec/ld";
import type { MotecCarTrack, MotecConversionResult } from "@raceiq/game-sdk/motec/types";
import { parseAcEvoTrackId } from "@raceiq/game-ac-evo-metadata/identity";

type KunosGameId = Extract<GameId, "acc" | "ac-evo">;
type WheelValues = [number, number, number, number];
type ContactHeadings = KunosExtendedData["tireContactHeading"];

export interface KunosMotecPacketProfile {
  gameId: KunosGameId;
  drivetrainType: number;
  currentRaceTime: "lap" | "session";
  tireCompound: string;
  detailedTireTemperatures: boolean;
  brakePadWear: number;
  currentSectorIndex: number;
  trackGripStatus: string;
  includeUnknownCarModel: boolean;
}

const finite = (value: number): number => Number.isFinite(value) ? value : 0;
const zeroWheels = (): WheelValues => [0, 0, 0, 0];
const contactHeadings = (): ContactHeadings => [
  [0, 0, 0],
  [0, 0, 0],
  [0, 0, 0],
  [0, 0, 0],
];

function sampleAt(series: Float64Array, index: number): number {
  return finite(series[index] ?? 0);
}

function wheelSample(series: Float64Array[], index: number): WheelValues {
  return [
    finite(series[0]?.[index] ?? 0),
    finite(series[1]?.[index] ?? 0),
    finite(series[2]?.[index] ?? 0),
    finite(series[3]?.[index] ?? 0),
  ];
}

function kunosExtension(
  prepared: PreparedKunosMotecCapture,
  profile: KunosMotecPacketProfile,
  index: number,
  temperatures: WheelValues,
): KunosExtendedData {
  const detailedTemperatures = profile.detailedTireTemperatures
    ? temperatures
    : zeroWheels();
  return {
    tireCompound: profile.tireCompound,
    tireCoreTemp: [...detailedTemperatures],
    tireInnerTemp: [...detailedTemperatures],
    tireMiddleTemp: [...detailedTemperatures],
    tireOuterTemp: [...detailedTemperatures],
    tireCamber: zeroWheels(),
    wheelLoad: zeroWheels(),
    tireRadius: zeroWheels(),
    tireContactHeading: contactHeadings(),
    brakePadCompound: 0,
    brakePadWear: [
      profile.brakePadWear,
      profile.brakePadWear,
      profile.brakePadWear,
      profile.brakePadWear,
    ],
    tc: finite(prepared.tc[index] ?? 0),
    tcCut: 0,
    abs: finite(prepared.abs[index] ?? 0),
    engineMap: 0,
    brakeBias: Number.NaN,
    tcIntervention: 0,
    absIntervention: 0,
    tcRaw: 0,
    absRaw: 0,
    slipVibrations: 0,
    absVibrations: 0,
    rainIntensity: 0,
    trackGripStatus: profile.trackGripStatus,
    windSpeed: 0,
    windDirection: 0,
    flagStatus: "",
    drsAvailable: false,
    drsEnabled: false,
    pitStatus: "",
    isValidLap: true,
    fuelPerLap: 0,
    currentSectorIndex: profile.currentSectorIndex,
    lastSectorTime: 0,
    carDamage: { front: 0, rear: 0, left: 0, right: 0, centre: 0 },
  };
}

function acEvoIdentity(carTrack: MotecCarTrack): Pick<TelemetryPacket, "acEvoIdentity"> {
  const nativeTrack = parseAcEvoTrackId(carTrack.trackId);
  return {
    acEvoIdentity: {
      carName: carTrack.carModel,
      trackName: nativeTrack?.trackName ?? carTrack.trackName,
      trackConfiguration: nativeTrack?.trackConfiguration ?? "",
    },
  };
}

/** Raw logged pedals and steering; frames past a channel's last sample are unavailable. */
function nativeInputs({ inputFrames, steerDegrees, rawThrottle, rawThrottleUnit, rawBrake, rawBrakeUnit }: PreparedKunosMotecCapture, index: number): TelemetryPacket["nativeInputs"] {
  return {
    steering: index < inputFrames.steer ? steerDegrees[index] : NaN,
    steeringUnit: "deg",
    steeringPositive: "left",
    throttle: index < inputFrames.throttle ? rawThrottle[index] : NaN,
    throttleUnit: rawThrottleUnit,
    brake: index < inputFrames.brake ? rawBrake[index] : NaN,
    brakeUnit: rawBrakeUnit,
  };
}

interface LapTiming {
  bestLapSeconds: number;
  lastLapSeconds: number;
}

function convertPreparedKunosMotecPackets(
  prepared: PreparedKunosMotecCapture,
  carTrack: MotecCarTrack,
  profile: KunosMotecPacketProfile,
): TelemetryPacket[] {
  const packets = new Array<TelemetryPacket>(prepared.frameCount);
  let bestLapSeconds = 0;

  for (let index = 0; index < prepared.frameCount; index++) {
    const lap = prepared.lapIndexOf[index]!;
    const lastLapSeconds = lap > 0
      ? prepared.windows[lap - 1]![1] - prepared.windows[lap - 1]![0]
      : 0;
    if (lastLapSeconds > 0 && (bestLapSeconds === 0 || lastLapSeconds < bestLapSeconds)) {
      bestLapSeconds = lastLapSeconds;
    }
    packets[index] = motecPacket(prepared, carTrack, profile, index, { bestLapSeconds, lastLapSeconds });
  }

  return packets;
}

function motecPacket(
  prepared: PreparedKunosMotecCapture,
  carTrack: MotecCarTrack,
  profile: KunosMotecPacketProfile,
  index: number,
  { bestLapSeconds, lastLapSeconds }: LapTiming,
): TelemetryPacket {
  const lap = prepared.lapIndexOf[index]!;
  const sessionTimeSeconds = index * prepared.dt;
  const lapTimeSeconds = sessionTimeSeconds - prepared.windows[lap]![0];
  const suspension = wheelSample(prepared.suspensionTravel, index);
  const pressure = wheelSample(prepared.tyrePressure, index);
  const temperatures = wheelSample(prepared.tyreTemperature, index);
  const brakeTemperatures = wheelSample(prepared.brakeTemperature, index);
  const wheelSpeed = wheelSample(prepared.wheelSpeed, index);
  return {
    ...(profile.gameId === "ac-evo" ? acEvoIdentity(carTrack) : {}),
    gameId: profile.gameId,
    IsRaceOn: 1,
    TimestampMS: Date.now(),
    EngineMaxRpm: 0,
    EngineIdleRpm: 0,
    CurrentEngineRpm: sampleAt(prepared.rpm, index),
    AccelerationX: sampleAt(prepared.lateralG, index) * 9.80665,
    AccelerationY: 0,
    AccelerationZ: sampleAt(prepared.longitudinalG, index) * 9.80665,
    VelocityX: sampleAt(prepared.path.vx, index),
    VelocityY: 0,
    VelocityZ: sampleAt(prepared.path.vz, index),
    AngularVelocityX: 0,
    AngularVelocityY: sampleAt(prepared.yawRate, index),
    AngularVelocityZ: 0,
    Yaw: finite(-prepared.path.heading[index]!),
    Pitch: 0,
    Roll: 0,
    NormSuspensionTravelFL: 0,
    NormSuspensionTravelFR: 0,
    NormSuspensionTravelRL: 0,
    NormSuspensionTravelRR: 0,
    TireSlipRatioFL: Number.NaN,
    TireSlipRatioFR: Number.NaN,
    TireSlipRatioRL: Number.NaN,
    TireSlipRatioRR: Number.NaN,
    WheelRotationSpeedFL: wheelSpeed[0],
    WheelRotationSpeedFR: wheelSpeed[1],
    WheelRotationSpeedRL: wheelSpeed[2],
    WheelRotationSpeedRR: wheelSpeed[3],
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
    TireTempFL: temperatures[0],
    TireTempFR: temperatures[1],
    TireTempRL: temperatures[2],
    TireTempRR: temperatures[3],
    ...(profile.detailedTireTemperatures ? {
      TireCarcassTempFL: temperatures[0],
      TireCarcassTempFR: temperatures[1],
      TireCarcassTempRL: temperatures[2],
      TireCarcassTempRR: temperatures[3],
    } : {}),
    Boost: 0,
    Fuel: sampleAt(prepared.fuel, index),
    DistanceTraveled: sampleAt(prepared.sessionDistanceM, index),
    BestLap: bestLapSeconds,
    LastLap: lastLapSeconds,
    CurrentLap: lapTimeSeconds,
    CurrentRaceTime: profile.currentRaceTime === "session" ? sessionTimeSeconds : lapTimeSeconds,
    LapNumber: lap + 1,
    RacePosition: 1,
    nativeInputs: nativeInputs(prepared, index),
    Accel: Math.round(sampleAt(prepared.throttle, index) * 255),
    Brake: Math.round(sampleAt(prepared.brake, index) * 255),
    Clutch: Math.round(sampleAt(prepared.clutch, index) * 255),
    HandBrake: 0,
    Gear: Math.round(sampleAt(prepared.gear, index)),
    Steer: Math.round(Math.max(-1, Math.min(1, -sampleAt(prepared.steerDegrees, index) / MOTEC_STEER_LOCK_DEG)) * 127),
    NormDrivingLine: 0,
    NormAIBrakeDiff: 0,
    TireWearFL: -1,
    TireWearFR: -1,
    TireWearRL: -1,
    TireWearRR: -1,
    SurfaceRumbleFL: 0,
    SurfaceRumbleFR: 0,
    SurfaceRumbleRL: 0,
    SurfaceRumbleRR: 0,
    TireSlipAngleFL: Number.NaN,
    TireSlipAngleFR: Number.NaN,
    TireSlipAngleRL: Number.NaN,
    TireSlipAngleRR: Number.NaN,
    TireCombinedSlipFL: Number.NaN,
    TireCombinedSlipFR: Number.NaN,
    TireCombinedSlipRL: Number.NaN,
    TireCombinedSlipRR: Number.NaN,
    SuspensionTravelMFL: suspension[0],
    SuspensionTravelMFR: suspension[1],
    SuspensionTravelMRL: suspension[2],
    SuspensionTravelMRR: suspension[3],
    carId: carTrack.carId,
    ...(profile.includeUnknownCarModel && carTrack.carId === "" ? { carModelName: carTrack.carModel } : {}),
    CarClass: 0,
    CarPerformanceIndex: 0,
    DrivetrainType: profile.drivetrainType,
    NumCylinders: 0,
    PositionX: sampleAt(prepared.path.x, index),
    PositionY: 0,
    PositionZ: sampleAt(prepared.path.z, index),
    Speed: sampleAt(prepared.speedKmh, index) / 3.6,
    Power: 0,
    Torque: 0,
    trackId: carTrack.trackId,
    BrakeTempFrontLeft: brakeTemperatures[0],
    BrakeTempFrontRight: brakeTemperatures[1],
    BrakeTempRearLeft: brakeTemperatures[2],
    BrakeTempRearRight: brakeTemperatures[3],
    TirePressureFrontLeft: pressure[0],
    TirePressureFrontRight: pressure[1],
    TirePressureRearLeft: pressure[2],
    TirePressureRearRight: pressure[3],
    WeatherType: 0,
    TrackTemp: 0,
    AirTemp: 0,
    RainPercent: 0,
    acc: kunosExtension(prepared, profile, index, temperatures),
  };
}

export function convertKunosMotecToPackets(
  log: LdLog,
  beacons: number[],
  carTrack: MotecCarTrack,
  profile: KunosMotecPacketProfile,
): MotecConversionResult {
  const prepared = prepareKunosMotecCapture(log, beacons, {
    gameId: profile.gameId,
    trackId: carTrack.trackId,
  });
  const packets = convertPreparedKunosMotecPackets(prepared, carTrack, profile);
  return {
    packets,
    frameCount: prepared.frameCount,
    lapCount: prepared.windows.length,
    carTrack,
    missingChannels: prepared.missingChannels,
    sampleRates: log.channels.map((channel) => ({
      name: channel.name,
      hz: channel.effectiveFreq,
    })),
    yawFromLateralG: prepared.path.yawFromLateralG,
  };
}
