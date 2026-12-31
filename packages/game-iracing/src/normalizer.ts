import type { LapIndexPacket } from "@raceiq/shared/telemetry/lap-index";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import {
  createIRacingSourceDecoderState,
  type IRacingSourceDecoderState,
  type IRacingSourceFrame,
  type IRacingValue,
} from "@raceiq/capture-formats/iracing/source-frame";
import { iracingActorFromSessionInfo } from "./driver-attribution";
import { parseIRacingDrivers, type IRacingDriverSnapshot, parseIRacingFuelCapacity, parseIRacingSessionType } from "@raceiq/capture-formats/iracing/session-info";
import type { IRacingCompetitor } from "@raceiq/shared/telemetry/iracing";
import {
  startsAtIRacingSectorOrigin,
  warnInvalidIRacingSectorLayout,
} from "./sector-layout";
const KPA_TO_PSI = 0.1450377377;
export interface IRacingParserState {
  source: IRacingSourceDecoderState;
  sessionKey: string | null;
  rawLap: number | null;
  lapStartSessionTime: number;
  fuelCapacitySessionInfo: string | null;
  fuelCapacityL: number | undefined;
  sessionInfo: string | null;
  sessionTypeSessionInfo: string | null;
  sessionTypeSessionNum: number | null;
  sessionType: string;
  drivers: readonly IRacingDriverSnapshot[];
}

const invalidatedDriverSessions = new WeakMap<IRacingParserState, IRacingParserState["source"]["session"]>();

/** Cached SDK metadata remains display state until a genuine native session frame replaces it. */
export function invalidateIRacingDriverEvidence(state: IRacingParserState): void {
  invalidatedDriverSessions.set(state, state.source.session);
}

export function createIRacingParserState(): IRacingParserState {
  return {
    source: createIRacingSourceDecoderState(),
    sessionKey: null,
    rawLap: null,
    lapStartSessionTime: 0,
    fuelCapacitySessionInfo: null,
    fuelCapacityL: undefined,
    sessionInfo: null,
    sessionTypeSessionInfo: null,
    sessionTypeSessionNum: null,
    sessionType: "unknown",
    drivers: [],
  };
}

interface IRacingParserCheckpointV1 {
  format: "raceiq:iracing-parser";
  version: 1;
  state: IRacingParserState;
}

export function captureIRacingParserCheckpoint(state: IRacingParserState): Uint8Array {
  const source = state.source;
  const checkpoint: IRacingParserCheckpointV1 = {
    format: "raceiq:iracing-parser",
    version: 1,
    state: {
      sessionInfo: state.sessionInfo,
      sessionTypeSessionInfo: state.sessionTypeSessionInfo,
      sessionTypeSessionNum: state.sessionTypeSessionNum,
      sessionType: state.sessionType,
      drivers: state.drivers,
      sessionKey: state.sessionKey,
      rawLap: state.rawLap,
      lapStartSessionTime: state.lapStartSessionTime,
      fuelCapacitySessionInfo: state.fuelCapacitySessionInfo,
      fuelCapacityL: state.fuelCapacityL,
      source: {
        session: source.session ? { ...source.session,
          ...(source.session.sectorStarts ? { sectorStarts: source.session.sectorStarts.slice() } : {}) } : null,
        variables: source.variables.map((variable) => ({ ...variable })),
        values: Object.fromEntries(Object.entries(source.values).map(([key, value]) => [
          key, Array.isArray(value) ? value.slice() : value,
        ])),
        schemaVersion: source.schemaVersion,
        sessionInfo: source.sessionInfo,
        sessionInfoUpdate: source.sessionInfoUpdate,
      },
    },
  };
  return Buffer.from(JSON.stringify(checkpoint), "utf8");
}

