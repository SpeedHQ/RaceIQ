import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { composeRaceRoomTrackName } from "@raceiq/game-raceroom-metadata/index";
import { decodeRaceRoomFrame } from "./frame";

// Offsets in the packed RaceRoom 3.6 r3e_shared header.
export const R3E = {
  game_mode: 16,
  game_paused: 20,
  game_in_menus: 24,
  game_in_replay: 28,
  track_name: 600,
  layout_name: 664,
  layout_id: 732,
  layout_length: 736,
  sector_start_factors: 740,
  event_index: 776,
  session_type: 780,
  session_iteration: 784,
  session_time_remaining: 820,
  in_pitlane: 848,
  position: 988,
  completed_laps: 1028,
  current_lap_valid: 1032,
  track_sector: 1036,
  lap_distance: 1040,
  lap_distance_fraction: 1044,
  lap_time_best_self: 1068,
  lap_time_previous_self: 1084,
  sector_time_previous_self: 1088,
  lap_time_current_self: 1100,
  time_delta_best_self: 1132,
  prev_lap_valid: 1180,
  control_type: 1388,
  car_speed: 1392,
  engine_rps: 1396,
  max_engine_rps: 1400,
  gear: 1408,
  fuel_left: 1456,
  fuel_capacity: 1460,
  throttle_raw: 1504,
  brake_raw: 1512,
  clutch_raw: 1520,
  steer_input_raw: 1524,
  tire_rps: 1632,
  tire_wear: 1680,
  tire_pressure: 1712,
  tire_temp: 1744,
  brake_temp: 1856,
  player_game_simulation_ticks: 44,
  player_game_simulation_time: 48,
  player_position: 56,
  player_local_velocity: 104,
  player_local_acceleration: 152,
  car_orientation: 1428,
  player_local_angular_velocity: 272,
  player_suspension_deflection: 392,
  player_engine_torque: 336,
  model_id: 1268,
  class_id: 1264,
} as const;

const sessions = ["practice", "qualifying", "race", "warmup"];
const rpmPerRadSecond = 60 / (2 * Math.PI);
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const input = (value: number) => Math.round(clamp(value, 0, 1) * 255);

export function isRaceRoomSessionEnd(memory: Buffer): boolean {
  return memory.readInt32LE(R3E.game_in_menus) === 1 ||
    memory.readInt32LE(R3E.game_in_replay) === 1 ||
    memory.readInt32LE(R3E.session_type) < 0;
}

function readRaceRoomData(memory: Buffer, sessionType: string, length: number, distance: number): NonNullable<TelemetryPacket["raceroom"]> {
  const int = (offset: number) => memory.readInt32LE(offset);
  const f = (offset: number) => memory.readFloatLE(offset);
  const name = (offset: number) => memory.toString("utf8", offset, offset + 64).split("\0")[0]!.trim();
  const nativeFraction = f(R3E.lap_distance_fraction);
  const sectorStarts = [0, 4, 8].map(offset => f(R3E.sector_start_factors + offset));
  const hasSectors = sectorStarts.every(Number.isFinite) && sectorStarts[0] === 0 &&
    sectorStarts[1]! > 0 && sectorStarts[1]! < sectorStarts[2]! && sectorStarts[2]! < 1;
  const sectorTimes = [0, 4, 8].map(offset => f(R3E.sector_time_previous_self + offset));
  const previousValid = int(R3E.prev_lap_valid);
  const delta = f(R3E.time_delta_best_self);
  return {
    trackName: composeRaceRoomTrackName(name(R3E.track_name), name(R3E.layout_name)),
    sessionType,
    trackLengthM: length,
    lapFraction: nativeFraction >= 0 && nativeFraction <= 1 ? nativeFraction : clamp(distance / length, 0, 1),
    sectorStarts: hasSectors ? sectorStarts : [],
    sector: int(R3E.track_sector),
    previousSectorTimes: sectorTimes.every(value => Number.isFinite(value) && value > 0) ? sectorTimes : [],
    lapInvalidated: int(R3E.current_lap_valid) === 0,
    previousLapValid: previousValid === 0 ? false : previousValid === 1 ? true : undefined,
    deltaToBestSeconds: Number.isFinite(delta) && delta !== -1000 ? delta : undefined,
    inPits: int(R3E.in_pitlane) === 1,
  };
}

