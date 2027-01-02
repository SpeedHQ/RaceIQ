import type { NativeDriverActor } from "../driver-attribution";
import type { GameId } from "../games/ids";
import type { F1ExtendedData } from "./f1-2025";
import type { KunosExtendedData } from "./kunos";
import type { IRacingExtendedData } from "./iracing";
import type { LMUExtendedData, LmuLiveContext } from "./lmu";
import type { ScreenPenalty } from "./live/screen-standings";
// fallow-ignore-next-line unused-type -- declaration emit names this type in the inferred type of lmuLapPacket in the backend
export interface GT7ExtendedData {
  /** Packet-derived coarse session type. GT7 does not expose event identity. */
  sessionType: "race" | "time-trial";
  /** GT7 suggested gear; undefined when the packet has no suggestion. */
  suggestedGear?: number;
  /** GT7 car category, available in packet format C. */
  carCategory?: string;
  /** Stable remapped aids: TCS=1, ASM=2, handbrake=4, rev limiter=8. */
  driverAids: number;
}
// fallow-ignore-next-line unused-type -- declaration emit names this type in the inferred type of lmuLapPacket in the backend
export interface RaceIQExtendedData {
  /** UTC epoch milliseconds when source frame was acquired; absent in historical captures. */
  frameTimeMs?: number;
}

/** Native pedal scale: `fraction` is 0..1, `percent` is 0..100. */
export type PedalUnit = "fraction" | "percent";

export interface TelemetryPacket {
  nativeInputs?: { steering: number; steeringUnit: "ratio" | "rad" | "deg"; steeringPositive: "left" | "right"; throttle: number; throttleUnit: PedalUnit; brake: number; brakeUnit: PedalUnit };
  gameId: GameId;
  carId: string;
  trackId: string;
  acEvoIdentity?: {
    carName: string;
    trackName: string;
    trackConfiguration: string;
  };
  f1?: F1ExtendedData;
  acc?: KunosExtendedData;
  iracing?: IRacingExtendedData;
  lmu?: LMUExtendedData;
  /** Source-native actor token; absent when source cannot establish one. */
  driverActor?: NativeDriverActor | null;
  raceroom?: {
    /** Parser-local continuity generation, rebuilt from native lifecycle frames. */
    timingContinuity?: number;
    trackName: string;
    sessionType: string;
    trackLengthM: number;
    lapFraction: number;
    sectorStarts: number[];
    sector: number;
    previousSectorTimes: number[];
    lapInvalidated: boolean;
    previousLapValid?: boolean;
    deltaToBestSeconds?: number;
    inPits: boolean;
  };
  ams2?: { carName: string; carClassName?: string; trackName: string; trackLengthM: number; lapDistanceM: number; sessionType: string; lapInvalidated: boolean; inPits: boolean; finished?: boolean; finishStatus?: number; currentSectorTimes?: [number, number, number]; aeroDamage?: number; engineDamage?: number; suspensionDamage?: [number, number, number, number]; brakeDamage?: [number, number, number, number] };
  gt7?: GT7ExtendedData;
  lmuContext?: LmuLiveContext;
  extendedRaceIQ?: RaceIQExtendedData;

  // Game session UID (used for reliable session boundary detection)
  sessionUID?: string;

  // Race status
  IsRaceOn: number; // s32

  // Timing
  TimestampMS: number; // u32

  // Engine
  EngineMaxRpm: number;
  EngineIdleRpm: number;
  CurrentEngineRpm: number;

  // Acceleration (m/s²)
  AccelerationX: number;
  AccelerationY: number;
  AccelerationZ: number;

  // Velocity (m/s)
  VelocityX: number;
  VelocityY: number;
  VelocityZ: number;

  // Angular velocity (rad/s)
  AngularVelocityX: number;
  AngularVelocityY: number;
  AngularVelocityZ: number;

  // Orientation (radians)
  Yaw: number;
  Pitch: number;
  Roll: number;

  // Normalized suspension travel (0.0 = full extension, 1.0 = full compression)
  NormSuspensionTravelFL: number;
  NormSuspensionTravelFR: number;
  NormSuspensionTravelRL: number;
  NormSuspensionTravelRR: number;

  // Tire slip ratio
  TireSlipRatioFL: number;
  TireSlipRatioFR: number;
  TireSlipRatioRL: number;
  TireSlipRatioRR: number;

  // Wheel rotation speed (rad/s)
  WheelRotationSpeedFL: number;
  WheelRotationSpeedFR: number;
  WheelRotationSpeedRL: number;
  WheelRotationSpeedRR: number;

  // Wheel on rumble strip
  WheelOnRumbleStripFL: number;
  WheelOnRumbleStripFR: number;
  WheelOnRumbleStripRL: number;
  WheelOnRumbleStripRR: number;

  // Wheel in puddle depth
  WheelInPuddleDepthFL: number;
  WheelInPuddleDepthFR: number;
  WheelInPuddleDepthRL: number;
  WheelInPuddleDepthRR: number;

  // Surface rumble (set 2)
  SurfaceRumbleFL_2: number;
  SurfaceRumbleFR_2: number;
  SurfaceRumbleRL_2: number;
  SurfaceRumbleRR_2: number;

  // Tire slip combined (set 2)
  TireSlipCombinedFL_2: number;

  // Primary per-wheel temperature selected by game adapter. Unit is game-native.
  TireTempFL: number;
  TireTempFR: number;
  TireTempRL: number;
  TireTempRR: number;