export function restoreIRacingParserCheckpoint(bytes: Uint8Array): IRacingParserState {
  let checkpoint: IRacingParserCheckpointV1;
  try {
    checkpoint = JSON.parse(new TextDecoder().decode(bytes)) as IRacingParserCheckpointV1;
  } catch {
    throw new Error("Invalid or unsupported iRacing parser checkpoint");
  }
  const state = checkpoint?.state;
  const source = state?.source;
  const values = source?.values;
  const validValue = (value: unknown): boolean => typeof value === "number" ?
    Number.isFinite(value) : typeof value === "boolean" || typeof value === "string" ||
      (Array.isArray(value) && value.every((entry) =>
        typeof entry === "boolean" || (typeof entry === "number" && Number.isFinite(entry))));
  if (checkpoint?.format !== "raceiq:iracing-parser" || checkpoint.version !== 1 ||
      !state || typeof state !== "object" || Array.isArray(state) ||
      !source || typeof source !== "object" || Array.isArray(source) ||
      !Array.isArray(source.variables) || !values ||
      typeof values !== "object" || Array.isArray(values) ||
      !Object.entries(values).every(([key, value]) => typeof key === "string" && validValue(value)) ||
      !(state.sessionKey === null || typeof state.sessionKey === "string") ||
      !(state.rawLap === null || (Number.isInteger(state.rawLap) && Number.isFinite(state.rawLap))) ||
      !Number.isFinite(state.lapStartSessionTime) ||
      !(state.fuelCapacitySessionInfo === null || typeof state.fuelCapacitySessionInfo === "string") ||
      !(state.fuelCapacityL === undefined || Number.isFinite(state.fuelCapacityL)) ||
      !(source.session === null || (source.session !== undefined && typeof source.session === "object" &&
        !Array.isArray(source.session))) ||
      !(source.schemaVersion === undefined || source.schemaVersion === 2 || source.schemaVersion === 3) ||
      !(source.sessionInfo === undefined || typeof source.sessionInfo === "string") ||
      !(state.sessionInfo === undefined || state.sessionInfo === null || typeof state.sessionInfo === "string") ||
      !(state.drivers === undefined || Array.isArray(state.drivers)) ||
      !(source.sessionInfoUpdate === undefined || Number.isInteger(source.sessionInfoUpdate))) {
    throw new Error("Invalid or unsupported iRacing parser checkpoint");
  }
  for (const variable of source.variables) {
    if (!variable || typeof variable !== "object" || Array.isArray(variable) || typeof variable.name !== "string" ||
        ![1, 2, 3, 4, 5].includes(variable.type)) {
      throw new Error("Invalid or unsupported iRacing parser checkpoint");
    }
  }
  if (source.session !== null && source.session !== undefined) {
    const session = source.session;
    if (!["sessionId", "subSessionId", "sessionNum", "driverCarIdx", "trackId", "trackLengthM", "carId",
      "carClassId", "engineIdleRpm", "engineRedlineRpm", "engineCylinderCount"].every(
        (key) => Number.isFinite(session[key as keyof typeof session])) ||
        !["trackName", "carName", "carClassName"].every(
          (key) => typeof session[key as keyof typeof session] === "string") ||
        !(session.sectorStarts === undefined || (Array.isArray(session.sectorStarts) &&
          session.sectorStarts.every(Number.isFinite)))) {
      throw new Error("Invalid or unsupported iRacing parser checkpoint");
    }
  }
  const restored: IRacingParserState = {
    ...createIRacingParserState(),
    sessionInfo: state.sessionInfo ?? null,
    sessionTypeSessionInfo: state.sessionTypeSessionInfo ?? null,
    sessionTypeSessionNum: state.sessionTypeSessionNum ?? null,
    sessionType: state.sessionType ?? "unknown",
    drivers: state.drivers ?? [],
    sessionKey: state.sessionKey,
    rawLap: state.rawLap,
    lapStartSessionTime: state.lapStartSessionTime,
    fuelCapacitySessionInfo: state.fuelCapacitySessionInfo,
    fuelCapacityL: state.fuelCapacityL,
    source: {
      session: source.session,
      variables: source.variables.map((variable) => ({ ...variable })),
      values: Object.fromEntries(Object.entries(values).map(([key, value]) => [
        key, Array.isArray(value) ? value.slice() : value,
      ])),
      schemaVersion: source.schemaVersion,
      sessionInfo: source.sessionInfo,
      sessionInfoUpdate: source.sessionInfoUpdate,
    },
  };
  invalidateIRacingDriverEvidence(restored);
  return restored;
}

function scalar(
  values: Record<string, IRacingValue>,
  name: string,
  fallback = 0,
): number {
  const value = values[name];
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  return fallback;
}
function numberArray(values: Record<string, IRacingValue>, name: string): number[] | undefined {
  const value = values[name];
  if (!Array.isArray(value)) return undefined;
  const output = value.map((entry) => typeof entry === "number" && Number.isFinite(entry) ? entry : Number.NaN);
  return output.some(Number.isNaN) ? undefined : output;
}

function bool(values: Record<string, IRacingValue>, name: string): boolean {
  const value = values[name];
  return value === true || (typeof value === "number" && value !== 0);
}
const TRACK_LOCATIONS: Readonly<Record<number, IRacingCompetitor["trackLocationName"]>> = {
  [-1]: "not-in-world",
  0: "off-track",
  1: "pit-stall",
  2: "approaching-pits",
  3: "track",
};