export function normalizeRaceRoomFrame(raw: Buffer): TelemetryPacket | null {
  const frame = decodeRaceRoomFrame(raw);
  if (!frame) return null;
  const { memory, timestampMs, epoch } = frame;
  const int = (offset: number) => memory.readInt32LE(offset);
  const f = (offset: number) => memory.readFloatLE(offset);
  const double = (offset: number) => memory.readDoubleLE(offset);
  const session = int(R3E.session_type);
  const carId = int(R3E.model_id);
  const layoutId = int(R3E.layout_id);
  const laps = int(R3E.completed_laps);
  const length = f(R3E.layout_length);
  const distance = f(R3E.lap_distance);
  const speed = f(R3E.car_speed);
  const pos = [0, 8, 16].map(offset => double(R3E.player_position + offset));
  if (isRaceRoomSessionEnd(memory) || int(R3E.game_paused) === 1 || int(R3E.control_type) !== 0 ||
      !sessions[session] || carId <= 0 || layoutId <= 0 || laps < 0 || length <= 0 || distance < 0 ||
      speed < 0 || ![length, distance, speed, ...pos].every(Number.isFinite)) return null;
  const currentTime = f(R3E.lap_time_current_self);
  const gear = int(R3E.gear);
  const nativeYaw = f(R3E.car_orientation + 4);
  // RaceRoom world Z is mirrored relative canonical X east / Z south, so position Z and native yaw are negated once here.
  const canonicalYaw = Number.isFinite(nativeYaw) ? Math.atan2(-Math.sin(nativeYaw), Math.cos(nativeYaw)) : 0;
  const finite = (value: number) => Number.isFinite(value) ? value : 0;
  const finiteOrNaN = (value: number) => Number.isFinite(value) ? value : Number.NaN;
  const positive = (value: number) => Math.max(0, finite(value));
  const available = (value: number) => Number.isFinite(value) && value !== -1 ? value : Number.NaN;
  const nonNegativeAvailable = (value: number) => {
    const reading = available(value);
    return reading >= 0 ? reading : Number.NaN;
  };
  // RaceRoom reports remaining wear (1 = new); RaceIQ stores consumed wear. Check unavailable before clamping.
  const tireWear = (value: number) => {
    if (!Number.isFinite(value) || value < 0) return Number.NaN;
    return 1 - clamp(value, 0, 1);
  };
  const tire = (index: number) => available(f(R3E.tire_temp + 24 * index + 4));
  const localVelocity = [0, 8, 16].map(offset => finiteOrNaN(double(R3E.player_local_velocity + offset)));
  const localAcceleration = [0, 8, 16].map(offset => finiteOrNaN(double(R3E.player_local_acceleration + offset)));
  return {
    gameId: "raceroom",
    carId: String(carId), trackId: String(layoutId),
    sessionUID: JSON.stringify([epoch, int(R3E.event_index), session, int(R3E.session_iteration), carId, layoutId]),
    raceroom: readRaceRoomData(memory, sessions[session]!, length, distance),
    IsRaceOn: 1, TimestampMS: timestampMs,
    EngineMaxRpm: positive(f(R3E.max_engine_rps)) * rpmPerRadSecond,
    CurrentEngineRpm: positive(f(R3E.engine_rps)) * rpmPerRadSecond,
    Accel: input(finite(f(R3E.throttle_raw))), Brake: input(finite(f(R3E.brake_raw))),
    Clutch: input(finite(f(R3E.clutch_raw))),
    Steer: Math.round(clamp(finite(f(R3E.steer_input_raw)), -1, 1) * 127),
    Gear: gear < -1 ? Number.NaN : gear === -1 ? 0 : gear === 0 ? 11 : gear,
    Fuel: nonNegativeAvailable(f(R3E.fuel_left)), FuelCapacity: nonNegativeAvailable(f(R3E.fuel_capacity)),
    DistanceTraveled: laps * length + distance,
    LapNumber: laps + 1, RacePosition: Math.max(0, int(R3E.position)),
    BestLap: positive(f(R3E.lap_time_best_self)),
    LastLap: positive(f(R3E.lap_time_previous_self)),
    CurrentLap: Number.isFinite(currentTime) ? currentTime : -1,
    CurrentRaceTime: positive(double(R3E.player_game_simulation_time)),
    PositionX: pos[0]!, PositionY: pos[1]!, PositionZ: -pos[2]!, Speed: speed,
    Pitch: finite(f(R3E.car_orientation)), Yaw: canonicalYaw,
    Roll: finite(f(R3E.car_orientation + 8)),
    Torque: finite(double(R3E.player_engine_torque)),
    CarClass: Math.max(0, int(R3E.class_id)),
    AccelerationX: localAcceleration[0]!,
    VelocityX: localVelocity[0]!,
    AngularVelocityX: finiteOrNaN(double(R3E.player_local_angular_velocity + 0)),
    // RaceRoom local +Z is rearward; canonical forward is +Z (LMU/AMS2 negate Z only).
    // Local X and angular-velocity handedness remain native pending live RaceRoom verification.
    AccelerationY: localAcceleration[1]!,
    VelocityY: localVelocity[1]!,
    AngularVelocityY: finiteOrNaN(double(R3E.player_local_angular_velocity + 8)),
    AccelerationZ: -localAcceleration[2]!,
    VelocityZ: -localVelocity[2]!,
    AngularVelocityZ: finiteOrNaN(double(R3E.player_local_angular_velocity + 16)),
    TireTempFL: tire(0),
    TireWearFL: tireWear(f(R3E.tire_wear + 0)),
    WheelRotationSpeedFL: finite(f(R3E.tire_rps + 0)),
    SuspensionTravelMFL: finite(double(R3E.player_suspension_deflection + 0)),
    TirePressureFrontLeft: nonNegativeAvailable(f(R3E.tire_pressure + 0)) / 6.894757,
    BrakeTempFrontLeft: available(f(R3E.brake_temp + 0)),
    TireTempFR: tire(1),
    TireWearFR: tireWear(f(R3E.tire_wear + 4)),
    WheelRotationSpeedFR: finite(f(R3E.tire_rps + 4)),
    SuspensionTravelMFR: finite(double(R3E.player_suspension_deflection + 8)),
    TirePressureFrontRight: nonNegativeAvailable(f(R3E.tire_pressure + 4)) / 6.894757,
    BrakeTempFrontRight: available(f(R3E.brake_temp + 16)),
    TireTempRL: tire(2),
    TireWearRL: tireWear(f(R3E.tire_wear + 8)),
    WheelRotationSpeedRL: finite(f(R3E.tire_rps + 8)),
    SuspensionTravelMRL: finite(double(R3E.player_suspension_deflection + 16)),
    TirePressureRearLeft: nonNegativeAvailable(f(R3E.tire_pressure + 8)) / 6.894757,
    BrakeTempRearLeft: available(f(R3E.brake_temp + 32)),
    TireTempRR: tire(3),
    TireWearRR: tireWear(f(R3E.tire_wear + 12)),
    WheelRotationSpeedRR: finite(f(R3E.tire_rps + 12)),
    SuspensionTravelMRR: finite(double(R3E.player_suspension_deflection + 24)),
    TirePressureRearRight: nonNegativeAvailable(f(R3E.tire_pressure + 12)) / 6.894757,
    BrakeTempRearRight: available(f(R3E.brake_temp + 48)),
    // Required legacy packet fields. The adapter marks unsupported channels unavailable.
    EngineIdleRpm: 0,
    HandBrake: 0,
    NormDrivingLine: 0,
    NormAIBrakeDiff: 0,
    CarPerformanceIndex: 0,
    DrivetrainType: 0,
    NumCylinders: 0,
    Boost: 0,
    Power: 0,
    NormSuspensionTravelFL: 0,
    TireSlipRatioFL: 0,
    WheelOnRumbleStripFL: 0,
    WheelInPuddleDepthFL: 0,
    SurfaceRumbleFL: 0,
    TireSlipAngleFL: 0,
    TireCombinedSlipFL: 0,
    NormSuspensionTravelFR: 0,
    TireSlipRatioFR: 0,
    WheelOnRumbleStripFR: 0,
    WheelInPuddleDepthFR: 0,
    SurfaceRumbleFR: 0,
    TireSlipAngleFR: 0,
    TireCombinedSlipFR: 0,
    NormSuspensionTravelRL: 0,
    TireSlipRatioRL: 0,
    WheelOnRumbleStripRL: 0,
    WheelInPuddleDepthRL: 0,
    SurfaceRumbleRL: 0,
    TireSlipAngleRL: 0,
    TireCombinedSlipRL: 0,
    NormSuspensionTravelRR: 0,
    TireSlipRatioRR: 0,
    WheelOnRumbleStripRR: 0,
    WheelInPuddleDepthRR: 0,
    SurfaceRumbleRR: 0,
    TireSlipAngleRR: 0,
    TireCombinedSlipRR: 0,
    SurfaceRumbleFL_2: 0,
    SurfaceRumbleFR_2: 0,
    SurfaceRumbleRL_2: 0,
    SurfaceRumbleRR_2: 0,
    TireSlipCombinedFL_2: 0,
  };
}
