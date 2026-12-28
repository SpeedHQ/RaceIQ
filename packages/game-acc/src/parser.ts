/**
 * ACC parser: converts raw shared memory buffers into a TelemetryPacket.
 *
 * Offsets match ACC v1.9 shared memory structs defined in structs.ts.
 */

import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { KunosExtendedData } from "@raceiq/shared/telemetry/kunos";
import type { GameId } from "@raceiq/shared/games/ids";
import { PHYSICS, GRAPHICS, STATIC, FLAG_STATUS } from "@raceiq/capture-formats/acc/structs";
import { readWString } from "./utils";

// ACC shared-memory AC_SESSION_TYPE (distinct from AC Evo's session enum).
export const SESSION_TYPE_NAMES: Record<number, string> = {
  0: "practice",
  1: "qualifying",
  2: "race",
  3: "hotlap",
  4: "time-attack",
  5: "drift",
  6: "drag",
  7: "hot-stint",
  8: "hotlap-superpole",
};

/** Graphics.sessionTimeLeft (f32 ms). Negative or non-finite values are unavailable. */
export function accSessionTimeLeftMs(graphicsBuf: Buffer): number | null {
  const value = graphicsBuf.readFloatLE(GRAPHICS.sessionTimeLeft.offset);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

/** Graphics.numberOfLaps (i32). Non-positive values are unavailable. */
export function accTotalLaps(graphicsBuf: Buffer): number | null {
  const value = graphicsBuf.readInt32LE(GRAPHICS.numberOfLaps.offset);
  return value > 0 ? value : null;
}
// ACC_PENALTY_TYPE from PyAccSharedMemory / ACC shared-memory documentation.
// Keep raw enum separately; codes 18 and 22 intentionally have distinct labels.
const PENALTY_TYPE_NAMES: Record<number, string> = {
  0: "none",
  1: "drive-through-cutting",
  2: "stop-and-go-10-cutting",
  3: "stop-and-go-20-cutting",
  4: "stop-and-go-30-cutting",
  5: "disqualified-cutting",
  6: "remove-best-lap-time-cutting",
  7: "drive-through-pit-speeding",
  8: "stop-and-go-10-pit-speeding",
  9: "stop-and-go-20-pit-speeding",
  10: "stop-and-go-30-pit-speeding",
  11: "disqualified-pit-speeding",
  12: "remove-best-lap-time-pit-speeding",
  13: "disqualified-ignored-mandatory-pit",
  14: "post-race-time",
  15: "disqualified-trolling",
  16: "disqualified-pit-entry",
  17: "disqualified-pit-exit",
  18: "disqualified-wrong-way-old",
  19: "drive-through-ignored-driver-stint",
  20: "disqualified-ignored-driver-stint",
  21: "disqualified-exceeded-driver-stint-limit",
  22: "disqualified-wrong-way",
};

/**
 * Parse the three ACC shared memory buffers into a unified TelemetryPacket.
 * Returns null if the buffers are too small.
 */
export function parseAccBuffers(
  physicsBuf: Buffer,
  graphicsBuf: Buffer,
  staticBuf: Buffer,
  overrides?: { carId?: string; trackId?: string; gameId?: GameId; playerSlot?: number; timestampMs?: number }
): TelemetryPacket | null {
  if (
    physicsBuf.length < PHYSICS.SIZE ||
    graphicsBuf.length < GRAPHICS.MIN_SIZE ||
    staticBuf.length < STATIC.SIZE
  ) {
    return null;
  }

  // --- Physics ---
  const gas = physicsBuf.readFloatLE(PHYSICS.gas.offset);
  const brake = physicsBuf.readFloatLE(PHYSICS.brake.offset);
  const fuel = physicsBuf.readFloatLE(PHYSICS.fuel.offset);
  const accGear = physicsBuf.readInt32LE(PHYSICS.gear.offset);
  const rpms = physicsBuf.readInt32LE(PHYSICS.rpms.offset);
  const steerAngle = physicsBuf.readFloatLE(PHYSICS.steerAngle.offset);
  const speedKmh = physicsBuf.readFloatLE(PHYSICS.speedKmh.offset);

  const velX = physicsBuf.readFloatLE(PHYSICS.velocityX.offset);
  const velY = physicsBuf.readFloatLE(PHYSICS.velocityY.offset);
  const velZ = physicsBuf.readFloatLE(PHYSICS.velocityZ.offset);
  // Car-local angular velocity — yaw rate is the Y component (rad/s)
  const angVelX = physicsBuf.readFloatLE(PHYSICS.localAngularVelX.offset);
  const angVelY = physicsBuf.readFloatLE(PHYSICS.localAngularVelY.offset);
  const angVelZ = physicsBuf.readFloatLE(PHYSICS.localAngularVelZ.offset);
  const gX = physicsBuf.readFloatLE(PHYSICS.accGX.offset);
  const gY = physicsBuf.readFloatLE(PHYSICS.accGY.offset);
  const gZ = physicsBuf.readFloatLE(PHYSICS.accGZ.offset);

  const heading = physicsBuf.readFloatLE(PHYSICS.heading.offset);
  const pitch = physicsBuf.readFloatLE(PHYSICS.pitch.offset);
  const roll = physicsBuf.readFloatLE(PHYSICS.roll.offset);

  // Tire pressures (PSI)
  const pressFL = physicsBuf.readFloatLE(PHYSICS.tyrePressureFL.offset);
  const pressFR = physicsBuf.readFloatLE(PHYSICS.tyrePressureFR.offset);
  const pressRL = physicsBuf.readFloatLE(PHYSICS.tyrePressureRL.offset);
  const pressRR = physicsBuf.readFloatLE(PHYSICS.tyrePressureRR.offset);

  // Tire core temps (°C)
  const coreFL = physicsBuf.readFloatLE(PHYSICS.tyreCoreFL.offset);
  const coreFR = physicsBuf.readFloatLE(PHYSICS.tyreCoreFR.offset);
  const coreRL = physicsBuf.readFloatLE(PHYSICS.tyreCoreRL.offset);
  const coreRR = physicsBuf.readFloatLE(PHYSICS.tyreCoreRR.offset);

  // Legacy ACC tire-temperature alias (°C); ACC exposes core, not surface.
  const tempFL = physicsBuf.readFloatLE(PHYSICS.tyreTempFL.offset);
  const tempFR = physicsBuf.readFloatLE(PHYSICS.tyreTempFR.offset);
  const tempRL = physicsBuf.readFloatLE(PHYSICS.tyreTempRL.offset);
  const tempRR = physicsBuf.readFloatLE(PHYSICS.tyreTempRR.offset);

  // Reserved inner/middle/outer fields; ACC does not populate them.
  const innerFL = physicsBuf.readFloatLE(PHYSICS.tyreTempInnerFL.offset);
  const innerFR = physicsBuf.readFloatLE(PHYSICS.tyreTempInnerFR.offset);
  const innerRL = physicsBuf.readFloatLE(PHYSICS.tyreTempInnerRL.offset);
  const innerRR = physicsBuf.readFloatLE(PHYSICS.tyreTempInnerRR.offset);
  const outerFL = physicsBuf.readFloatLE(PHYSICS.tyreTempOuterFL.offset);
  const outerFR = physicsBuf.readFloatLE(PHYSICS.tyreTempOuterFR.offset);
  const outerRL = physicsBuf.readFloatLE(PHYSICS.tyreTempOuterRL.offset);
  const outerRR = physicsBuf.readFloatLE(PHYSICS.tyreTempOuterRR.offset);

  const middleFL = physicsBuf.readFloatLE(PHYSICS.tyreTempMiddleFL.offset);
  const middleFR = physicsBuf.readFloatLE(PHYSICS.tyreTempMiddleFR.offset);
  const middleRL = physicsBuf.readFloatLE(PHYSICS.tyreTempMiddleRL.offset);
  const middleRR = physicsBuf.readFloatLE(PHYSICS.tyreTempMiddleRR.offset);

  // Camber (radians, negative = top of tire leaning in)
  const camberFL = physicsBuf.readFloatLE(PHYSICS.camberFL.offset);
  const camberFR = physicsBuf.readFloatLE(PHYSICS.camberFR.offset);
  const camberRL = physicsBuf.readFloatLE(PHYSICS.camberRL.offset);
  const camberRR = physicsBuf.readFloatLE(PHYSICS.camberRR.offset);

  // Vertical wheel load per tyre (N) — offsets 72-84, previously skipped
  const loadFL = physicsBuf.readFloatLE(PHYSICS.wheelLoadFL.offset);
  const loadFR = physicsBuf.readFloatLE(PHYSICS.wheelLoadFR.offset);
  const loadRL = physicsBuf.readFloatLE(PHYSICS.wheelLoadRL.offset);
  const loadRR = physicsBuf.readFloatLE(PHYSICS.wheelLoadRR.offset);

  // Ride height (m) front/rear + CG height (m) — previously skipped
  const rideHeightF = physicsBuf.readFloatLE(PHYSICS.rideHeightF.offset);
  const rideHeightR = physicsBuf.readFloatLE(PHYSICS.rideHeightR.offset);
  const cgHeight = physicsBuf.readFloatLE(PHYSICS.cgHeight.offset);

  // Ambient air / track surface temp (°C) — base-struct fields (airTemp @288,
  // roadTemp @292) from the official SharedFileOut.h. Guard on buffer length so
  // truncated legacy bins yield null rather than reading past the end.
  const airTempC =
    physicsBuf.length >= PHYSICS.airTemp.offset + 4
      ? physicsBuf.readFloatLE(PHYSICS.airTemp.offset)
      : null;
  const roadTempC =
    physicsBuf.length >= PHYSICS.roadTemp.offset + 4
      ? physicsBuf.readFloatLE(PHYSICS.roadTemp.offset)
      : null;

  // Per-tire contact heading (unit vec, world space, forward-rolling dir)
  const chBase = PHYSICS.contactHeadingBase.offset;
  const contactHeading: [
    [number, number, number],
    [number, number, number],
    [number, number, number],
    [number, number, number],
  ] = [
    [
      physicsBuf.readFloatLE(chBase),
      physicsBuf.readFloatLE(chBase + 4),
      physicsBuf.readFloatLE(chBase + 8),
    ],
    [
      physicsBuf.readFloatLE(chBase + 12),
      physicsBuf.readFloatLE(chBase + 16),
      physicsBuf.readFloatLE(chBase + 20),
    ],
    [
      physicsBuf.readFloatLE(chBase + 24),
      physicsBuf.readFloatLE(chBase + 28),
      physicsBuf.readFloatLE(chBase + 32),
    ],
    [
      physicsBuf.readFloatLE(chBase + 36),
      physicsBuf.readFloatLE(chBase + 40),
      physicsBuf.readFloatLE(chBase + 44),
    ],
  ];


  // Brake temps (°C)
  const brTempFL = physicsBuf.readFloatLE(PHYSICS.brakeTempFL.offset);
  const brTempFR = physicsBuf.readFloatLE(PHYSICS.brakeTempFR.offset);
  const brTempRL = physicsBuf.readFloatLE(PHYSICS.brakeTempRL.offset);
  const brTempRR = physicsBuf.readFloatLE(PHYSICS.brakeTempRR.offset);

  // Brake pad & disc life (mm remaining)
  const padFL = physicsBuf.readFloatLE(PHYSICS.padLifeFL.offset);
  const padFR = physicsBuf.readFloatLE(PHYSICS.padLifeFR.offset);
  const padRL = physicsBuf.readFloatLE(PHYSICS.padLifeRL.offset);
  const padRR = physicsBuf.readFloatLE(PHYSICS.padLifeRR.offset);

  // Suspension
  const suspFL = physicsBuf.readFloatLE(PHYSICS.suspTravelFL.offset);
  const suspFR = physicsBuf.readFloatLE(PHYSICS.suspTravelFR.offset);
  const suspRL = physicsBuf.readFloatLE(PHYSICS.suspTravelRL.offset);
  const suspRR = physicsBuf.readFloatLE(PHYSICS.suspTravelRR.offset);

  // Wheel slip & rotation
  // wheelSlip[4] at 56 is ACC's combined slip magnitude; slipRatio[4] at 640
  // is longitudinal and slipAngle[4] at 656 is lateral — all three are
  // exposed separately by ACC shared memory.
  const combinedSlipFL = physicsBuf.readFloatLE(PHYSICS.wheelSlipFL.offset);
  const combinedSlipFR = physicsBuf.readFloatLE(PHYSICS.wheelSlipFR.offset);
  const combinedSlipRL = physicsBuf.readFloatLE(PHYSICS.wheelSlipRL.offset);
  const combinedSlipRR = physicsBuf.readFloatLE(PHYSICS.wheelSlipRR.offset);
  const slipRatioFL = physicsBuf.readFloatLE(PHYSICS.slipRatioFL.offset);
  const slipRatioFR = physicsBuf.readFloatLE(PHYSICS.slipRatioFR.offset);
  const slipRatioRL = physicsBuf.readFloatLE(PHYSICS.slipRatioRL.offset);
  const slipRatioRR = physicsBuf.readFloatLE(PHYSICS.slipRatioRR.offset);
  const slipAngleFL = physicsBuf.readFloatLE(PHYSICS.slipAngleFL.offset);
  const slipAngleFR = physicsBuf.readFloatLE(PHYSICS.slipAngleFR.offset);
  const slipAngleRL = physicsBuf.readFloatLE(PHYSICS.slipAngleRL.offset);
  const slipAngleRR = physicsBuf.readFloatLE(PHYSICS.slipAngleRR.offset);
  const rotFL = physicsBuf.readFloatLE(PHYSICS.wheelRotFL.offset);
  const rotFR = physicsBuf.readFloatLE(PHYSICS.wheelRotFR.offset);
  const rotRL = physicsBuf.readFloatLE(PHYSICS.wheelRotRL.offset);
  const rotRR = physicsBuf.readFloatLE(PHYSICS.wheelRotRR.offset);

  // Damage (0..1)
  const damFront = physicsBuf.readFloatLE(PHYSICS.damFront.offset);
  const damRear = physicsBuf.readFloatLE(PHYSICS.damRear.offset);
  const damLeft = physicsBuf.readFloatLE(PHYSICS.damLeft.offset);
  const damRight = physicsBuf.readFloatLE(PHYSICS.damRight.offset);
  const damCentre = physicsBuf.readFloatLE(PHYSICS.damCentre.offset);

  // Runtime intervention — reading all candidate offsets so we can see
  // which ones ACC populates on this install.
  const tcFloat = physicsBuf.readFloatLE(PHYSICS.tc.offset);
  const absFloat = physicsBuf.readFloatLE(PHYSICS.abs.offset);
  const slipVib = physicsBuf.readFloatLE(PHYSICS.slipVibrations.offset);
  const absVib = physicsBuf.readFloatLE(PHYSICS.absVibrations.offset);
  const tcActive = tcFloat > 0.01 ? 1 : 0;
  const absActive = absFloat > 0.01 ? 1 : 0;
  const brakeBias = physicsBuf.readFloatLE(PHYSICS.brakeBias.offset);
  const currentMaxRpm = physicsBuf.readInt32LE(PHYSICS.currentMaxRpm.offset);

  // --- Graphics ---
  const status = graphicsBuf.readInt32LE(GRAPHICS.status.offset);
  const completedLaps = graphicsBuf.readInt32LE(GRAPHICS.completedLaps.offset);
  const position = graphicsBuf.readInt32LE(GRAPHICS.position.offset);
  const iCurrentTime = graphicsBuf.readInt32LE(GRAPHICS.iCurrentTime.offset);
  const iLastTime = graphicsBuf.readInt32LE(GRAPHICS.iLastTime.offset);
  const iBestTime = graphicsBuf.readInt32LE(GRAPHICS.iBestTime.offset);
  const distanceTraveled = graphicsBuf.readFloatLE(GRAPHICS.distanceTraveled.offset);
  const isInPit = graphicsBuf.readInt32LE(GRAPHICS.isInPit.offset);
  const isInPitLane = graphicsBuf.readInt32LE(GRAPHICS.isInPitLane.offset);
  const currentSectorIndex = graphicsBuf.readInt32LE(GRAPHICS.currentSectorIndex.offset);
  const lastSectorTime = graphicsBuf.readInt32LE(GRAPHICS.lastSectorTime.offset);
  const flag = graphicsBuf.readInt32LE(GRAPHICS.flag.offset);

  // Car world position from graphics: find player slot via playerCarID
  // overrides.playerSlot takes precedence (used by AC Evo which calibrates slot externally)
  let playerSlot = overrides?.playerSlot ?? 0;
  if (overrides?.playerSlot === undefined) {
    const playerCarID = graphicsBuf.readInt32LE(GRAPHICS.playerCarID.offset);
    if (playerCarID > 0) {
      for (let i = 0; i < 60; i++) {
        if (graphicsBuf.readInt32LE(GRAPHICS.carIDBase.offset + i * 4) === playerCarID) {
          playerSlot = i;
          break;
        }
      }
    }
  }
  const carX = graphicsBuf.readFloatLE(GRAPHICS.carCoordinatesBase.offset + playerSlot * 12);
  const carY = graphicsBuf.readFloatLE(GRAPHICS.carCoordinatesBase.offset + playerSlot * 12 + 4);
  const carZ = graphicsBuf.readFloatLE(GRAPHICS.carCoordinatesBase.offset + playerSlot * 12 + 8);

  // Electronics from graphics (integers, the "setting level" values)
  const tc = graphicsBuf.readInt32LE(GRAPHICS.tcGraphics.offset);
  const tcCut = graphicsBuf.readInt32LE(GRAPHICS.tcCut.offset);
  const engineMap = graphicsBuf.readInt32LE(GRAPHICS.engineMap.offset);
  const absLevel = graphicsBuf.readInt32LE(GRAPHICS.absGraphics.offset);
  const fuelPerLap = graphicsBuf.readFloatLE(GRAPHICS.fuelXLap.offset); // litres

  const windSpeed = graphicsBuf.readFloatLE(GRAPHICS.windSpeed.offset);
  const windDirection = graphicsBuf.readFloatLE(GRAPHICS.windDirection.offset);
  const rainTyres = graphicsBuf.readInt32LE(GRAPHICS.rainTyres.offset);
  const penalty = graphicsBuf.readInt32LE(GRAPHICS.penalty.offset);
  const penaltyTime = graphicsBuf.readFloatLE(GRAPHICS.penaltyTime.offset);


  // V3-only tail fields (absent in legacy 1320-byte recordings). Null on V2.
  const isValidLapValue = graphicsBuf.length >= GRAPHICS.isValidLap.offset + 4
    ? graphicsBuf.readInt32LE(GRAPHICS.isValidLap.offset)
    : null;
  const isValidLap = isValidLapValue === 1 ? true : isValidLapValue === 0 ? false : null;

  const tireCompound = readWString(graphicsBuf, GRAPHICS.currentTyreCompound.offset, GRAPHICS.currentTyreCompound.size);

  // --- Static ---
  const maxRpm = staticBuf.readInt32LE(STATIC.maxRpm.offset);
  const maxFuel = staticBuf.readFloatLE(STATIC.maxFuel.offset);
  const suspMaxFL = staticBuf.readFloatLE(STATIC.suspMaxFL.offset);
  const suspMaxFR = staticBuf.readFloatLE(STATIC.suspMaxFR.offset);
  const suspMaxRL = staticBuf.readFloatLE(STATIC.suspMaxRL.offset);
  const suspMaxRR = staticBuf.readFloatLE(STATIC.suspMaxRR.offset);
  const tyreRadFL = staticBuf.readFloatLE(STATIC.tyreRadiusFL.offset);
  const tyreRadFR = staticBuf.readFloatLE(STATIC.tyreRadiusFR.offset);
  const tyreRadRL = staticBuf.readFloatLE(STATIC.tyreRadiusRL.offset);
  const tyreRadRR = staticBuf.readFloatLE(STATIC.tyreRadiusRR.offset);

  // --- Derived values ---
  const gear = accGear <= 0 ? 0 : accGear === 1 ? 11 : accGear - 1;
  const accel = Math.round(gas * 255);
  const brakeVal = Math.round(brake * 255);
  const steer = Math.round(steerAngle * 127);
  const speed = speedKmh / 3.6;

  const INV = 0x7fffffff;
  const currentLap = iCurrentTime > 0 && iCurrentTime !== INV ? iCurrentTime / 1000 : 0;
  const lastLap = iLastTime > 0 && iLastTime !== INV ? iLastTime / 1000 : 0;
  const bestLap = iBestTime > 0 && iBestTime !== INV ? iBestTime / 1000 : 0;

  const trackGripStatus = "unknown"; // extended field, not in base .h
  const flagStatus = FLAG_STATUS[flag] ?? "none";

  let pitStatus = "out";
  if (isInPit) pitStatus = "in_pit";
  else if (isInPitLane) pitStatus = "pit_lane";

  const isRaceOn = status === 2 ? 1 : 0;

  const acc: KunosExtendedData = {
    sessionType: SESSION_TYPE_NAMES[graphicsBuf.readInt32LE(GRAPHICS.session.offset)] ?? "unknown",
    sessionTimeLeftMs: accSessionTimeLeftMs(graphicsBuf),
    totalLaps: accTotalLaps(graphicsBuf),
    penalty,
    penaltyType: PENALTY_TYPE_NAMES[penalty] ?? "unknown",
    penaltyTime,
    tireCompound: tireCompound || (rainTyres ? "wet_compound" : "dry_compound"),
    tireCoreTemp: [coreFL, coreFR, coreRL, coreRR],
    tireInnerTemp: [innerFL, innerFR, innerRL, innerRR],
    tireMiddleTemp: [middleFL, middleFR, middleRL, middleRR],
    tireOuterTemp: [outerFL, outerFR, outerRL, outerRR],
    tireCamber: [camberFL, camberFR, camberRL, camberRR],
    wheelLoad: [loadFL, loadFR, loadRL, loadRR],
    rideHeight: [rideHeightF, rideHeightR],
    cgHeight,
    tireRadius: [tyreRadFL, tyreRadFR, tyreRadRL, tyreRadRR],
    tireContactHeading: contactHeading,
    brakePadCompound: 0,
    brakePadWear: [padFL, padFR, padRL, padRR],
    tc,
    tcCut,
    abs: absLevel,
    engineMap,
    brakeBias,
    tcIntervention: tcActive,
    absIntervention: absActive,
    tcRaw: tcFloat,
    absRaw: absFloat,
    slipVibrations: slipVib,
    absVibrations: absVib,
    rainIntensity: 0,
    trackGripStatus,
    windSpeed,
    windDirection,
    airTempC,
    roadTempC,
    flagStatus,
    drsAvailable: false,
    drsEnabled: false,
    pitStatus,
    isValidLap,
    sessionTimeRemainingSeconds: graphicsBuf.readFloatLE(GRAPHICS.sessionTimeLeft.offset) / 1000,
    penaltyCode: graphicsBuf.readInt32LE(GRAPHICS.penalty.offset),
    waterTempC: physicsBuf.readFloatLE(PHYSICS.waterTemp.offset),
    ...(graphicsBuf.length >= GRAPHICS.rainIntensity.offset + 4
      ? { rainIntensityCode: graphicsBuf.readInt32LE(GRAPHICS.rainIntensity.offset) } : {}),
    ...(graphicsBuf.length >= GRAPHICS.rainIntensityIn10min.offset + 4
      ? { rainIntensityIn10min: graphicsBuf.readInt32LE(GRAPHICS.rainIntensityIn10min.offset) } : {}),
    ...(graphicsBuf.length >= GRAPHICS.rainIntensityIn30min.offset + 4
      ? { rainIntensityIn30min: graphicsBuf.readInt32LE(GRAPHICS.rainIntensityIn30min.offset) } : {}),
    ...(graphicsBuf.length >= GRAPHICS.gapBehind.offset + 4
      ? {
          gapAheadMs: graphicsBuf.readInt32LE(GRAPHICS.gapAhead.offset),
          gapBehindMs: graphicsBuf.readInt32LE(GRAPHICS.gapBehind.offset),
        } : {}),
    fuelPerLap,
    currentSectorIndex,
    lastSectorTime,
    carDamage: {
      front: damFront,
      rear: damRear,
      left: damLeft,
      right: damRight,
      centre: damCentre,
    },
  };

  const packet: TelemetryPacket = {
    gameId: overrides?.gameId ?? "acc",
    acc,
    IsRaceOn: isRaceOn,
    TimestampMS: overrides?.timestampMs ?? 0,

    EngineMaxRpm: currentMaxRpm || maxRpm,
    EngineIdleRpm: 0,
    CurrentEngineRpm: rpms,

    AccelerationX: gX * 9.81,
    AccelerationY: gY * 9.81,
    AccelerationZ: gZ * 9.81,
    VelocityX: velX,
    VelocityY: velY,
    VelocityZ: velZ,
    AngularVelocityX: angVelX,
    AngularVelocityY: angVelY,
    AngularVelocityZ: angVelZ,

    Yaw: heading,
    Pitch: pitch,
    Roll: roll,

    // Normalized 0..1 from travel / suspensionMaxTravel (from STATIC)
    NormSuspensionTravelFL: suspMaxFL > 0 ? suspFL / suspMaxFL : 0,
    NormSuspensionTravelFR: suspMaxFR > 0 ? suspFR / suspMaxFR : 0,
    NormSuspensionTravelRL: suspMaxRL > 0 ? suspRL / suspMaxRL : 0,
    NormSuspensionTravelRR: suspMaxRR > 0 ? suspRR / suspMaxRR : 0,

    TireSlipRatioFL: slipRatioFL,
    TireSlipRatioFR: slipRatioFR,
    TireSlipRatioRL: slipRatioRL,
    TireSlipRatioRR: slipRatioRR,

    WheelRotationSpeedFL: rotFL,
    WheelRotationSpeedFR: rotFR,
    WheelRotationSpeedRL: rotRL,
    WheelRotationSpeedRR: rotRR,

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

    // Legacy primary remains populated for packet compatibility. Semantic
    // consumers use TireCarcassTemp as ACC's sole valid temperature layer.
    TireTempFL: tempFL,
    TireTempFR: tempFR,
    TireTempRL: tempRL,
    TireTempRR: tempRR,
    TireCarcassTempFL: coreFL,
    TireCarcassTempFR: coreFR,
    TireCarcassTempRL: coreRL,
    TireCarcassTempRR: coreRR,
    TireSurfaceTempInnerFL: innerFL,
    TireSurfaceTempInnerFR: innerFR,
    TireSurfaceTempInnerRL: innerRL,
    TireSurfaceTempInnerRR: innerRR,
    TireSurfaceTempMiddleFL: middleFL,
    TireSurfaceTempMiddleFR: middleFR,
    TireSurfaceTempMiddleRL: middleRL,
    TireSurfaceTempMiddleRR: middleRR,
    TireSurfaceTempOuterFL: outerFL,
    TireSurfaceTempOuterFR: outerFR,
    TireSurfaceTempOuterRL: outerRL,
    TireSurfaceTempOuterRR: outerRR,

    Boost: 0,
    Fuel: fuel,
    FuelCapacity:
      Number.isFinite(maxFuel) && maxFuel > 0 ? maxFuel : undefined,
    DistanceTraveled: distanceTraveled,
    BestLap: bestLap,
    LastLap: lastLap,
    CurrentLap: currentLap,
    CurrentRaceTime: currentLap,

    LapNumber: completedLaps + 1,
    RacePosition: position,

    Accel: accel,
    Brake: brakeVal,
    Clutch: 0,
    HandBrake: 0,
    Gear: gear,
    nativeInputs: { steering: steerAngle, steeringUnit: "ratio", steeringPositive: "right", throttle: gas, throttleUnit: "fraction", brake, brakeUnit: "fraction" },
    Steer: steer,
    NormDrivingLine: 0,
    NormAIBrakeDiff: 0,

    // ACC Shared Memory reserves tyreWear[4] but marks it unused.
    // -1 is the canonical unavailable sentinel; never present source zeros as fresh tires.
    TireWearFL: -1,
    TireWearFR: -1,
    TireWearRL: -1,
    TireWearRR: -1,

    SurfaceRumbleFL: 0,
    SurfaceRumbleFR: 0,
    SurfaceRumbleRL: 0,
    SurfaceRumbleRR: 0,
    TireSlipAngleFL: slipAngleFL,
    TireSlipAngleFR: slipAngleFR,
    TireSlipAngleRL: slipAngleRL,
    TireSlipAngleRR: slipAngleRR,
    TireCombinedSlipFL: combinedSlipFL,
    TireCombinedSlipFR: combinedSlipFR,
    TireCombinedSlipRL: combinedSlipRL,
    TireCombinedSlipRR: combinedSlipRR,

    // Suspension travel (meters)
    SuspensionTravelMFL: suspFL,
    SuspensionTravelMFR: suspFR,
    SuspensionTravelMRL: suspRL,
    SuspensionTravelMRR: suspRR,

    TirePressureFrontLeft: pressFL,
    TirePressureFrontRight: pressFR,
    TirePressureRearLeft: pressRL,
    TirePressureRearRight: pressRR,

    BrakeTempFrontLeft: brTempFL,
    BrakeTempFrontRight: brTempFR,
    BrakeTempRearLeft: brTempRL,
    BrakeTempRearRight: brTempRR,

    carId: overrides?.carId ?? "",
    CarClass: 0,
    CarPerformanceIndex: 0,
    DrivetrainType: 1,  // most GT3 are RWD
    NumCylinders: 0,

    PositionX: carX,
    PositionY: carY,
    PositionZ: carZ,
    Speed: speed,
    Power: 0,
    Torque: 0,
    trackId: overrides?.trackId ?? "",

    // Weather/track conditions
    WeatherType: rainTyres ? 3 : 0, // rough: wet tyres = rain
    TrackTemp: 0, // ACC doesn't expose track temp in base shared memory
    AirTemp: 0,
    RainPercent: 0,
  };

  return packet;
}