const driverIndexValidity = new WeakMap<readonly IRacingDriverSnapshot[], boolean>();

function hasUniqueCarIndexes(drivers: readonly IRacingDriverSnapshot[]): boolean {
  let valid = driverIndexValidity.get(drivers);
  if (valid === undefined) {
    valid = drivers.length <= 64 && new Set(drivers.map((driver) => driver.carIndex)).size === drivers.length;
    driverIndexValidity.set(drivers, valid);
  }
  return valid;
}

function rawArray(values: Record<string, IRacingValue>, name: string): readonly IRacingValue[] | undefined {
  const value = values[name];
  return Array.isArray(value) ? value : undefined;
}

function finiteAt(array: readonly IRacingValue[], index: number): number | undefined {
  const value = array[index];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function buildCompetitors(
  values: Record<string, IRacingValue>,
  drivers: readonly IRacingDriverSnapshot[],
): readonly IRacingCompetitor[] {
  const positions = rawArray(values, "CarIdxPosition");
  const classPositions = rawArray(values, "CarIdxClassPosition");
  const laps = rawArray(values, "CarIdxLapCompleted");
  const pits = rawArray(values, "CarIdxOnPitRoad");
  const lastLaps = rawArray(values, "CarIdxLastLapTime");
  const bestLaps = rawArray(values, "CarIdxBestLapTime");
  const locations = rawArray(values, "CarIdxTrackSurface");
  if (!positions || !classPositions || !laps || !pits || !lastLaps || !bestLaps || !locations) return [];
  if (!hasUniqueCarIndexes(drivers)) return [];
  const rows: IRacingCompetitor[] = [];
  for (const driver of drivers) {
    if (driver.isSpectator || driver.carIsPaceCar || driver.carClassId === undefined || driver.userId === undefined || !driver.displayName || !driver.carClassShortName) continue;
    const i = driver.carIndex;
    const position = finiteAt(positions, i);
    const classPosition = finiteAt(classPositions, i);
    const lapsComplete = finiteAt(laps, i);
    const lastLap = finiteAt(lastLaps, i);
    const bestLap = finiteAt(bestLaps, i);
    const trackLocation = finiteAt(locations, i);
    const pit = pits[i];
    if (position === undefined || classPosition === undefined || lapsComplete === undefined || lastLap === undefined ||
        bestLap === undefined || trackLocation === undefined ||
        (typeof pit !== "boolean" && pit !== 0 && pit !== 1)) continue;
    const trackLocationName = TRACK_LOCATIONS[trackLocation];
    if (!trackLocationName) continue;
    const onPitRoad = pit === true || pit === 1;
    rows.push({
      ...driver,
      position,
      classPosition,
      lapsComplete,
      onPitRoad,
      lastLapTime: lastLap > 0 ? lastLap : Number.NaN,
      bestLapTime: bestLap > 0 ? bestLap : Number.NaN,
      trackLocation,
      driverId: String(driver.userId),
      driverName: driver.displayName,
      carClassIdString: String(driver.carClassId),
      carClassName: driver.carClassShortName,
      pitStatus: onPitRoad ? "in_pit" : "out",
      trackLocationName,
    });
  }
  return rows.sort((a, b) => a.carIndex - b.carIndex);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function input255(value: number): number {
  return Math.round(clamp(value, 0, 1) * 255);
}

/**
 * The shared dashboard retains Forza's canonical gear encoding (0 = reverse,
 * 11 = neutral). Translate iRacing's native -1/0 values at the source boundary.
 */
function canonicalGear(value: number): number {
  const nativeGear = Math.trunc(value);
  if (nativeGear < 0) return 0;
  if (nativeGear === 0) return 11;
  return nativeGear;
}

interface TireCarcassTemperature {
  left?: number;
  middle?: number;
  right?: number;
}

function tireCarcassTemperature(
  values: Record<string, IRacingValue>,
  corner: "LF" | "RF" | "LR" | "RR",
): TireCarcassTemperature {
  const raw = {
    left: scalar(values, `${corner}tempCL`, Number.NaN),
    middle: scalar(values, `${corner}tempCM`, Number.NaN),
    right: scalar(values, `${corner}tempCR`, Number.NaN),
  };
  const result: TireCarcassTemperature = {};
  for (const [band, value] of Object.entries(raw)) {
    if (Number.isFinite(value)) result[band as keyof typeof raw] = value;
  }
  return result;
}

/**
 * iRacing exposes tread remaining (1 = fresh, 0 = gone) at three bands.
 * RaceIQ's canonical TireWear fields use the inverse (0 = fresh, 1 = gone).
 */
function tireWear(
  values: Record<string, IRacingValue>,
  corner: "LF" | "RF" | "LR" | "RR",
): number {
  const remaining = [
    scalar(values, `${corner}wearL`, Number.NaN),
    scalar(values, `${corner}wearM`, Number.NaN),
    scalar(values, `${corner}wearR`, Number.NaN),
  ];
  if (remaining.some((value) => !Number.isFinite(value) || value < 0 || value > 1)) return Number.NaN;
  return 1 - Math.min(...remaining);
}

function coldPressurePsi(
  values: Record<string, IRacingValue>,
  corner: "LF" | "RF" | "LR" | "RR",
): number | undefined {
  const kpa = scalar(values, `${corner}coldPressure`, Number.NaN);
  return Number.isFinite(kpa) && kpa > 0 ? kpa * KPA_TO_PSI : undefined;
}

function normalizeSectorStarts(
  nativeStarts: readonly number[] | undefined,
): number[] {
  if (!nativeStarts) return [];
  const starts = [...nativeStarts].sort((a, b) => a - b);
  if (
    starts.length >= 2 &&
    startsAtIRacingSectorOrigin(starts[0]) &&
    starts.every(
      (value, index) =>
        Number.isFinite(value) &&
        value >= 0 &&
        value < 1 &&
        (index === 0 || value > starts[index - 1]),
    )
  ) {
    return starts;
  }
  if (starts.length > 0) warnInvalidIRacingSectorLayout(starts);
  return [];
}

function updateCurrentLapClock(
  state: IRacingParserState | null | undefined, sessionKey: string,
  rawLap: number, sessionTime: number, sdkCurrentLapTime: number,
): number {
  if (!state) return sdkCurrentLapTime;
  if (state.sessionKey !== sessionKey || state.rawLap === null) {
    state.sessionKey = sessionKey;
    state.rawLap = rawLap;
    state.lapStartSessionTime = sessionTime - sdkCurrentLapTime;
  } else if (state.rawLap !== rawLap) {
    // The physical lap transition precedes the SDK timer rollover.
    state.rawLap = rawLap;
    state.lapStartSessionTime = sessionTime;
  }
  return Math.max(0, sessionTime - state.lapStartSessionTime);
}

export function primeIRacingFrameState(
  frame: IRacingSourceFrame,
  state?: IRacingParserState | null,
): void {
  const { session, values } = frame;
  const rawLap = Math.max(0, Math.trunc(scalar(values, "Lap", 0)));
  const sessionTime = Math.max(0, scalar(values, "SessionTime", 0));
  const sdkCurrentLapTime = Math.max(0, scalar(values, "LapCurrentLapTime", 0));
  const sessionKey = `${session.subSessionId}:${session.sessionId}:${session.sessionNum}`;
  updateCurrentLapClock(state, sessionKey, rawLap, sessionTime, sdkCurrentLapTime);
}

function resolveFuelCapacity(frame: IRacingSourceFrame, state?: IRacingParserState | null): number | undefined {
  if (!("sessionInfo" in frame)) return undefined;
  if (!state) return parseIRacingFuelCapacity(frame.sessionInfo);
  if (state.fuelCapacitySessionInfo !== frame.sessionInfo) {
    state.fuelCapacitySessionInfo = frame.sessionInfo;
    state.fuelCapacityL = parseIRacingFuelCapacity(frame.sessionInfo);
  }
  return state.fuelCapacityL;
}

function resolveSessionType(frame: IRacingSourceFrame, state?: IRacingParserState | null): string {
  if (!("sessionInfo" in frame)) return state?.sessionType ?? "unknown";
  const { sessionNum } = frame.session;
  if (!state) return parseIRacingSessionType(frame.sessionInfo, sessionNum);
  if (state.sessionTypeSessionInfo !== frame.sessionInfo || state.sessionTypeSessionNum !== sessionNum) {
    state.sessionTypeSessionInfo = frame.sessionInfo;
    state.sessionTypeSessionNum = sessionNum;
    state.sessionType = parseIRacingSessionType(frame.sessionInfo, sessionNum);
  }
  return state.sessionType;
}

function resolveDrivers(frame: IRacingSourceFrame, state?: IRacingParserState | null): readonly IRacingDriverSnapshot[] {
  if (!("sessionInfo" in frame)) return state?.drivers ?? [];
  if (!state) return parseIRacingDrivers(frame.sessionInfo);
  if (state.sessionInfo !== frame.sessionInfo) {
    state.sessionInfo = frame.sessionInfo;
    state.drivers = parseIRacingDrivers(frame.sessionInfo);
  }
  return state.drivers;
}

/** Native driver evidence stays withheld until the frame after an invalidation carries a new source session. */
function isDriverEvidenceCurrent(state: IRacingParserState | null | undefined): boolean {
  const invalidatedSession = state ? invalidatedDriverSessions.get(state) : undefined;
  if (!state || invalidatedSession === undefined) return true;
  if (state.source.session === invalidatedSession) return false;
  invalidatedDriverSessions.delete(state);
  return true;
}

function nativeLapFraction(values: Record<string, IRacingValue>): number {
  const fraction = scalar(values, "LapDistPct", Number.NaN);
  return fraction >= 0 && fraction <= 1 ? fraction : Number.NaN;
}

export function normalizeIRacingFrame(
  frame: IRacingSourceFrame,
  state?: IRacingParserState | null,
): TelemetryPacket {
  const { session, values } = frame;

  const rawLap = Math.max(0, Math.trunc(scalar(values, "Lap", 0)));
  const nativeLapDistance = scalar(values, "LapDist", Number.NaN);
  const lapDistanceM = nativeLapDistance >= 0 ? nativeLapDistance : Number.NaN;
  const lapDistancePct = nativeLapFraction(values);
  const sessionTime = Math.max(0, scalar(values, "SessionTime", 0));
  const sdkCurrentLapTime = Math.max(
    0,
    scalar(values, "LapCurrentLapTime", 0),
  );
  const sdkLastLapTime = Math.max(0, scalar(values, "LapLastLapTime", 0));
  const sessionKey = `${session.subSessionId}:${session.sessionId}:${session.sessionNum}`;
  const driverEvidenceCurrent = isDriverEvidenceCurrent(state);
  const driverActor = driverEvidenceCurrent && "sessionInfo" in frame && typeof frame.sessionInfo === "string"
    ? iracingActorFromSessionInfo(
      frame.sessionInfo,
      sessionKey,
      sessionTime * 1000,
      `iracing-session:${sessionKey}`,
    )
    : null;
  const fuelCapacityL = resolveFuelCapacity(frame, state);
  const sessionType = resolveSessionType(frame, state);
  const drivers = resolveDrivers(frame, state);
  const competitors = buildCompetitors(values, drivers);
  const currentLapTime = updateCurrentLapClock(state, sessionKey, rawLap, sessionTime, sdkCurrentLapTime);
  const sectorStarts = normalizeSectorStarts(session.sectorStarts);
  const steeringAngle = scalar(values, "SteeringWheelAngle", 0);
  const steeringMax = Math.abs(scalar(values, "SteeringWheelAngleMax", 0));
  // Canonical Steer is negative-left/positive-right. Captured iRacing
  // controller angles use the opposite sign.
  const steer = steeringMax > 0
    ? Math.round(clamp(-steeringAngle / steeringMax, -1, 1) * 127)
    : 0;
  const trackLengthM = Math.max(0, session.trackLengthM);
  const distanceTraveled =
    trackLengthM > 0 ? rawLap * trackLengthM + lapDistanceM : lapDistanceM;
  const onTrack = bool(values, "IsOnTrack");
  const wetness = clamp(scalar(values, "TrackWetness", 0), 0, 7);
  const tireTemps = {
    LF: tireCarcassTemperature(values, "LF"),
    RF: tireCarcassTemperature(values, "RF"),
    LR: tireCarcassTemperature(values, "LR"),
    RR: tireCarcassTemperature(values, "RR"),
  };
  const pitTireTemperatureAvailable = Object.values(tireTemps).every(
    (temperature) => temperature.middle !== undefined,
  );
  const pitTireWearAvailable = (["LF", "RF", "LR", "RR"] as const).every(
    (corner) =>
      ["wearL", "wearM", "wearR"].every((band) =>
        Number.isFinite(scalar(values, `${corner}${band}`, Number.NaN)),
      ),
  );

  return {
    driverActor,
    gameId: "iracing",
    iracing: {
      sessionTick: Math.trunc(scalar(values, "SessionTick", 0)),
      sessionNum: session.sessionNum,
      subSessionId: session.subSessionId,
      sessionType,
      driverCarIdx: session.driverCarIdx,
      playerCarClassId: session.carClassId >= 0 ? String(session.carClassId) : undefined,
      trackLengthM,
      lapDistanceM,
      lapDistancePct,
      sdkCurrentLapTime,
      sessionFlags: Math.trunc(scalar(values, "SessionFlags", 0)),
      sessionState: Math.trunc(scalar(values, "SessionState", 0)),
      ...(typeof values.EngineWarnings === "number" ? { engineWarnings: values.EngineWarnings } : {}),
      ...(typeof values.PitRepairLeft === "number" ? { pitRepairLeft: values.PitRepairLeft } : {}),
      ...(typeof values.PitOptRepairLeft === "number" ? { pitOptRepairLeft: values.PitOptRepairLeft } : {}),
      sessionTimeRemain: scalar(values, "SessionTimeRemain", 0),
      carIdxPosition: numberArray(values, "CarIdxPosition"),
      carIdxClassPosition: numberArray(values, "CarIdxClassPosition"),
      competitors,
      competitorCarIndex: competitors.map((competitor) => competitor.carIndex),
      competitorDriverId: competitors.map((competitor) => competitor.driverId),
      competitorDriverName: competitors.map((competitor) => competitor.driverName),
      competitorCarClassIdString: competitors.map((competitor) => competitor.carClassIdString),
      competitorCarClassName: competitors.map((competitor) => competitor.carClassName),
      competitorPitStatus: competitors.map((competitor) => competitor.pitStatus),
      competitorTrackLocationName: competitors.map((competitor) => competitor.trackLocationName),
      competitorLapsComplete: competitors.map((competitor) => competitor.lapsComplete),
      competitorLastLapTime: competitors.map((competitor) => (Number.isFinite(competitor.lastLapTime) ? competitor.lastLapTime : 0)),
      competitorBestLapTime: competitors.map((competitor) => (Number.isFinite(competitor.bestLapTime) ? competitor.bestLapTime : 0)),
      sectorStarts,
      onPitRoad: bool(values, "OnPitRoad"),
      playerTrackSurface: Math.trunc(scalar(values, "PlayerTrackSurface", 0)),
      carLeftRight: Math.trunc(scalar(values, "CarLeftRight", 0)),
      carIdxLap: numberArray(values, "CarIdxLap"),
      carIdxBestLapTime: numberArray(values, "CarIdxBestLapTime"),
      ...(typeof values.PlayerCarMyIncidentCount === "number" ? { incidents: values.PlayerCarMyIncidentCount } : {}),
      trackWetness: Math.trunc(wetness),
      pitTireTemperatureAvailable,
      pitTireWearAvailable,
      carName: session.carName,
      carClassName: session.carClassName,
      trackName: session.trackName,
    },
    sessionUID: sessionKey,

    IsRaceOn: onTrack ? 1 : 0,
    TimestampMS: Math.round(sessionTime * 1000),

    EngineMaxRpm: session.engineRedlineRpm,
    EngineIdleRpm: session.engineIdleRpm,
    CurrentEngineRpm: scalar(values, "RPM", 0),

    // iRacing LatAccel is left-positive; RaceIQ's canonical lateral axis is
    // right-positive so felt G renders opposite the direction of the turn.
    AccelerationX: -scalar(values, "LatAccel", Number.NaN),
    AccelerationY: scalar(values, "VertAccel", Number.NaN),
    AccelerationZ: scalar(values, "LongAccel", Number.NaN),

    VelocityX: scalar(values, "VelocityX", 0),
    VelocityY: scalar(values, "VelocityY", 0),
    VelocityZ: scalar(values, "VelocityZ", 0),
    AngularVelocityX: scalar(values, "PitchRate", 0),
    // iRacing yaw rate increases through left turns; RaceIQ's turn-sign channels increase through right turns.
    AngularVelocityY: -scalar(values, "YawRate", 0),
    AngularVelocityZ: scalar(values, "RollRate", 0),

    // iRacing yaw already matches the canonical heading: forward is (sin yaw, cos yaw) in the canonical plan frame.
    Yaw: scalar(values, "Yaw", Number.NaN),
    Pitch: scalar(values, "Pitch", Number.NaN),
    Roll: scalar(values, "Roll", Number.NaN),

    NormSuspensionTravelFL: 0,
    NormSuspensionTravelFR: 0,
    NormSuspensionTravelRL: 0,
    NormSuspensionTravelRR: 0,

    TireSlipRatioFL: 0,
    TireSlipRatioFR: 0,
    TireSlipRatioRL: 0,
    TireSlipRatioRR: 0,
    WheelRotationSpeedFL: 0,
    WheelRotationSpeedFR: 0,
    WheelRotationSpeedRL: 0,
    WheelRotationSpeedRR: 0,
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

    // Legacy primary temperature uses one direct native band; canonical
    // semantics expose all three iRacing carcass bands independently.
    TireTempFL: tireTemps.LF.middle ?? 0,
    TireTempFR: tireTemps.RF.middle ?? 0,
    TireTempRL: tireTemps.LR.middle ?? 0,
    TireTempRR: tireTemps.RR.middle ?? 0,
    TireCarcassTempLeftFL: tireTemps.LF.left,
    TireCarcassTempLeftFR: tireTemps.RF.left,
    TireCarcassTempLeftRL: tireTemps.LR.left,
    TireCarcassTempLeftRR: tireTemps.RR.left,
    TireCarcassTempMiddleFL: tireTemps.LF.middle,
    TireCarcassTempMiddleFR: tireTemps.RF.middle,
    TireCarcassTempMiddleRL: tireTemps.LR.middle,
    TireCarcassTempMiddleRR: tireTemps.RR.middle,
    TireCarcassTempRightFL: tireTemps.LF.right,
    TireCarcassTempRightFR: tireTemps.RF.right,
    TireCarcassTempRightRL: tireTemps.LR.right,
    TireCarcassTempRightRR: tireTemps.RR.right,

    Boost: 0,
    Fuel: Math.max(0, scalar(values, "FuelLevel", 0)),
    ...(fuelCapacityL !== undefined ? { FuelCapacity: fuelCapacityL } : {}),
    DistanceTraveled: distanceTraveled,
    BestLap: Math.max(0, scalar(values, "LapBestLapTime", 0)),
    LastLap: sdkLastLapTime,
    CurrentLap: currentLapTime,
    CurrentRaceTime: sessionTime,

    // Preserve iRacing's displayed current-lap number. LapCompleted trails it
    // by one while the lap is in progress; adding one here mislabels results.
    LapNumber: rawLap,
    RacePosition: Math.max(0, Math.trunc(scalar(values, "PlayerCarPosition", 0))),

    Accel: input255(scalar(values, "Throttle", 0)),
    Brake: input255(scalar(values, "Brake", 0)),
    // SDK clutch is 1 when released; canonical inputs measure pedal depression.
    Clutch: input255(1 - scalar(values, "Clutch", 1)),
    HandBrake: 0,
    Gear: canonicalGear(scalar(values, "Gear", 0)),
    nativeInputs: { steering: scalar(values, "SteeringWheelAngle", NaN), steeringUnit: "rad", steeringPositive: "left", throttle: scalar(values, "Throttle", NaN), throttleUnit: "fraction", brake: scalar(values, "Brake", NaN), brakeUnit: "fraction" },
    Steer: steer,
    NormDrivingLine: 0,
    NormAIBrakeDiff: 0,

    TireWearFL: tireWear(values, "LF"),
    TireWearFR: tireWear(values, "RF"),
    TireWearRL: tireWear(values, "LR"),
    TireWearRR: tireWear(values, "RR"),

    SurfaceRumbleFL: 0,
    SurfaceRumbleFR: 0,
    SurfaceRumbleRL: 0,
    SurfaceRumbleRR: 0,
    TireSlipAngleFL: 0,
    TireSlipAngleFR: 0,
    TireSlipAngleRL: 0,
    TireSlipAngleRR: 0,
    TireCombinedSlipFL: 0,
    TireCombinedSlipFR: 0,
    TireCombinedSlipRL: 0,
    TireCombinedSlipRR: 0,

    SuspensionTravelMFL: scalar(values, "LFshockDefl", 0),
    SuspensionTravelMFR: scalar(values, "RFshockDefl", 0),
    SuspensionTravelMRL: scalar(values, "LRshockDefl", 0),
    SuspensionTravelMRR: scalar(values, "RRshockDefl", 0),

    carId: session.carId < 0 ? "" : String(session.carId),
    CarClass: Math.max(0, Math.trunc(session.carClassId)),
    CarPerformanceIndex: 0,
    DrivetrainType: 1,
    NumCylinders: Math.max(0, Math.trunc(session.engineCylinderCount)),

    // The public SDK row does not provide stable world coordinates. LapDist
    // and LapDistPct above are the authoritative track-position signals.
    PositionX: 0,
    PositionY: 0,
    PositionZ: 0,
    Speed: Math.max(0, scalar(values, "Speed", 0)),
    Power: 0,
    Torque: 0,
    trackId: session.trackId < 0 ? "" : String(session.trackId),

    TirePressureFrontLeft: coldPressurePsi(values, "LF"),
    TirePressureFrontRight: coldPressurePsi(values, "RF"),
    TirePressureRearLeft: coldPressurePsi(values, "LR"),
    TirePressureRearRight: coldPressurePsi(values, "RR"),
    TrackTemp: scalar(values, "TrackTemp", 0),
    AirTemp: scalar(values, "AirTemp", 0),
    // RaceIQ's canonical field is a numeric percentage. TrackWetness is a
    // categorical surface-state enum, so use iRacing's real precipitation
    // channel instead of pretending the category is a linear percentage.
    RainPercent: Math.round(clamp(scalar(values, "Precipitation", 0), 0, 1) * 100),
  };
}
export function projectIRacingLapIndex(frame: IRacingSourceFrame, state?: IRacingParserState | null): LapIndexPacket {
  const { session, values } = frame;
  const rawLap = Math.max(0, Math.trunc(scalar(values, "Lap", 0)));
  const sessionTime = Math.max(0, scalar(values, "SessionTime", 0));
  const sdkCurrentLapTime = Math.max(0, scalar(values, "LapCurrentLapTime", 0));
  const sessionKey = `${session.subSessionId}:${session.sessionId}:${session.sessionNum}`;
  const currentLapTime = updateCurrentLapClock(state, sessionKey, rawLap, sessionTime, sdkCurrentLapTime);
  const trackLengthM = Math.max(0, session.trackLengthM);
  const lapDistanceM = Math.max(0, scalar(values, "LapDist", 0));
  return {
    gameId: "iracing", sessionUID: sessionKey, IsRaceOn: bool(values, "IsOnTrack") ? 1 : 0,
    TimestampMS: Math.round(sessionTime * 1000),
    carId: session.carId < 0 ? "" : String(session.carId), trackId: session.trackId < 0 ? "" : String(session.trackId),
    CarPerformanceIndex: 0, CarClass: Math.max(0, Math.trunc(session.carClassId)),
    LapNumber: rawLap, CurrentLap: currentLapTime,
    LastLap: Math.max(0, scalar(values, "LapLastLapTime", 0)), BestLap: Math.max(0, scalar(values, "LapBestLapTime", 0)),
    DistanceTraveled: trackLengthM > 0 ? rawLap * trackLengthM + lapDistanceM : lapDistanceM,
    PositionX: 0, PositionZ: 0, Yaw: scalar(values, "Yaw", 0), Fuel: Math.max(0, scalar(values, "FuelLevel", 0)),
    TireWearFL: tireWear(values, "LF"), TireWearFR: tireWear(values, "RF"),
    TireWearRL: tireWear(values, "LR"), TireWearRR: tireWear(values, "RR"),
    RacePosition: Math.max(0, Math.trunc(scalar(values, "PlayerCarPosition", 0))),
    WheelOnRumbleStripFL: 0, WheelOnRumbleStripFR: 0, WheelOnRumbleStripRL: 0, WheelOnRumbleStripRR: 0,
    TrackTemp: scalar(values, "TrackTemp", 0), AirTemp: scalar(values, "AirTemp", 0),
    RainPercent: Math.round(clamp(scalar(values, "Precipitation", 0), 0, 1) * 100),
    iracing: {
      sessionType: parseIRacingSessionType("sessionInfo" in frame ? frame.sessionInfo : "", session.sessionNum),
      sessionTick: Math.trunc(scalar(values, "SessionTick", 0)), sessionNum: session.sessionNum, subSessionId: session.subSessionId,
      driverCarIdx: session.driverCarIdx, trackLengthM, lapDistanceM,
      lapDistancePct: clamp(scalar(values, "LapDistPct", 0), 0, 1), sdkCurrentLapTime,
      sectorStarts: normalizeSectorStarts(session.sectorStarts), onPitRoad: bool(values, "OnPitRoad"),
      playerTrackSurface: Math.trunc(scalar(values, "PlayerTrackSurface", 0)),
      ...(typeof values.PlayerCarMyIncidentCount === "number" ? { incidents: values.PlayerCarMyIncidentCount } : {}),
      trackWetness: Math.trunc(clamp(scalar(values, "TrackWetness", 0), 0, 7)),
      carName: session.carName, carClassName: session.carClassName, trackName: session.trackName,
    },
  };
}
