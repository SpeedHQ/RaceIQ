/**
 * AC Evo v0.6 parser: reads from SPageFilePhysics, SPageFileGraphicEvo, and
 * SPageFileStaticEvo directly (no longer routed through the ACC parser).
 *
 * Diverges from ACC: graphics layout is completely different, and identifiers
 * live in different pages:
 *   - car model: GRAPHICS_EVO.car_model (char[33])
 *   - track:     STATIC_EVO.track (char[33])
 *   - driver:    GRAPHICS_EVO.driver_name / driver_surname
 */

import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { AcEvoExtendedData, KunosExtendedData } from "@raceiq/shared/telemetry/kunos";
import type { NativeDriverActor } from "@raceiq/shared/driver-attribution";
import { createAcEvoDistanceState, integrateDistance, type AcEvoDistanceState } from "./distance";
import { calibratePlayerSlot, createPlayerSlotState, type PlayerSlotState } from "./player-slot";
import {
  PHYSICS,
  GRAPHICS_EVO,
  TYRE_STATE,
  STATIC_EVO,
  SESSION_STATE,
  TIMING_STATE,
  ELECTRONICS,
  ACEVO_STATUS,
  ACEVO_FLAG_NAMES,
  ACEVO_CAR_LOCATION,
  ACEVO_STARTING_GRIP_NAMES,
} from "@raceiq/capture-formats/ac-evo/structs";
import { readCString, resolveAcEvoSessionType } from "./utils";
import { acEvoCarId, acEvoTrackId } from "@raceiq/game-ac-evo-metadata/identity";


export interface AcEvoParserCache {
  carId: string;
  trackId: string;
  lastCarModel: string;
  lastTrack: string;
  lastTrackConfiguration: string;
  playerSlotState: PlayerSlotState;
  distanceState: AcEvoDistanceState;
  driverEvidence: AcEvoDriverEvidenceState;
}

export function createAcEvoParserCache(): AcEvoParserCache {
  return {
    carId: "",
    trackId: "",
    lastCarModel: "",
    lastTrack: "",
    lastTrackConfiguration: "",
    playerSlotState: createPlayerSlotState(),
    distanceState: createAcEvoDistanceState(),
    driverEvidence: createDriverEvidenceState(),
  };
}
export type AcEvoParserCheckpointBytes = Uint8Array;

interface AcEvoParserCheckpointV1 {
  format: "raceiq:ac-evo-parser";
  version: 1;
  cache: {
    carId: string;
    trackId: string;
    lastCarModel: string;
    lastTrack: string;
    lastTrackConfiguration: string;
    playerSlotState: { slot: number; scores: number[]; scoredFrames: number; previousCoordinates: number[] };
    distanceState: AcEvoDistanceState;
  };
}

export function captureAcEvoParserCheckpoint(cache: AcEvoParserCache): Uint8Array {
  const checkpoint: AcEvoParserCheckpointV1 = {
    format: "raceiq:ac-evo-parser",
    version: 1,
    cache: {
      carId: cache.carId,
      trackId: cache.trackId,
      lastCarModel: cache.lastCarModel,
      lastTrack: cache.lastTrack,
      lastTrackConfiguration: cache.lastTrackConfiguration,
      playerSlotState: {
        slot: cache.playerSlotState.slot,
        scores: Array.from(cache.playerSlotState.scores),
        scoredFrames: cache.playerSlotState.scoredFrames,
        previousCoordinates: Array.from(cache.playerSlotState.previousCoordinates),
      },
      distanceState: { ...cache.distanceState },
    },
  };
  return Buffer.from(JSON.stringify(checkpoint), "utf8");
}

export function restoreAcEvoParserCheckpoint(bytes: Uint8Array): AcEvoParserCache {
  let checkpoint: AcEvoParserCheckpointV1;
  try {
    checkpoint = JSON.parse(new TextDecoder().decode(bytes)) as AcEvoParserCheckpointV1;
  } catch {
    throw new Error("Invalid or unsupported AC Evo parser checkpoint");
  }
  const cache = checkpoint?.cache;
  const player = cache?.playerSlotState;
  const distance = cache?.distanceState;
  const distanceFields: (keyof AcEvoDistanceState)[] = [
    "previousPacketId", "previousSpeedMps", "previousCurrentKm", "anchorM", "integralUnit",
    "calibrationIntegralUnit", "calibrationTrueM", "secondsPerPhysicsStep", "outputM",
  ];
  if (checkpoint?.format !== "raceiq:ac-evo-parser" || checkpoint.version !== 1 ||
      !cache || !["carId", "trackId", "lastCarModel", "lastTrack", "lastTrackConfiguration"].every(
        (key) => typeof cache[key as keyof typeof cache] === "string") ||
      !player || !Number.isInteger(player.slot) || player.slot < -1 || player.slot >= 60 ||
      !Number.isInteger(player.scoredFrames) || player.scoredFrames < 0 ||
      !Array.isArray(player.scores) || player.scores.length !== 60 ||
      !Array.isArray(player.previousCoordinates) || player.previousCoordinates.length !== 180 ||
      !player.scores.every((value) => Number.isFinite(value) && Math.abs(value) <= 3.402823466e38) ||
      !player.previousCoordinates.every((value) => Number.isFinite(value) && Math.abs(value) <= 3.402823466e38) ||
      !distance || typeof distance !== "object" || Array.isArray(distance) ||
      !distanceFields.every((key) => Number.isFinite(distance[key]))) {
    throw new Error("Invalid or unsupported AC Evo parser checkpoint");
  }
  return {
    ...cache,
    playerSlotState: {
      slot: player.slot,
      scores: Float32Array.from(player.scores),
      scoredFrames: player.scoredFrames,
      previousCoordinates: Float32Array.from(player.previousCoordinates),
    },
    distanceState: { ...distance },
    driverEvidence: createDriverEvidenceState(),
  };
}
type AcEvoGuidWords = [number, number, number, number];

