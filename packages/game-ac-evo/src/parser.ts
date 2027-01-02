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
  createAcEvoPlayerIdentityState,
  readAcEvoPlayerIdentities,
  type AcEvoPlayerIdentities,
  type AcEvoPlayerIdentityState,
} from "./player-identity";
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
import { holdsPreviousSessionLaps, readCString, resolveAcEvoSessionType } from "./utils";
import { acEvoCarId, acEvoTrackId } from "@raceiq/game-ac-evo-metadata/identity";


export interface AcEvoParserCache {
  carId: string;
  trackId: string;
  lastCarModel: string;
  lastTrack: string;
  lastTrackConfiguration: string;
  playerSlotState: PlayerSlotState;
  playerIdentityState: AcEvoPlayerIdentityState;
  framesUntilSlotRecheck: number;
  slotCheckActiveCars: number;
  distanceState: AcEvoDistanceState;
  driverEvidence: AcEvoDriverEvidenceState;
}

const LOCKED_SLOT_RECHECK_FRAMES = 30;

export function createAcEvoParserCache(): AcEvoParserCache {
  return {
    carId: "",
    trackId: "",
    lastCarModel: "",
    lastTrack: "",
    lastTrackConfiguration: "",
    playerSlotState: createPlayerSlotState(),
    playerIdentityState: createAcEvoPlayerIdentityState(),
    framesUntilSlotRecheck: 0,
    slotCheckActiveCars: -1,
    distanceState: createAcEvoDistanceState(),
    driverEvidence: createDriverEvidenceState(),
  };
}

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
    playerIdentityState?: { numbers: Record<string, number>; nextNumber: number };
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
      playerIdentityState: {
        numbers: Object.fromEntries(cache.playerIdentityState.numbers),
        nextNumber: cache.playerIdentityState.nextNumber,
      },
      distanceState: { ...cache.distanceState },
    },
  };
  return Buffer.from(JSON.stringify(checkpoint), "utf8");
}

const CHECKPOINT_CAR_FIELDS = ["carId", "trackId", "lastCarModel", "lastTrack", "lastTrackConfiguration"] as const;
const CHECKPOINT_DISTANCE_FIELDS: (keyof AcEvoDistanceState)[] = [
  "previousPacketId", "previousSpeedMps", "previousCurrentKm", "anchorM", "integralUnit",
  "calibrationIntegralUnit", "calibrationTrueM", "secondsPerPhysicsStep", "outputM",
];

const isFiniteFloat32Value = (value: unknown): value is number => Number.isFinite(value) && Math.abs(value as number) <= 3.402823466e38;

function isFloat32ArrayLike(value: unknown, length: number): value is number[] {
  return Array.isArray(value) && value.length === length && value.every(isFiniteFloat32Value);
}

function isValidPlayerSlotState(player: AcEvoParserCheckpointV1["cache"]["playerSlotState"] | undefined): boolean {
  if (!player) return false;
  const validSlot = Number.isInteger(player.slot) && player.slot >= -1 && player.slot < 60;
  const validFrames = Number.isInteger(player.scoredFrames) && player.scoredFrames >= 0;
  return validSlot && validFrames && isFloat32ArrayLike(player.scores, 60) && isFloat32ArrayLike(player.previousCoordinates, 180);
}

function isValidIdentityNumbers(numbers: unknown, nextNumber: number): numbers is Record<string, number> {
  if (typeof numbers !== "object" || numbers === null || Array.isArray(numbers)) return false;
  return Object.entries(numbers).every(([key, value]) =>
    key.length > 0 && Number.isInteger(value) && (value as number) >= 1 && (value as number) < nextNumber);
}

function isValidPlayerIdentity(identity: AcEvoParserCheckpointV1["cache"]["playerIdentityState"] | undefined): boolean {
  if (identity === undefined) return true;
  if (typeof identity !== "object" || identity === null || Array.isArray(identity)) return false;
  if (!Number.isInteger(identity.nextNumber) || identity.nextNumber < 1) return false;
  return isValidIdentityNumbers(identity.numbers, identity.nextNumber);
}

function isValidDistanceState(distance: AcEvoDistanceState | undefined): boolean {
  if (!distance || typeof distance !== "object" || Array.isArray(distance)) return false;
  return CHECKPOINT_DISTANCE_FIELDS.every((key) => Number.isFinite(distance[key]));
}