  // One core value per tire when provided directly by game.
  TireCarcassTempFL?: number;
  TireCarcassTempFR?: number;
  TireCarcassTempRL?: number;
  TireCarcassTempRR?: number;
  // Source-native mean carcass temperature; separate from core temperature.
  TireCarcassAverageTempFL?: number;
  TireCarcassAverageTempFR?: number;
  TireCarcassAverageTempRL?: number;
  TireCarcassAverageTempRR?: number;
  // Source-native lateral carcass bands; no averaging or relabeling.
  TireCarcassTempLeftFL?: number;
  TireCarcassTempLeftFR?: number;
  TireCarcassTempLeftRL?: number;
  TireCarcassTempLeftRR?: number;
  TireCarcassTempMiddleFL?: number;
  TireCarcassTempMiddleFR?: number;
  TireCarcassTempMiddleRL?: number;
  TireCarcassTempMiddleRR?: number;
  TireCarcassTempRightFL?: number;
  TireCarcassTempRightFR?: number;
  TireCarcassTempRightRL?: number;
  TireCarcassTempRightRR?: number;
  TireSurfaceTempInnerFL?: number;
  TireSurfaceTempInnerFR?: number;
  TireSurfaceTempInnerRL?: number;
  TireSurfaceTempInnerRR?: number;
  TireSurfaceTempMiddleFL?: number;
  TireSurfaceTempMiddleFR?: number;
  TireSurfaceTempMiddleRL?: number;
  TireSurfaceTempMiddleRR?: number;
  TireSurfaceTempOuterFL?: number;
  TireSurfaceTempOuterFR?: number;
  TireSurfaceTempOuterRL?: number;
  TireSurfaceTempOuterRR?: number;

  // Engine/fuel
  Boost: number;
  Fuel: number;
  /** Source-provided tank capacity in litres, when available. */
  FuelCapacity?: number;

  // Distance & lap times
  DistanceTraveled: number;
  BestLap: number;
  LastLap: number;
  CurrentLap: number;
  CurrentRaceTime: number;

  // Lap/position
  /** Race length that RaceIQ read from the game screen; the game does not send it. */
  screenTotalLaps?: number;
  /** Time left of a practice session that RaceIQ read from the game screen; the game does not send it. */
  screenPracticeTimeLeftS?: number;
  /** Fitted tires that RaceIQ read from the game screen; the game does not send them. */
  screenTireCompound?: "soft" | "medium" | "hard" | "wet";
  /** The driver's own penalty on the game screen; null when the screen shows none. */
  screenPenalty?: ScreenPenalty | null;
  LapNumber: number; // u16
  RacePosition: number; // u8

  // Inputs (0-255)
  Accel: number;
  Brake: number;
  Clutch: number;
  HandBrake: number;
  Gear: number;
  Steer: number; // signed int8: 0 = center, -128 = full left, 127 = full right

  // Normalized driving line / AI
  NormDrivingLine: number; // s8
  NormAIBrakeDiff: number; // s8

  // Tire wear
  TireWearFL: number;
  TireWearFR: number;
  TireWearRL: number;
  TireWearRR: number;

  // Surface rumble (s32)
  SurfaceRumbleFL: number;
  SurfaceRumbleFR: number;
  SurfaceRumbleRL: number;
  SurfaceRumbleRR: number;

  // Tire slip angle
  TireSlipAngleFL: number;
  TireSlipAngleFR: number;
  TireSlipAngleRL: number;
  TireSlipAngleRR: number;

  // Tire combined slip
  TireCombinedSlipFL: number;
  TireCombinedSlipFR: number;
  TireCombinedSlipRL: number;
  TireCombinedSlipRR: number;

  // Suspension travel (meters)
  SuspensionTravelMFL: number;
  SuspensionTravelMFR: number;
  SuspensionTravelMRL: number;
  SuspensionTravelMRR: number;

  // Car info
  carModelName?: string;
  CarClass: number; // s32 (0-7)
  CarPerformanceIndex: number; // s32
  DrivetrainType: number; // s32 (0=FWD, 1=RWD, 2=AWD)
  NumCylinders: number; // s32

  // Dash extension — position, speed, power
  PositionX: number; // f32 world space
  PositionY: number; // f32
  PositionZ: number; // f32
  Speed: number; // f32 meters/sec
  Power: number; // f32 watts
  Torque: number; // f32 newton meters

  // Brake temps (ACC only)
  BrakeTempFrontLeft?: number;
  BrakeTempFrontRight?: number;
  BrakeTempRearLeft?: number;
  BrakeTempRearRight?: number;

  // Tire pressures (ACC only)
  TirePressureFrontLeft?: number;
  TirePressureFrontRight?: number;
  TirePressureRearLeft?: number;
  TirePressureRearRight?: number;

  // DRS/ERS (F1 only)
  DrsActive?: number; // 1 = open, 0 = closed
  ErsStoreEnergy?: number; // joules
  ErsDeployMode?: number; // F1: 0=none, 1=medium, 2=hotlap; 3=overtake (2025 UDP), boost (2026 UDP)
  ErsDeployed?: number; // joules deployed this lap
  ErsHarvested?: number; // joules harvested this lap

  // Weather/track conditions (F1/ACC)
  WeatherType?: number; // 0=clear, 1=light cloud, 2=overcast, 3=light rain, 4=heavy rain, 5=storm
  TrackTemp?: number; // °C
  AirTemp?: number; // °C
  RainPercent?: number; // 0-100

  // Tyre compound (F1: visual compound number, ACC: string via acc.tireCompound)
  TyreCompound?: number; // F1 visual: 16=soft, 17=medium, 18=hard, 7=inter, 8=wet
}