// Both native pages normally update many times within this interval. A stalled
// page cannot borrow freshness from the other page or from wrapper timestamps.
const DRIVER_EVIDENCE_MAX_AGE_MS = 500;

interface AcEvoDriverEvidenceState {
  physicsPacketId: number | null;
  graphicsPacketId: number | null;
  captureAtMs: number | null;
  physicsObservedAtMs: number | null;
  graphicsObservedAtMs: number | null;
  isAIControlled: number | null;
  playerCarIdWords: AcEvoGuidWords | null;
  focusedCarIdWords: AcEvoGuidWords | null;
  sessionId: string;
  actor: NativeDriverActor | null;
}

function createDriverEvidenceState(): AcEvoDriverEvidenceState {
  return {
    physicsPacketId: null,
    graphicsPacketId: null,
    captureAtMs: null,
    physicsObservedAtMs: null,
    graphicsObservedAtMs: null,
    isAIControlled: null,
    playerCarIdWords: null,
    focusedCarIdWords: null,
    sessionId: "",
    actor: null,
  };
}

function invalidateDriverEvidence(state: AcEvoDriverEvidenceState): void {
  state.physicsObservedAtMs = null;
  state.graphicsObservedAtMs = null;
  state.actor = null;
}

function readGuidWords(buffer: Buffer, offset: number, previous: AcEvoGuidWords | null): AcEvoGuidWords {
  const a = buffer.readUInt32LE(offset);
  const b = buffer.readUInt32LE(offset + 4);
  const c = buffer.readUInt32LE(offset + 8);
  const d = buffer.readUInt32LE(offset + 12);
  return previous && previous[0] === a && previous[1] === b && previous[2] === c && previous[3] === d
    ? previous
    : [a, b, c, d];
}

function guidFromWords(words: AcEvoGuidWords): string {
  return words[0].toString(16).padStart(8, "0") +
    words[1].toString(16).padStart(8, "0") +
    words[2].toString(16).padStart(8, "0") +
    words[3].toString(16).padStart(8, "0");
}

function hasGuid(words: AcEvoGuidWords): boolean {
  return (words[0] | words[1] | words[2] | words[3]) !== 0;
}

function observeDriverEvidence(
  state: AcEvoDriverEvidenceState,
  physicsPacketId: number,
  graphicsPacketId: number,
  isAIControlled: number,
  playerCarIdWords: AcEvoGuidWords,
  focusedCarIdWords: AcEvoGuidWords,
  timestampMs: number,
  liveSupportedLayout: boolean,
): NativeDriverActor | null {
  // Unsigned deltas handle signed int32 rollover, not backwards/reset counters.
  const physicsDelta = state.physicsPacketId === null ? 0 : (physicsPacketId - state.physicsPacketId) >>> 0;
  const graphicsDelta = state.graphicsPacketId === null ? 0 : (graphicsPacketId - state.graphicsPacketId) >>> 0;
  const physicsAdvanced = physicsDelta > 0 && physicsDelta < 0x80000000;
  const graphicsAdvanced = graphicsDelta > 0 && graphicsDelta < 0x80000000;
  const countersReset = physicsDelta >= 0x80000000 || graphicsDelta >= 0x80000000;
  const hasClock = Number.isFinite(timestampMs) && timestampMs > 0;
  const continuousCapture = hasClock && state.captureAtMs !== null &&
    timestampMs >= state.captureAtMs && timestampMs - state.captureAtMs <= DRIVER_EVIDENCE_MAX_AGE_MS &&
    (timestampMs > state.captureAtMs || (!physicsAdvanced && !graphicsAdvanced));
  const playerChanged = state.playerCarIdWords !== playerCarIdWords;
  const focusedChanged = state.focusedCarIdWords !== focusedCarIdWords;
  const controlChanged = state.isAIControlled !== isAIControlled;
  const conflictingPages = (!physicsAdvanced && controlChanged) ||
    (!graphicsAdvanced && (playerChanged || focusedChanged));
  const hasBaseline = state.physicsPacketId !== null && state.graphicsPacketId !== null;
  state.physicsPacketId = physicsPacketId;
  state.graphicsPacketId = graphicsPacketId;
  state.captureAtMs = hasClock ? timestampMs : null;
  state.isAIControlled = isAIControlled;
  state.playerCarIdWords = playerCarIdWords;
  state.focusedCarIdWords = focusedCarIdWords;
  if (playerChanged) state.sessionId = `ac-evo-player-car:${guidFromWords(playerCarIdWords)}`;
  if (!liveSupportedLayout || !hasBaseline || !continuousCapture || countersReset ||
      conflictingPages || playerChanged || !hasGuid(playerCarIdWords) || !hasGuid(focusedCarIdWords) ||
      (isAIControlled !== 0 && isAIControlled !== 1)) {
    invalidateDriverEvidence(state);
    return null;
  }
  if (physicsAdvanced) state.physicsObservedAtMs = timestampMs;
  if (graphicsAdvanced) state.graphicsObservedAtMs = timestampMs;
  if (state.physicsObservedAtMs === null || state.graphicsObservedAtMs === null ||
      timestampMs - state.physicsObservedAtMs > DRIVER_EVIDENCE_MAX_AGE_MS ||
      timestampMs - state.graphicsObservedAtMs > DRIVER_EVIDENCE_MAX_AGE_MS) {
    state.actor = null;
    return null;
  }
  const sameCar = playerCarIdWords[0] === focusedCarIdWords[0] &&
    playerCarIdWords[1] === focusedCarIdWords[1] && playerCarIdWords[2] === focusedCarIdWords[2] &&
    playerCarIdWords[3] === focusedCarIdWords[3];
  const actorId = isAIControlled === 1 || !sameCar ? "ac-evo-control:other" : "ac-evo-control:local-player";
  const observedAtMs = Math.min(state.physicsObservedAtMs, state.graphicsObservedAtMs);
  if (!state.actor || state.actor.actorId !== actorId || state.actor.observedAtMs !== observedAtMs) {
    state.actor = {
      gameId: "ac-evo",
      source: "ac-evo-shared-memory",
      actorId,
      bindingScope: "installation",
      sessionId: state.sessionId,
      clockDomain: "ac-evo-capture-utc-ms",
      observedAtMs,
    };
  }
  return state.actor;
}