function isAcEvoParserCheckpoint(checkpoint: AcEvoParserCheckpointV1 | undefined): checkpoint is AcEvoParserCheckpointV1 {
  if (checkpoint?.format !== "raceiq:ac-evo-parser" || checkpoint.version !== 1) return false;
  const cache = checkpoint.cache;
  if (!cache) return false;
  if (!CHECKPOINT_CAR_FIELDS.every((key) => typeof cache[key] === "string")) return false;
  return isValidPlayerSlotState(cache.playerSlotState) && isValidPlayerIdentity(cache.playerIdentityState) && isValidDistanceState(cache.distanceState);
}

export function restoreAcEvoParserCheckpoint(bytes: Uint8Array): AcEvoParserCache {
  let checkpoint: AcEvoParserCheckpointV1;
  try {
    checkpoint = JSON.parse(new TextDecoder().decode(bytes)) as AcEvoParserCheckpointV1;
  } catch {
    throw new Error("Invalid or unsupported AC Evo parser checkpoint");
  }
  if (!isAcEvoParserCheckpoint(checkpoint)) {
    throw new Error("Invalid or unsupported AC Evo parser checkpoint");
  }
  const cache = checkpoint.cache;
  const player = cache.playerSlotState;
  const identity = cache.playerIdentityState;
  const distance = cache.distanceState;
  return {
    ...cache,
    framesUntilSlotRecheck: 0,
    slotCheckActiveCars: -1,
    playerIdentityState: identity
      ? { numbers: new Map(Object.entries(identity.numbers)), nextNumber: identity.nextNumber }
      : createAcEvoPlayerIdentityState(),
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

/**
 * Versions whose player, focus and AI-control fields sit at the documented 2026-03-31 offsets.
 * Checked on recordings: the player ID stays constant and the player slot's coordinates match the
 * physics contact points beside the AI flag. Other versions keep no driver until a recording proves them.
 */
const PROVEN_IDENTITY_VERSIONS = /^(?:0\.6(?:\.\d+)*|0\.8\.0\.1|0\.9\.1|0\.10\.[12])$/;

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

// Unsigned deltas handle signed int32 rollover, not backwards/reset counters.
function packetDelta(previous: number | null, current: number): number {
  return previous === null ? 0 : (current - previous) >>> 0;
}

function isContinuousCapture(captureAtMs: number | null, timestampMs: number, pagesAdvanced: boolean): boolean {
  if (captureAtMs === null || !(timestampMs >= captureAtMs && timestampMs - captureAtMs <= DRIVER_EVIDENCE_MAX_AGE_MS)) return false;
  return timestampMs > captureAtMs || !pagesAdvanced;
}

/** Whether the new pages extend the observed player without a reset, a swap or a page that changed without advancing. */
function continuesDriverEvidence(
  state: AcEvoDriverEvidenceState,
  physicsDelta: number,
  graphicsDelta: number,
  isAIControlled: number,
  playerCarIdWords: AcEvoGuidWords,
  focusedCarIdWords: AcEvoGuidWords,
  timestampMs: number,
): boolean {
  if (state.physicsPacketId === null || state.graphicsPacketId === null) return false;
  if (physicsDelta >= 0x80000000 || graphicsDelta >= 0x80000000) return false;
  if (!hasGuid(playerCarIdWords) || !hasGuid(focusedCarIdWords)) return false;
  if (isAIControlled !== 0 && isAIControlled !== 1) return false;
  if (state.playerCarIdWords !== playerCarIdWords) return false;
  if (physicsDelta === 0 && state.isAIControlled !== isAIControlled) return false;
  if (graphicsDelta === 0 && state.focusedCarIdWords !== focusedCarIdWords) return false;
  return isContinuousCapture(state.captureAtMs, timestampMs, physicsDelta > 0 || graphicsDelta > 0);
}

function resolveDriverActor(
  state: AcEvoDriverEvidenceState,
  isAIControlled: number,
  playerCarIdWords: AcEvoGuidWords,
  focusedCarIdWords: AcEvoGuidWords,
  observedAtMs: number,
): NativeDriverActor {
  const sameCar = playerCarIdWords[0] === focusedCarIdWords[0] &&
    playerCarIdWords[1] === focusedCarIdWords[1] && playerCarIdWords[2] === focusedCarIdWords[2] &&
    playerCarIdWords[3] === focusedCarIdWords[3];
  const actorId = isAIControlled === 1 || !sameCar ? "ac-evo-control:other" : "ac-evo-control:local-player";
  if (state.actor && state.actor.actorId === actorId && state.actor.observedAtMs === observedAtMs) return state.actor;
  return {
    gameId: "ac-evo",
    source: "ac-evo-shared-memory",
    actorId,
    bindingScope: "installation",
    sessionId: state.sessionId,
    clockDomain: "ac-evo-capture-utc-ms",
    observedAtMs,
  };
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
  const physicsDelta = packetDelta(state.physicsPacketId, physicsPacketId);
  const graphicsDelta = packetDelta(state.graphicsPacketId, graphicsPacketId);
  const playerChanged = state.playerCarIdWords !== playerCarIdWords;
  const continuous = continuesDriverEvidence(
    state, physicsDelta, graphicsDelta, isAIControlled, playerCarIdWords, focusedCarIdWords, timestampMs,
  );
  state.physicsPacketId = physicsPacketId;
  state.graphicsPacketId = graphicsPacketId;
  state.captureAtMs = Number.isFinite(timestampMs) && timestampMs > 0 ? timestampMs : null;
  state.isAIControlled = isAIControlled;
  state.playerCarIdWords = playerCarIdWords;
  state.focusedCarIdWords = focusedCarIdWords;
  if (playerChanged) state.sessionId = `ac-evo-player-car:${guidFromWords(playerCarIdWords)}`;
  if (!liveSupportedLayout || !continuous) {
    invalidateDriverEvidence(state);
    return null;
  }
  if (physicsDelta > 0) state.physicsObservedAtMs = timestampMs;
  if (graphicsDelta > 0) state.graphicsObservedAtMs = timestampMs;
  if (state.physicsObservedAtMs === null || state.graphicsObservedAtMs === null ||
      timestampMs - state.physicsObservedAtMs > DRIVER_EVIDENCE_MAX_AGE_MS ||
      timestampMs - state.graphicsObservedAtMs > DRIVER_EVIDENCE_MAX_AGE_MS) {
    state.actor = null;
    return null;
  }
  const observedAtMs = Math.min(state.physicsObservedAtMs, state.graphicsObservedAtMs);
  state.actor = resolveDriverActor(state, isAIControlled, playerCarIdWords, focusedCarIdWords, observedAtMs);
  return state.actor;
}

export function hasRequiredBufferSizes(physicsBuf: Buffer, graphicsBuf: Buffer, staticBuf: Buffer): boolean {
  return physicsBuf.length >= PHYSICS.SIZE && graphicsBuf.length >= GRAPHICS_EVO.SIZE && staticBuf.length >= STATIC_EVO.SIZE;
}

export function resolveAcEvoCarIdentity(graphicsBuf: Buffer, staticBuf: Buffer, cache: AcEvoParserCache) {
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
  return { carModelStr, trackStr, trackCfgStr };
}

export function isAcEvoSessionOver(status: number): boolean {
  return status === ACEVO_STATUS.AC_OFF || status === ACEVO_STATUS.AC_REPLAY;
}

function calibratePlayerSlotIfNeeded(physicsBuf: Buffer, graphicsBuf: Buffer, cache: AcEvoParserCache, activeCars: number): void {
  if (cache.playerSlotState.slot === -1 || activeCars !== cache.slotCheckActiveCars || --cache.framesUntilSlotRecheck <= 0) {
    calibratePlayerSlot(physicsBuf, graphicsBuf, cache.playerSlotState, activeCars);
    cache.slotCheckActiveCars = activeCars;
    cache.framesUntilSlotRecheck = LOCKED_SLOT_RECHECK_FRAMES;
  }
}

const positiveOrUndefined = (value: number): number | undefined => value > 0 ? value : undefined;

function readFloatIfPresent(buffer: Buffer, offset: number): number | null {
  return buffer.length >= offset + 4 ? buffer.readFloatLE(offset) : null;
}

function readAcEvoTyreCompound(graphicsBuf: Buffer): string {
  const compound = readCString(graphicsBuf, GRAPHICS_EVO.tyre_lf_base.offset + 36, 33);
  return compound || "dry_compound";
}

function resolveAcEvoLapSeconds(rawMs: number): number {
  const invalid = 0x7fffffff;
  return rawMs > 0 && rawMs !== invalid ? rawMs / 1000 : 0;
}

export function resolveAcEvoPitStatus(isInPitBox: number, isInPitLane: number, carLocation: number): string {
  if (isInPitBox) return "in_pit";
  if (isInPitLane || carLocation === ACEVO_CAR_LOCATION.ACEVO_PITLANE) return "pit_lane";
  return carLocation === ACEVO_CAR_LOCATION.ACEVO_UNASSIGNED ? "in_pit" : "out";
}

/** Travel arrives in metres around the design ride height; ±50 mm spans the 0–1 scale. */
export function normalizeAcEvoSuspensionTravel(travelM: number): number {
  return Math.max(0, Math.min(1, 0.5 + travelM / 0.1));
}

export function resolveAcEvoValidLap(isValidLap: number, isInPitLane: number, isInPitBox: number): boolean | null {
  if (isValidLap) return true;
  return isInPitLane || isInPitBox ? null : false;
}

type CarIdentityFields = Pick<AcEvoExtendedData, "playerCarIndex" | "competitorCarIndexes" | "competitorCarNumbers" | "playerSlot">;

/** Car-ID table fields; the calibrated slot stands in only when the table cannot name the player. */
function carIdentityFields(identities: AcEvoPlayerIdentities | null, calibratedSlot: number, lobbyCarCount: number): CarIdentityFields {
  const competitors = identities && {
    competitorCarIndexes: identities.competitorCarIndexes,
    competitorCarNumbers: identities.competitorCarNumbers,
  };
  const playerCarIndex = identities?.playerCarIndex;
  if (playerCarIndex !== undefined) return { playerCarIndex, ...competitors };
  const slotInLobby = calibratedSlot >= 0 && calibratedSlot < lobbyCarCount;
  return slotInLobby ? { ...competitors, playerSlot: calibratedSlot } : { ...competitors };
}

function readAcEvoExtendedData(
  physicsBuf: Buffer,
  graphicsBuf: Buffer,
  staticBuf: Buffer,
  cache: AcEvoParserCache,
  physPacketId: number,
  currentKm: number,
  carPositionX: number[],
  carPositionY: number[],
  carPositionZ: number[],
  lobbyCarCount: number,
  engineMapLevel: number,
): Omit<AcEvoExtendedData, "sharedMemoryVersion" | "status" | "sourceCaptureUtcMs" | "isAIControlled" | "focusedCarIdWords" | "playerCarIdWords"> {
  const elecBase = GRAPHICS_EVO.electronics_base.offset;
  const sessBase = GRAPHICS_EVO.session_state_base.offset;
  const timBase = GRAPHICS_EVO.timing_state_base.offset;
  const startingGripRaw = staticBuf.readInt32LE(STATIC_EVO.starting_grip.offset);
  const playerIdentities = readAcEvoPlayerIdentities(graphicsBuf, lobbyCarCount, cache.playerIdentityState);
  const batteryChargeFraction = graphicsBuf.readUInt8(GRAPHICS_EVO.has_kers.offset) === 1
    ? graphicsBuf.readFloatLE(GRAPHICS_EVO.kers_charge_perc.offset)
    : NaN;
  return {
    physicsPacketId: physPacketId,
    graphicsPacketId: graphicsBuf.readInt32LE(GRAPHICS_EVO.packetId.offset),
    acEvoVersion: readCString(staticBuf, STATIC_EVO.ac_evo_version.offset, STATIC_EVO.ac_evo_version.size),
    normalizedCarPosition: graphicsBuf.readFloatLE(GRAPHICS_EVO.npos.offset),

    sessionType: resolveAcEvoSessionType(staticBuf, graphicsBuf),
    sessionName: readCString(staticBuf, STATIC_EVO.session_name.offset, STATIC_EVO.session_name.size),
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

    sessionPhase: readCString(graphicsBuf, sessBase + SESSION_STATE.phase_name, 33),
    sessionTimeLeftMs: graphicsBuf.readInt32LE(sessBase + SESSION_STATE.time_left_ms),
    sessionTotalLaps: graphicsBuf.readInt32LE(sessBase + SESSION_STATE.total_lap),
    sessionCurrentLap: graphicsBuf.readInt32LE(sessBase + SESSION_STATE.current_lap),
    isLastLap: graphicsBuf.readUInt8(GRAPHICS_EVO.is_last_lap.offset) !== 0,
    lapLengthKm: graphicsBuf.readFloatLE(sessBase + SESSION_STATE.lap_length_km),
    carPositionX,
    carPositionY,
    carPositionZ,
    ...carIdentityFields(playerIdentities, cache.playerSlotState.slot, lobbyCarCount),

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
    tyreMiddleTempC: [
      graphicsBuf.readFloatLE(GRAPHICS_EVO.tyre_lf_base.offset + TYRE_STATE.temperatureCenter),
      graphicsBuf.readFloatLE(GRAPHICS_EVO.tyre_rf_base.offset + TYRE_STATE.temperatureCenter),
      graphicsBuf.readFloatLE(GRAPHICS_EVO.tyre_lr_base.offset + TYRE_STATE.temperatureCenter),
      graphicsBuf.readFloatLE(GRAPHICS_EVO.tyre_rr_base.offset + TYRE_STATE.temperatureCenter),
    ],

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
}
function hasProvenIdentityLayout(physicsBuf: Buffer, graphicsBuf: Buffer, staticBuf: Buffer, sharedMemoryVersion: string, acEvoVersion: string | undefined): boolean {
  return sharedMemoryVersion === "1.0" && PROVEN_IDENTITY_VERSIONS.test(acEvoVersion ?? "") &&
    physicsBuf.length === PHYSICS.SIZE &&
    (graphicsBuf.length === GRAPHICS_EVO.SIZE || graphicsBuf.length === GRAPHICS_EVO.MAPPED_SIZE) &&
    staticBuf.length === STATIC_EVO.SIZE;
}

function readCarPositions(graphicsBuf: Buffer, coordBase: number, carCount: number, xs: number[], ys: number[], zs: number[]): void {
  for (let slot = 0; slot < carCount; slot++) {
    xs.push(graphicsBuf.readFloatLE(coordBase + slot * 12));
    ys.push(graphicsBuf.readFloatLE(coordBase + slot * 12 + 4));
    zs.push(graphicsBuf.readFloatLE(coordBase + slot * 12 + 8));
  }
}

function canonicalGear(accGear: number): number {
  if (accGear <= 0) return 0;
  return accGear === 1 ? 11 : accGear - 1;
}

export function parseAcEvoBuffers(
  physicsBuf: Buffer,
  graphicsBuf: Buffer,
  staticBuf: Buffer,
  cache: AcEvoParserCache,
  timestampMs = 0,
): TelemetryPacket | null {
  if (!hasRequiredBufferSizes(physicsBuf, graphicsBuf, staticBuf)) {
    cache.driverEvidence = createDriverEvidenceState();
    return null;
  }

  // --- Identify car/track ---
  // v0.6 puts car_model inside GRAPHICS_EVO, track inside STATIC_EVO
  const { carModelStr, trackStr, trackCfgStr } = resolveAcEvoCarIdentity(graphicsBuf, staticBuf, cache);


  // --- Physics ---
  const gas = physicsBuf.readFloatLE(PHYSICS.gas.offset);
  const brake = physicsBuf.readFloatLE(PHYSICS.brake.offset);
  const fuel = physicsBuf.readFloatLE(PHYSICS.fuel.offset);
  const maxFuel = graphicsBuf.readFloatLE(GRAPHICS_EVO.max_fuel.offset);
  const gear = canonicalGear(physicsBuf.readInt32LE(PHYSICS.gear.offset));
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
  const suspensionDamage: [number, number, number, number] = [
    physicsBuf.readFloatLE(PHYSICS.suspensionDamageFL.offset),
    physicsBuf.readFloatLE(PHYSICS.suspensionDamageFR.offset),
    physicsBuf.readFloatLE(PHYSICS.suspensionDamageRL.offset),
    physicsBuf.readFloatLE(PHYSICS.suspensionDamageRR.offset),
  ];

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
  if (isAcEvoSessionOver(status)) {
    cache.driverEvidence = createDriverEvidenceState();
    return null;
  }
  const staleLaps = holdsPreviousSessionLaps(graphicsBuf);
  const completedLaps = staleLaps ? 0 : graphicsBuf.readInt32LE(GRAPHICS_EVO.total_lap_count.offset);
  // current_pos is 0-based: solo sessions report 0 and P10 in a lobby reports 9.
  const position = graphicsBuf.readUInt32LE(GRAPHICS_EVO.current_pos.offset) + 1;
  const iCurrentTime = graphicsBuf.readInt32LE(GRAPHICS_EVO.current_lap_time_ms.offset);
  const iLastTime = graphicsBuf.readInt32LE(GRAPHICS_EVO.last_laptime_ms.offset);
  const iBestTime = graphicsBuf.readInt32LE(GRAPHICS_EVO.best_laptime_ms.offset);
  const currentKm = graphicsBuf.readFloatLE(GRAPHICS_EVO.current_km.offset);
  const carLocation = graphicsBuf.readInt32LE(GRAPHICS_EVO.car_location.offset);
  const flagRaw = graphicsBuf.readInt32LE(GRAPHICS_EVO.flag.offset);
  const isInPitBox = graphicsBuf.readUInt8(GRAPHICS_EVO.is_in_pit_box.offset);
  const isInPitLane = graphicsBuf.readUInt8(GRAPHICS_EVO.is_in_pit_lane.offset);
  const isValidLap = graphicsBuf.readUInt8(GRAPHICS_EVO.is_valid_lap.offset);
  const activeCars = graphicsBuf.readUInt8(GRAPHICS_EVO.active_cars.offset);

  const tcActiveBool = graphicsBuf.readUInt8(GRAPHICS_EVO.tc_active.offset);
  const absActiveBool = graphicsBuf.readUInt8(GRAPHICS_EVO.abs_active.offset);
  const tcActive = Number(tcActiveBool !== 0);
  const absActive = Number(absActiveBool !== 0);

  // Electronics (setting-level integers) — from embedded Electronics sub-struct
  const elecBase = GRAPHICS_EVO.electronics_base.offset;
  const tcLevel = graphicsBuf.readInt8(elecBase + 0);     // tc_level
  const tcCutLevel = graphicsBuf.readInt8(elecBase + 1);  // tc_cut_level
  const absLevel = graphicsBuf.readInt8(elecBase + 2);    // abs_level
  const engineMapLevel = graphicsBuf.readInt8(elecBase + 12); // engine_map_level

  // Tyre compound from front-left tyre state (FL and FR share tyre_compound_front)
  const tyreCompound = readAcEvoTyreCompound(graphicsBuf);

  // Fuel projection
  const fuelPerLap = graphicsBuf.readFloatLE(GRAPHICS_EVO.fuel_per_lap.offset);

  // Player slot calibration (same velocity-correlation technique)
  calibratePlayerSlotIfNeeded(physicsBuf, graphicsBuf, cache, activeCars);
  const playerSlot = Math.max(cache.playerSlotState.slot, 0);
  const coordBase = GRAPHICS_EVO.car_coordinates_base.offset;
  const carX = graphicsBuf.readFloatLE(coordBase + playerSlot * 12);
  const carY = graphicsBuf.readFloatLE(coordBase + playerSlot * 12 + 4);
  const carZ = graphicsBuf.readFloatLE(coordBase + playerSlot * 12 + 8);
  const lobbyCarCount = Math.min(Math.max(activeCars, 0), 60);
  const carPositionX: number[] = [];
  const carPositionY: number[] = [];
  const carPositionZ: number[] = [];
  readCarPositions(graphicsBuf, coordBase, lobbyCarCount, carPositionX, carPositionY, carPositionZ);
  // --- Static (v0.6) ---
  const startingAmbient = staticBuf.readFloatLE(STATIC_EVO.starting_ambient_temperature_c.offset);
  const startingGround = staticBuf.readFloatLE(STATIC_EVO.starting_ground_temperature_c.offset);
  const trackLengthM = staticBuf.readFloatLE(STATIC_EVO.track_length_m.offset);

  // --- AC Evo extended telemetry (previously-ignored shm fields) ---
  const baseExt = readAcEvoExtendedData(
    physicsBuf, graphicsBuf, staticBuf, cache, physPacketId, currentKm,
    carPositionX, carPositionY, carPositionZ, lobbyCarCount, engineMapLevel,
  );
  const sharedMemoryVersion = readCString(staticBuf, STATIC_EVO.sm_version.offset, STATIC_EVO.sm_version.size);
  const supportedLayout = hasProvenIdentityLayout(physicsBuf, graphicsBuf, staticBuf, sharedMemoryVersion, baseExt.acEvoVersion);
  const focusedCarIdWords = supportedLayout
    ? readGuidWords(graphicsBuf, GRAPHICS_EVO.focused_car_id_a.offset, cache.driverEvidence.focusedCarIdWords)
    : null;
  const playerCarIdWords = supportedLayout
    ? readGuidWords(graphicsBuf, GRAPHICS_EVO.player_car_id_a.offset, cache.driverEvidence.playerCarIdWords)
    : null;
  const isAIControlled = supportedLayout ? physicsBuf.readInt32LE(PHYSICS.isAIControlled.offset) : null;
  const acEvoExt: AcEvoExtendedData = {
    ...baseExt,
    sharedMemoryVersion,
    status,
    sourceCaptureUtcMs: Number.isFinite(timestampMs) && timestampMs > 0 ? timestampMs : null,
    isAIControlled,
    focusedCarIdWords,
    playerCarIdWords,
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
  const accel = Math.round(gas * 255);
  const brakeVal = Math.round(brake * 255);
  const steer = Math.round(steerAngle * 127);
  const speed = speedKmh / 3.6;

  const currentLap = staleLaps ? 0 : resolveAcEvoLapSeconds(iCurrentTime);
  const lastLap = staleLaps ? 0 : resolveAcEvoLapSeconds(iLastTime);
  const bestLap = staleLaps ? 0 : resolveAcEvoLapSeconds(iBestTime);
  // Physics-rate distance (see integrateDistance) — fills the 60Hz current_km
  // gaps so distance-keyed charts advance once per ~100Hz frame, not per tick.
  const distanceTraveled = integrateDistance(cache.distanceState, physPacketId, speed, currentKm);

  const flagStatus = ACEVO_FLAG_NAMES[flagRaw] ?? "none";
  const pitStatus = resolveAcEvoPitStatus(isInPitBox, isInPitLane, carLocation);
  const isRaceOn = Number(status === ACEVO_STATUS.AC_LIVE);

  const acc: KunosExtendedData = {
    tireCompound: tyreCompound,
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
    airTempC: readFloatIfPresent(physicsBuf, PHYSICS.airTemp.offset),
    roadTempC: readFloatIfPresent(physicsBuf, PHYSICS.roadTemp.offset),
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
    suspensionDamage,
    // AC Evo reports is_valid_lap per-frame. Preserve the false state (previously
    // collapsed to null) so downstream track-limits detection can see the cut.
    // Only trust it while actually on track — in the pit lane/box the flag is
    // cleared for reasons unrelated to track limits.
    isValidLap: resolveAcEvoValidLap(isValidLap, isInPitLane, isInPitBox),
    acEvo: acEvoExt,
  };

  // Expose AC Evo-specific extras on the acc object for downstream use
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
    NormSuspensionTravelFL: normalizeAcEvoSuspensionTravel(suspFL),
    NormSuspensionTravelFR: normalizeAcEvoSuspensionTravel(suspFR),
    NormSuspensionTravelRL: normalizeAcEvoSuspensionTravel(suspRL),
    NormSuspensionTravelRR: normalizeAcEvoSuspensionTravel(suspRR),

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
    TireSurfaceTempInnerFL: positiveOrUndefined(innerFL),
    TireSurfaceTempInnerFR: positiveOrUndefined(innerFR),
    TireSurfaceTempInnerRL: positiveOrUndefined(innerRL),
    TireSurfaceTempInnerRR: positiveOrUndefined(innerRR),
    TireSurfaceTempMiddleFL: positiveOrUndefined(middleFL),
    TireSurfaceTempMiddleFR: positiveOrUndefined(middleFR),
    TireSurfaceTempMiddleRL: positiveOrUndefined(middleRL),
    TireSurfaceTempMiddleRR: positiveOrUndefined(middleRR),
    TireSurfaceTempOuterFL: positiveOrUndefined(outerFL),
    TireSurfaceTempOuterFR: positiveOrUndefined(outerFR),
    TireSurfaceTempOuterRL: positiveOrUndefined(outerRL),
    TireSurfaceTempOuterRR: positiveOrUndefined(outerRR),

    Boost: 0,
    Fuel: fuel,
    FuelCapacity: Number.isFinite(maxFuel) && maxFuel > 0 ? maxFuel : undefined,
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