export function parseAcEvoBuffers(
  physicsBuf: Buffer,
  graphicsBuf: Buffer,
  staticBuf: Buffer,
  cache: AcEvoParserCache,
  timestampMs = 0,
): TelemetryPacket | null {
  if (
    physicsBuf.length < PHYSICS.SIZE ||
    graphicsBuf.length < GRAPHICS_EVO.SIZE ||
    staticBuf.length < STATIC_EVO.SIZE
  ) {
    cache.driverEvidence = createDriverEvidenceState();
    return null;
  }

  // --- Identify car/track ---
  // v0.6 puts car_model inside GRAPHICS_EVO, track inside STATIC_EVO
  const carModelStr = readCString(graphicsBuf, GRAPHICS_EVO.car_model.offset, GRAPHICS_EVO.car_model.size);
  const trackStr = readCString(staticBuf, STATIC_EVO.track.offset, STATIC_EVO.track.size);
  const trackCfgStr = readCString(staticBuf, STATIC_EVO.track_configuration.offset, STATIC_EVO.track_configuration.size);

  if (carModelStr !== cache.lastCarModel || trackStr !== cache.lastTrack || trackCfgStr !== cache.lastTrackConfiguration) {
    cache.driverEvidence = createDriverEvidenceState();
  }
  if (carModelStr !== cache.lastCarModel) {
    cache.lastCarModel = carModelStr;
    cache.carId = acEvoCarId(carModelStr);
  }
  if (trackStr !== cache.lastTrack || trackCfgStr !== cache.lastTrackConfiguration) {
    cache.lastTrack = trackStr;
    cache.lastTrackConfiguration = trackCfgStr;
    cache.trackId = trackStr.trim() ? acEvoTrackId(trackStr, trackCfgStr) : "";
  }


  // --- Physics ---
  const gas = physicsBuf.readFloatLE(PHYSICS.gas.offset);
  const brake = physicsBuf.readFloatLE(PHYSICS.brake.offset);
  const fuel = physicsBuf.readFloatLE(PHYSICS.fuel.offset);
  const maxFuel = graphicsBuf.readFloatLE(GRAPHICS_EVO.max_fuel.offset);
  const accGear = physicsBuf.readInt32LE(PHYSICS.gear.offset);
  const rpms = physicsBuf.readInt32LE(PHYSICS.rpms.offset);
  const steerAngle = physicsBuf.readFloatLE(PHYSICS.steerAngle.offset);
  const speedKmh = physicsBuf.readFloatLE(PHYSICS.speedKmh.offset);
  const physPacketId = physicsBuf.readInt32LE(PHYSICS.packetId.offset);

  const velX = physicsBuf.readFloatLE(PHYSICS.velocityX.offset);
  const velY = physicsBuf.readFloatLE(PHYSICS.velocityY.offset);
  const velZ = physicsBuf.readFloatLE(PHYSICS.velocityZ.offset);
  const angVelX = physicsBuf.readFloatLE(PHYSICS.localAngularVelX.offset);
  const angVelY = physicsBuf.readFloatLE(PHYSICS.localAngularVelY.offset);
  const angVelZ = physicsBuf.readFloatLE(PHYSICS.localAngularVelZ.offset);
  const gX = physicsBuf.readFloatLE(PHYSICS.accGX.offset);
  const gY = physicsBuf.readFloatLE(PHYSICS.accGY.offset);
  const gZ = physicsBuf.readFloatLE(PHYSICS.accGZ.offset);

  const heading = physicsBuf.readFloatLE(PHYSICS.heading.offset);
  const pitch = physicsBuf.readFloatLE(PHYSICS.pitch.offset);
  const roll = physicsBuf.readFloatLE(PHYSICS.roll.offset);

  const pressFL = physicsBuf.readFloatLE(PHYSICS.tyrePressureFL.offset);
  const pressFR = physicsBuf.readFloatLE(PHYSICS.tyrePressureFR.offset);
  const pressRL = physicsBuf.readFloatLE(PHYSICS.tyrePressureRL.offset);
  const pressRR = physicsBuf.readFloatLE(PHYSICS.tyrePressureRR.offset);

  const coreFL = physicsBuf.readFloatLE(PHYSICS.tyreCoreFL.offset);
  const coreFR = physicsBuf.readFloatLE(PHYSICS.tyreCoreFR.offset);
  const coreRL = physicsBuf.readFloatLE(PHYSICS.tyreCoreRL.offset);
  const coreRR = physicsBuf.readFloatLE(PHYSICS.tyreCoreRR.offset);

  // AC Evo leaves the legacy physics tread slots at zero and mirrors core into
  // physics tyreTemp. Its live contact-patch temperatures are in graphics.
  // Graphics left/right are car-relative: left wheels have inner on the right.
  const tyreLF = GRAPHICS_EVO.tyre_lf_base.offset;
  const tyreRF = GRAPHICS_EVO.tyre_rf_base.offset;
  const tyreLR = GRAPHICS_EVO.tyre_lr_base.offset;
  const tyreRR = GRAPHICS_EVO.tyre_rr_base.offset;
  const middleFL = graphicsBuf.readFloatLE(tyreLF + TYRE_STATE.temperatureCenter);
  const middleFR = graphicsBuf.readFloatLE(tyreRF + TYRE_STATE.temperatureCenter);
  const middleRL = graphicsBuf.readFloatLE(tyreLR + TYRE_STATE.temperatureCenter);
  const middleRR = graphicsBuf.readFloatLE(tyreRR + TYRE_STATE.temperatureCenter);
  const innerFL = graphicsBuf.readFloatLE(tyreLF + TYRE_STATE.temperatureRight);
  const innerFR = graphicsBuf.readFloatLE(tyreRF + TYRE_STATE.temperatureLeft);
  const innerRL = graphicsBuf.readFloatLE(tyreLR + TYRE_STATE.temperatureRight);
  const innerRR = graphicsBuf.readFloatLE(tyreRR + TYRE_STATE.temperatureLeft);
  const outerFL = graphicsBuf.readFloatLE(tyreLF + TYRE_STATE.temperatureLeft);
  const outerFR = graphicsBuf.readFloatLE(tyreRF + TYRE_STATE.temperatureRight);
  const outerRL = graphicsBuf.readFloatLE(tyreLR + TYRE_STATE.temperatureLeft);
  const outerRR = graphicsBuf.readFloatLE(tyreRR + TYRE_STATE.temperatureRight);

  const camberFL = physicsBuf.readFloatLE(PHYSICS.camberFL.offset);
  const camberFR = physicsBuf.readFloatLE(PHYSICS.camberFR.offset);
  const camberRL = physicsBuf.readFloatLE(PHYSICS.camberRL.offset);
  const camberRR = physicsBuf.readFloatLE(PHYSICS.camberRR.offset);

  const chBase = PHYSICS.contactHeadingBase.offset;
  const contactHeading: [
    [number, number, number],
    [number, number, number],
    [number, number, number],
    [number, number, number],
  ] = [
    [physicsBuf.readFloatLE(chBase), physicsBuf.readFloatLE(chBase + 4), physicsBuf.readFloatLE(chBase + 8)],
    [physicsBuf.readFloatLE(chBase + 12), physicsBuf.readFloatLE(chBase + 16), physicsBuf.readFloatLE(chBase + 20)],
    [physicsBuf.readFloatLE(chBase + 24), physicsBuf.readFloatLE(chBase + 28), physicsBuf.readFloatLE(chBase + 32)],
    [physicsBuf.readFloatLE(chBase + 36), physicsBuf.readFloatLE(chBase + 40), physicsBuf.readFloatLE(chBase + 44)],
  ];

  const wearFL = physicsBuf.readFloatLE(PHYSICS.tyreWearFL.offset);
  const wearFR = physicsBuf.readFloatLE(PHYSICS.tyreWearFR.offset);
  const wearRL = physicsBuf.readFloatLE(PHYSICS.tyreWearRL.offset);
  const wearRR = physicsBuf.readFloatLE(PHYSICS.tyreWearRR.offset);

  const brTempFL = physicsBuf.readFloatLE(PHYSICS.brakeTempFL.offset);
  const brTempFR = physicsBuf.readFloatLE(PHYSICS.brakeTempFR.offset);
  const brTempRL = physicsBuf.readFloatLE(PHYSICS.brakeTempRL.offset);
  const brTempRR = physicsBuf.readFloatLE(PHYSICS.brakeTempRR.offset);

  const padFL = physicsBuf.readFloatLE(PHYSICS.padLifeFL.offset);
  const padFR = physicsBuf.readFloatLE(PHYSICS.padLifeFR.offset);
  const padRL = physicsBuf.readFloatLE(PHYSICS.padLifeRL.offset);
  const padRR = physicsBuf.readFloatLE(PHYSICS.padLifeRR.offset);

  const suspFL = physicsBuf.readFloatLE(PHYSICS.suspTravelFL.offset);
  const suspFR = physicsBuf.readFloatLE(PHYSICS.suspTravelFR.offset);
  const suspRL = physicsBuf.readFloatLE(PHYSICS.suspTravelRL.offset);
  const suspRR = physicsBuf.readFloatLE(PHYSICS.suspTravelRR.offset);

  const loadFL = physicsBuf.readFloatLE(PHYSICS.wheelLoadFL.offset);
  const loadFR = physicsBuf.readFloatLE(PHYSICS.wheelLoadFR.offset);
  const loadRL = physicsBuf.readFloatLE(PHYSICS.wheelLoadRL.offset);
  const loadRR = physicsBuf.readFloatLE(PHYSICS.wheelLoadRR.offset);
  const cgHeight = physicsBuf.readFloatLE(PHYSICS.cgHeight.offset);

  const tempFL = middleFL;
  const tempFR = middleFR;
  const tempRL = middleRL;
  const tempRR = middleRR;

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

  const damFront = physicsBuf.readFloatLE(PHYSICS.damFront.offset);
  const damRear = physicsBuf.readFloatLE(PHYSICS.damRear.offset);
  const damLeft = physicsBuf.readFloatLE(PHYSICS.damLeft.offset);
  const damRight = physicsBuf.readFloatLE(PHYSICS.damRight.offset);
  const damCentre = physicsBuf.readFloatLE(PHYSICS.damCentre.offset);

  const tcFloat = physicsBuf.readFloatLE(PHYSICS.tc.offset);
  const absFloat = physicsBuf.readFloatLE(PHYSICS.abs.offset);
  const slipVib = physicsBuf.readFloatLE(PHYSICS.slipVibrations.offset);
  const absVib = physicsBuf.readFloatLE(PHYSICS.absVibrations.offset);
  const brakeBias = physicsBuf.readFloatLE(PHYSICS.brakeBias.offset);
  const currentMaxRpm = physicsBuf.readInt32LE(PHYSICS.currentMaxRpm.offset);

  // --- Graphics (v0.6) ---
  const status = graphicsBuf.readInt32LE(GRAPHICS_EVO.status.offset);

  // Gate out menu / replay frames. Pause (AC_PAUSE) still emits so the detector
  // keeps `_lastActivePacketTime` fresh and doesn't falsely mark a paused
  // session as stale. Only hard-exit to main menu (AC_OFF) or replay viewer
  // (AC_REPLAY) is treated as session-over.
  if (status === ACEVO_STATUS.AC_OFF || status === ACEVO_STATUS.AC_REPLAY) {
    cache.driverEvidence = createDriverEvidenceState();
    return null;
  }
  const completedLaps = graphicsBuf.readInt32LE(GRAPHICS_EVO.total_lap_count.offset);
  const position = graphicsBuf.readUInt32LE(GRAPHICS_EVO.current_pos.offset);
  const iCurrentTime = graphicsBuf.readInt32LE(GRAPHICS_EVO.current_lap_time_ms.offset);
  const iLastTime = graphicsBuf.readInt32LE(GRAPHICS_EVO.last_laptime_ms.offset);
  const iBestTime = graphicsBuf.readInt32LE(GRAPHICS_EVO.best_laptime_ms.offset);
  const currentKm = graphicsBuf.readFloatLE(GRAPHICS_EVO.current_km.offset);
  const normalizedCarPos = graphicsBuf.readFloatLE(GRAPHICS_EVO.npos.offset);
  const carLocation = graphicsBuf.readInt32LE(GRAPHICS_EVO.car_location.offset);
  const flagRaw = graphicsBuf.readInt32LE(GRAPHICS_EVO.flag.offset);
  const isInPitBox = graphicsBuf.readUInt8(GRAPHICS_EVO.is_in_pit_box.offset);
  const isInPitLane = graphicsBuf.readUInt8(GRAPHICS_EVO.is_in_pit_lane.offset);
  const isValidLap = graphicsBuf.readUInt8(GRAPHICS_EVO.is_valid_lap.offset);
  const activeCars = graphicsBuf.readUInt8(GRAPHICS_EVO.active_cars.offset);

  const tcActiveBool = graphicsBuf.readUInt8(GRAPHICS_EVO.tc_active.offset);
  const absActiveBool = graphicsBuf.readUInt8(GRAPHICS_EVO.abs_active.offset);
  const tcActive = tcActiveBool ? 1 : 0;
  const absActive = absActiveBool ? 1 : 0;

  // Electronics (setting-level integers) — from embedded Electronics sub-struct
  const elecBase = GRAPHICS_EVO.electronics_base.offset;
  const tcLevel = graphicsBuf.readInt8(elecBase + 0);     // tc_level
  const tcCutLevel = graphicsBuf.readInt8(elecBase + 1);  // tc_cut_level
  const absLevel = graphicsBuf.readInt8(elecBase + 2);    // abs_level
  const engineMapLevel = graphicsBuf.readInt8(elecBase + 12); // engine_map_level

  // Tyre compound from front-left tyre state (FL and FR share tyre_compound_front)
  const tyreLfBase = GRAPHICS_EVO.tyre_lf_base.offset;
  const tyreCompound = readCString(graphicsBuf, tyreLfBase + 36, 33);

  // Fuel projection
  const fuelPerLap = graphicsBuf.readFloatLE(GRAPHICS_EVO.fuel_per_lap.offset);

  // Player slot calibration (same velocity-correlation technique)
  if (cache.playerSlotState.slot === -1) {
    calibratePlayerSlot(physicsBuf, graphicsBuf, cache.playerSlotState, activeCars);
  }
  const playerSlot = cache.playerSlotState.slot === -1 ? 0 : cache.playerSlotState.slot;
  const coordBase = GRAPHICS_EVO.car_coordinates_base.offset;
  const carX = graphicsBuf.readFloatLE(coordBase + playerSlot * 12);
  const carY = graphicsBuf.readFloatLE(coordBase + playerSlot * 12 + 4);
  const carZ = graphicsBuf.readFloatLE(coordBase + playerSlot * 12 + 8);

  // --- Static (v0.6) ---
  const startingAmbient = staticBuf.readFloatLE(STATIC_EVO.starting_ambient_temperature_c.offset);
  const startingGround = staticBuf.readFloatLE(STATIC_EVO.starting_ground_temperature_c.offset);
  const trackLengthM = staticBuf.readFloatLE(STATIC_EVO.track_length_m.offset);

  // --- AC Evo extended telemetry (previously-ignored shm fields) ---
  const sessionRaw = staticBuf.readInt32LE(STATIC_EVO.session.offset);
  const sessionName = readCString(staticBuf, STATIC_EVO.session_name.offset, STATIC_EVO.session_name.size);
  const startingGripRaw = staticBuf.readInt32LE(STATIC_EVO.starting_grip.offset);
  const sessBase = GRAPHICS_EVO.session_state_base.offset;
  const timBase = GRAPHICS_EVO.timing_state_base.offset;
  const batteryChargeFraction = graphicsBuf.readUInt8(GRAPHICS_EVO.has_kers.offset) === 1
    ? graphicsBuf.readFloatLE(GRAPHICS_EVO.kers_charge_perc.offset)
    : NaN;

  const acEvoVersion = readCString(staticBuf, STATIC_EVO.ac_evo_version.offset, STATIC_EVO.ac_evo_version.size);
  const sharedMemoryVersion = readCString(staticBuf, STATIC_EVO.sm_version.offset, STATIC_EVO.sm_version.size);
  // Recorded 0.6.2/SM 1.0 pages match the documented 2026-03-31 ABI.
  // Unknown versions or different page sizes must not certify these offsets.
  const supportedLayout = sharedMemoryVersion === "1.0" && /^0\.6(?:\.\d+)*$/.test(acEvoVersion) &&
    physicsBuf.length === PHYSICS.SIZE && graphicsBuf.length === GRAPHICS_EVO.SIZE &&
    staticBuf.length === STATIC_EVO.SIZE;
  const focusedCarIdWords = supportedLayout
    ? readGuidWords(graphicsBuf, GRAPHICS_EVO.focused_car_id_a.offset, cache.driverEvidence.focusedCarIdWords)
    : null;
  const playerCarIdWords = supportedLayout
    ? readGuidWords(graphicsBuf, GRAPHICS_EVO.player_car_id_a.offset, cache.driverEvidence.playerCarIdWords)
    : null;
  const isAIControlled = supportedLayout ? physicsBuf.readInt32LE(PHYSICS.isAIControlled.offset) : null;
  const acEvoExt: AcEvoExtendedData = {
    physicsPacketId: physPacketId,
    graphicsPacketId: graphicsBuf.readInt32LE(GRAPHICS_EVO.packetId.offset),
    acEvoVersion,
    sharedMemoryVersion,
    status,
    sourceCaptureUtcMs: Number.isFinite(timestampMs) && timestampMs > 0 ? timestampMs : null,
    isAIControlled,
    focusedCarIdWords,
    playerCarIdWords,
    sessionType: resolveAcEvoSessionType(sessionRaw, sessionName),
    sessionName,
    startingGrip: ACEVO_STARTING_GRIP_NAMES[startingGripRaw] ?? "unknown",
    isStaticWeather: staticBuf.readUInt8(STATIC_EVO.is_static_weather.offset) !== 0,
    isTimedRace: staticBuf.readUInt8(STATIC_EVO.is_timed_race.offset) !== 0,
    isOnline: staticBuf.readUInt8(STATIC_EVO.is_online.offset) !== 0,
    numberOfSessions: staticBuf.readInt32LE(STATIC_EVO.number_of_sessions.offset),

    airTempC: physicsBuf.readFloatLE(PHYSICS.airTemp.offset),
    roadTempC: physicsBuf.readFloatLE(PHYSICS.roadTemp.offset),

    deltaTimeMs: graphicsBuf.readInt32LE(GRAPHICS_EVO.delta_time_ms.offset),
    predictedLapTimeMs: graphicsBuf.readInt32LE(GRAPHICS_EVO.predicted_lap_time_ms.offset),
    deltaCurrent: readCString(graphicsBuf, timBase + TIMING_STATE.delta_current, 15),
    deltaLast: readCString(graphicsBuf, timBase + TIMING_STATE.delta_last, 15),
    idealLapTime: readCString(graphicsBuf, timBase + TIMING_STATE.ideal_laptime, 15),
    timingIsInvalid: graphicsBuf.readUInt8(timBase + TIMING_STATE.is_invalid) !== 0,

    sessionTimeLeftMs: graphicsBuf.readInt32LE(sessBase + SESSION_STATE.time_left_ms),
    sessionTotalLaps: graphicsBuf.readInt32LE(sessBase + SESSION_STATE.total_lap),
    sessionCurrentLap: graphicsBuf.readInt32LE(sessBase + SESSION_STATE.current_lap),
    lapLengthKm: graphicsBuf.readFloatLE(sessBase + SESSION_STATE.lap_length_km),

    escLevel: graphicsBuf.readInt8(elecBase + ELECTRONICS.esc_level),
    engineMapLevel,
    isDrsOpen: graphicsBuf.readUInt8(elecBase + ELECTRONICS.is_drs_open) !== 0,
    ...(batteryChargeFraction >= 0 && batteryChargeFraction <= 1 ? { batteryChargeFraction } : {}),

    clutchPercent: graphicsBuf.readFloatLE(GRAPHICS_EVO.clutch_percent.offset),
    handbrakePercent: graphicsBuf.readFloatLE(GRAPHICS_EVO.handbrake_percent.offset),
    waterTempC: physicsBuf.readFloatLE(PHYSICS.waterTemp.offset),
    oilTempC: graphicsBuf.readFloatLE(GRAPHICS_EVO.oil_temperature_c.offset),
    oilPressureBar: graphicsBuf.readFloatLE(GRAPHICS_EVO.oil_pressure_bar.offset),
    exhaustTempC: graphicsBuf.readFloatLE(GRAPHICS_EVO.exhaust_temperature_c.offset),
    turboBoost: graphicsBuf.readFloatLE(GRAPHICS_EVO.turbo_boost.offset),
    currentTorque: graphicsBuf.readFloatLE(GRAPHICS_EVO.current_torque.offset),
    currentBhp: graphicsBuf.readInt32LE(GRAPHICS_EVO.current_bhp.offset),
    isWrongWay: graphicsBuf.readUInt8(GRAPHICS_EVO.is_wrong_way.offset) !== 0,

    fuelLiters: graphicsBuf.readFloatLE(GRAPHICS_EVO.fuel_liter_current_quantity.offset),
    fuelPercent: graphicsBuf.readFloatLE(GRAPHICS_EVO.fuel_liter_current_quantity_percent.offset),
    fuelLitersPerLap: graphicsBuf.readFloatLE(GRAPHICS_EVO.fuel_liter_per_lap.offset),
    fuelLitersUsed: graphicsBuf.readFloatLE(GRAPHICS_EVO.fuel_liter_used.offset),
    lapsPossibleWithFuel: graphicsBuf.readFloatLE(GRAPHICS_EVO.laps_possible_with_fuel.offset),
    kmPerFuelLiter: graphicsBuf.readFloatLE(GRAPHICS_EVO.km_per_fuel_liter.offset),
    instantaneousKmPerLiter: graphicsBuf.readFloatLE(GRAPHICS_EVO.instantaneous_km_per_fuel_liter.offset),

    brakeDiscLife: [
      physicsBuf.readFloatLE(PHYSICS.discLifeFL.offset),
      physicsBuf.readFloatLE(PHYSICS.discLifeFR.offset),
      physicsBuf.readFloatLE(PHYSICS.discLifeRL.offset),
      physicsBuf.readFloatLE(PHYSICS.discLifeRR.offset),
    ],
    tyreMiddleTempC: [middleFL, middleFR, middleRL, middleRR],

    localVelocity: [
      physicsBuf.readFloatLE(PHYSICS.localVelocityX.offset),
      physicsBuf.readFloatLE(PHYSICS.localVelocityY.offset),
      physicsBuf.readFloatLE(PHYSICS.localVelocityZ.offset),
    ],

    gapAheadMs: graphicsBuf.readFloatLE(GRAPHICS_EVO.gap_ahead.offset),
    gapBehindMs: graphicsBuf.readFloatLE(GRAPHICS_EVO.gap_behind.offset),

    sessionKm: currentKm,
    totalDrivingTimeS: graphicsBuf.readUInt32LE(GRAPHICS_EVO.total_driving_time_s.offset),

    timeOfDayHours: graphicsBuf.readInt32LE(GRAPHICS_EVO.time_of_day_hours.offset),
    timeOfDayMinutes: graphicsBuf.readInt32LE(GRAPHICS_EVO.time_of_day_minutes.offset),
    timeOfDaySeconds: graphicsBuf.readInt32LE(GRAPHICS_EVO.time_of_day_seconds.offset),
  };
  let driverActor: NativeDriverActor | null = null;
  if (playerCarIdWords && focusedCarIdWords && isAIControlled !== null) {
    driverActor = observeDriverEvidence(
      cache.driverEvidence, physPacketId, acEvoExt.graphicsPacketId, isAIControlled,
      playerCarIdWords, focusedCarIdWords, timestampMs, status === ACEVO_STATUS.AC_LIVE,
    );
  } else {
    cache.driverEvidence = createDriverEvidenceState();
  }


  // --- Derived ---
  const gear = accGear <= 1 ? 0 : accGear - 1;
  const accel = Math.round(gas * 255);
  const brakeVal = Math.round(brake * 255);
  const steer = Math.round(steerAngle * 127);
  const speed = speedKmh / 3.6;

  const INV = 0x7fffffff;
  const currentLap = iCurrentTime > 0 && iCurrentTime !== INV ? iCurrentTime / 1000 : 0;
  const lastLap = iLastTime > 0 && iLastTime !== INV ? iLastTime / 1000 : 0;
  const bestLap = iBestTime > 0 && iBestTime !== INV ? iBestTime / 1000 : 0;
  // Physics-rate distance (see integrateDistance) — fills the 60Hz current_km
  // gaps so distance-keyed charts advance once per ~100Hz frame, not per tick.
  const distanceTraveled = integrateDistance(cache.distanceState, physPacketId, speed, currentKm);

  const flagStatus = ACEVO_FLAG_NAMES[flagRaw] ?? "none";

  let pitStatus = "out";
  if (isInPitBox) pitStatus = "in_pit";
  else if (isInPitLane || carLocation === ACEVO_CAR_LOCATION.ACEVO_PITLANE) pitStatus = "pit_lane";
  else if (carLocation === ACEVO_CAR_LOCATION.ACEVO_UNASSIGNED) {
    // Pre-session / pre-spawn frames have car_location=UNASSIGNED and all
    // pit flags zero. Driver hasn't moved yet — safest assumption is "in pit
    // garage", so downstream lap detection correctly classifies the first
    // driven lap as an outlap.
    pitStatus = "in_pit";
  }

  const isRaceOn = status === ACEVO_STATUS.AC_LIVE ? 1 : 0;

  const acc: KunosExtendedData = {
    tireCompound: tyreCompound || "dry_compound",
    tireCoreTemp: [coreFL, coreFR, coreRL, coreRR],
    tireInnerTemp: [innerFL, innerFR, innerRL, innerRR],
    tireMiddleTemp: [middleFL, middleFR, middleRL, middleRR],
    tireOuterTemp: [outerFL, outerFR, outerRL, outerRR],
    tireCamber: [camberFL, camberFR, camberRL, camberRR],
    wheelLoad: [loadFL, loadFR, loadRL, loadRR],
    // rideHeight not exposed by AC Evo v0.6 physics page — left undefined.
    cgHeight,
    tireRadius: [0, 0, 0, 0], // not in v0.6 static
    tireContactHeading: contactHeading,
    brakePadCompound: 0,
    brakePadWear: [padFL, padFR, padRL, padRR],
    tc: tcLevel,
    tcCut: tcCutLevel,
    abs: absLevel,
    engineMap: engineMapLevel,
    brakeBias,
    tcIntervention: tcActive,
    absIntervention: absActive,
    tcRaw: tcFloat,
    absRaw: absFloat,
    slipVibrations: slipVib,
    absVibrations: absVib,
    rainIntensity: 0,
    trackGripStatus: "unknown",
    windSpeed: 0,
    windDirection: 0,
    airTempC:
      physicsBuf.length >= PHYSICS.airTemp.offset + 4
        ? physicsBuf.readFloatLE(PHYSICS.airTemp.offset)
        : null,
    roadTempC:
      physicsBuf.length >= PHYSICS.roadTemp.offset + 4
        ? physicsBuf.readFloatLE(PHYSICS.roadTemp.offset)
        : null,
    flagStatus,
    drsAvailable: false,
    drsEnabled: false,
    pitStatus,
    fuelPerLap,
    currentSectorIndex: -1,
    lastSectorTime: 0,
    carDamage: {
      front: damFront,
      rear: damRear,
      left: damLeft,
      right: damRight,
      centre: damCentre,
    },
    // AC Evo reports is_valid_lap per-frame. Preserve the false state (previously
    // collapsed to null) so downstream track-limits detection can see the cut.
    // Only trust it while actually on track — in the pit lane/box the flag is
    // cleared for reasons unrelated to track limits.
    isValidLap: isValidLap ? true : isInPitLane || isInPitBox ? null : false,
    acEvo: acEvoExt,
  };

  // Expose AC Evo-specific extras on the acc object for downstream use
  (acc as any).normalizedCarPosition = normalizedCarPos;
  (acc as any).trackLengthM = trackLengthM;

  const packet: TelemetryPacket = {
    gameId: "ac-evo",
    driverActor,
    carId: cache.carId,
    trackId: cache.trackId,
    acEvoIdentity: { carName: carModelStr, trackName: trackStr, trackConfiguration: trackCfgStr },
    carModelName: carModelStr || undefined,
    acc,
    IsRaceOn: isRaceOn,
    TimestampMS: timestampMs,
    EngineMaxRpm: currentMaxRpm || 0,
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

    Yaw: -heading,
    Pitch: pitch,
    Roll: roll,

    // v0.6 signed travel (0 = rest, + = compression, - = extension).
    // Encode as centered 0–1 so the bar fills correctly: 0.5 = rest,
    // >0.5 = compressed, <0.5 = extended. ±50 mm assumed full range.
    // SuspensionTravelMFL carries the raw metres for the mm display label.
    NormSuspensionTravelFL: Math.max(0, Math.min(1, 0.5 + suspFL / 0.1)),
    NormSuspensionTravelFR: Math.max(0, Math.min(1, 0.5 + suspFR / 0.1)),
    NormSuspensionTravelRL: Math.max(0, Math.min(1, 0.5 + suspRL / 0.1)),
    NormSuspensionTravelRR: Math.max(0, Math.min(1, 0.5 + suspRR / 0.1)),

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

    TireTempFL: tempFL,
    TireTempFR: tempFR,
    TireTempRL: tempRL,
    TireTempRR: tempRR,
    TireCarcassTempFL: coreFL,
    TireCarcassTempFR: coreFR,
    TireCarcassTempRL: coreRL,
    TireCarcassTempRR: coreRR,
    TireSurfaceTempInnerFL: innerFL > 0 ? innerFL : undefined,
    TireSurfaceTempInnerFR: innerFR > 0 ? innerFR : undefined,
    TireSurfaceTempInnerRL: innerRL > 0 ? innerRL : undefined,
    TireSurfaceTempInnerRR: innerRR > 0 ? innerRR : undefined,
    TireSurfaceTempMiddleFL: middleFL > 0 ? middleFL : undefined,
    TireSurfaceTempMiddleFR: middleFR > 0 ? middleFR : undefined,
    TireSurfaceTempMiddleRL: middleRL > 0 ? middleRL : undefined,
    TireSurfaceTempMiddleRR: middleRR > 0 ? middleRR : undefined,
    TireSurfaceTempOuterFL: outerFL > 0 ? outerFL : undefined,
    TireSurfaceTempOuterFR: outerFR > 0 ? outerFR : undefined,
    TireSurfaceTempOuterRL: outerRL > 0 ? outerRL : undefined,
    TireSurfaceTempOuterRR: outerRR > 0 ? outerRR : undefined,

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
    Steer: steer,
    NormDrivingLine: 0,
    NormAIBrakeDiff: 0,

    TireWearFL: wearFL,
    TireWearFR: wearFR,
    TireWearRL: wearRL,
    TireWearRR: wearRR,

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
    CarClass: 0,
    CarPerformanceIndex: 0,
    DrivetrainType: 1,
    NumCylinders: 0,
    PositionX: carX,
    PositionY: carY,
    PositionZ: carZ,
    Speed: speedKmh / 3.6,
    Power: 0,
    Torque: 0,

    WeatherType: 0,
    TrackTemp: startingGround,
    AirTemp: startingAmbient,
    RainPercent: 0,
  };

  return packet;
}
