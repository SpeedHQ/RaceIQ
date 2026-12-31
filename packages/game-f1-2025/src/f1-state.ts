import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { F1CarSetup, F1CarTelemetry2Data, F1ExtendedData, F1GridEntry } from "@raceiq/shared/telemetry/f1-2025";
import type { NativeDriverActor } from "@raceiq/shared/driver-attribution";
import { F1_HEADER_SIZE, F1_PACKET_IDS, F1_SESSION_TYPES, type F1Header, type F1PacketFormat, isF1PacketFormat, F1_2026_PACKET_SIZES } from "@raceiq/capture-formats/f1-2025/f1-wire";
import { decode2026CarStatus, decode2026CarTelemetry, decode2026CarTelemetry2, decode2026Motion, decode2026Participants, decode2026Session } from "./f1-2026-decoders";
import {
  decodeF1CarDamage,
  decodeF1CarSetup,
  decodeF1CarStatus,
  decodeF1CarTelemetry,
  decodeF1FinalClassification,
  decodeF1LapData,
  decodeF1Motion,
  decodeF1MotionEx,
  decodeF1Participants,
  decodeF1Session,
  decodeF1Event,
  decodeF1SessionHistory,
  type F1CarDamageData,
  type F1CarStatusData,
  type F1CarTelemetryData,
  type F1DriverHistoryData,
  type F1FinalClassificationData,
  type F1LapData,
  type F1LapSectorData,
  type F1MotionData,
  type F1MotionExData,
  type F1ParticipantData,
  type F1SessionData,
  type F1SessionHistoryData,
  type F1EventData,
} from "./f1-packet-decoders";
import { f1ActorFromParticipant } from "@raceiq/game-f1-2025-metadata/driver-attribution";
const F1_FORMULA_NAMES: Readonly<Record<number, string>> = { 0: "F1", 1: "F2", 2: "F1 classic", 3: "F1 2025" };
const f1PitState = (status: number): "out" | "pit_lane" | "in_pit" => status === 1 ? "pit_lane" : status === 2 ? "in_pit" : "out";
const f1FlagStatus = (flag: number): "invalid" | "none" | "green" | "blue" | "yellow" | "red" =>
  ({ [-1]: "invalid", 0: "none", 1: "green", 2: "blue", 3: "yellow", 4: "red" } as const)[flag] ?? "invalid";
import { getF1CompoundName } from "@raceiq/game-f1-2025-metadata/racing/compounds";

/**
 * Stateful accumulator for F1 25's 2025 and 2026 UDP layouts.
 *
 * F1 splits telemetry across multiple packet types that arrive at different
 * rates. This accumulator orders decoded updates, maintains session caches,
 * and assembles one unified TelemetryPacket snapshot per game frame.
 */
interface F1ParserCheckpoint {
  format: "raceiq:f1-2025-parser";
  /** Version 1 has no `openFrame` and `lastFrame`: it was captured by a parser that emitted on every datagram. */
  version: 1 | 2;
  openFrame?: F1OpenFrame | null;
  lastFrame?: number;
  packetFormat?: F1PacketFormat;
  carTelemetry2?: F1CarTelemetry2Data | null;
  sessionUID: string;
  motion: F1MotionData | null;
  carTelemetry: F1CarTelemetryData | null;
  lapData: F1LapData | null;
  finalClassification: F1FinalClassificationData | null;
  carStatus: F1CarStatusData | null;
  carDamage: F1CarDamageData | null;
  carSetup: F1CarSetup | null;
  motionEx: F1MotionExData | null;
  session: F1SessionData | null;
  participants: F1ParticipantData[];
  driverHistory: [number, F1DriverHistoryData][];
  driverLapSectors: [number, [number, F1LapSectorData][]][];
  playerCarIndex: number;
  carStatusUpdatedAt?: number;
  sessionUpdatedAt?: number;
  seenStartLightsAt?: number;
  raceStartAt?: number;
  lastHeaderSessionTime?: number;
  sessionObservedAtSeconds?: number;
  participantsObservedAtSeconds?: number;
}

type F1FrameHeader = Pick<F1Header, "overallFrameIdentifier" | "sessionTime">;

interface F1OpenFrame extends F1FrameHeader {
  /** Bit per main packet type received for this frame. */
  seen: number;
}

const MAIN_PACKET_BITS: Readonly<Record<number, number>> = {
  [F1_PACKET_IDS.MOTION]: 1,
  [F1_PACKET_IDS.LAP_DATA]: 2,
  [F1_PACKET_IDS.CAR_TELEMETRY]: 4,
  [F1_PACKET_IDS.CAR_STATUS]: 8,
  [F1_PACKET_IDS.MOTION_EX]: 16,
};
const ALL_MAIN_PACKETS = 31;
/** A frame number that drops by less than this is a datagram overtaken on the network, not a restart. */
const LATE_FRAME_LIMIT = 8;

function validOpenFrame(value: unknown): boolean {
  if (value == null) return true;
  if (!hasFiniteFields(value, ["overallFrameIdentifier", "sessionTime", "seen"])) return false;
  const { overallFrameIdentifier, seen } = value as F1OpenFrame;
  return Number.isInteger(overallFrameIdentifier) && Number.isInteger(seen) && seen > 0 && seen < ALL_MAIN_PACKETS;
}

function hasFiniteFields(value: unknown, fields: string[], booleanFields: string[] = []): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return fields.every((field) => typeof record[field] === "number" && Number.isFinite(record[field])) && booleanFields.every((field) => typeof record[field] === "boolean");
}

/** Fields added after checkpoints were first written: absent is fine, present must be finite. */
function optionalFinite(value: unknown, fields: string[]): boolean {
  const record = value as Record<string, unknown>;
  return fields.every((field) => record[field] === undefined || (typeof record[field] === "number" && Number.isFinite(record[field])));
}

function sessionTimeLeftMs(session: F1SessionData | null | undefined): number | undefined {
  return session?.sessionTimeLeft === undefined ? undefined : session.sessionTimeLeft * 1000;
}

const F1_STATE_FIELDS: Record<string, string[]> = {
  motion: ["posX", "posY", "posZ", "velX", "velY", "velZ", "gForceX", "gForceY", "gForceZ", "yaw", "pitch", "roll"],
  session: [
    "trackId",
    "weather",
    "trackTemp",
    "airTemp",
    "sessionType",
    "totalLaps",
    "rainPercentage",
    "safetyCarStatus",
    "trackLength",
    "pitSpeedLimit",
    "formula",
    "sector2LapDistanceStart",
    "sector3LapDistanceStart",
    "pitStopWindowIdealLap",
    "pitStopWindowLatestLap",
  ],
  lapData: [
    "currentLapTime",
    "lastLapTime",
    "bestLapTime",
    "currentLapNum",
    "position",
    "totalDistance",
    "lapDistance",
    "sector",
    "sector1Time",
    "sector2Time",
    "currentLapInvalid",
    "penalties",
    "totalWarnings",
    "cornerCuttingWarnings",
    "driverStatus",
    "resultStatus",
    "pitLaneTimerActive",
    "pitLaneTimeInLaneInMS",
    "speedTrapFastestSpeed",
    "gridPosition",
  ],
  finalClassification: ["position", "gridPosition", "resultStatus", "resultReason", "bestLapTime", "numPitStops"],
  carTelemetry: [
    "speed",
    "throttle",
    "brake",
    "steer",
    "gear",
    "rpm",
    "clutch",
    "tyreTempFL",
    "tyreTempFR",
    "tyreTempRL",
    "tyreTempRR",
    "tyresInnerTempFL",
    "tyresInnerTempFR",
    "tyresInnerTempRL",
    "tyresInnerTempRR",
    "brakeTempFL",
    "brakeTempFR",
    "brakeTempRL",
    "brakeTempRR",
    "tyrePressureFL",
    "tyrePressureFR",
    "tyrePressureRL",
    "tyrePressureRR",
    "engineTemperature",
    "surfaceTypeFL",
    "surfaceTypeFR",
    "surfaceTypeRL",
    "surfaceTypeRR",
    "suggestedGear",
  ],
  carStatus: [
    "fuelRemaining",
    "fuelCapacity",
    "tyreCompound",
    "tyreVisualCompound",
    "tyreAge",
    "ersStore",
    "ersDeployMode",
    "ersDeployedThisLap",
    "ersHarvestedThisLap",
    "tractionControl",
    "antiLockBrakes",
    "fuelMix",
    "frontBrakeBias",
    "pitLimiterStatus",
    "fuelRemainingLaps",
    "maxRPM",
    "idleRPM",
    "maxGears",
    "drsActivationDistance",
    "actualTyreCompound",
    "vehicleFIAFlags",
    "enginePowerICE",
    "enginePowerMGUK",
  ],
  carDamage: [
    "tyreWearFL",
    "tyreWearFR",
    "tyreWearRL",
    "tyreWearRR",
    "tyresDamageFL",
    "tyresDamageFR",
    "tyresDamageRL",
    "tyresDamageRR",
    "brakesDamageFL",
    "brakesDamageFR",
    "brakesDamageRL",
    "brakesDamageRR",
    "tyreBlistersFL",
    "tyreBlistsFR",
    "tyreBlistersRL",
    "tyreBlistersRR",
    "frontLeftWingDamage",
    "frontRightWingDamage",
    "rearWingDamage",
    "floorDamage",
    "diffuserDamage",
    "sidepodDamage",
    "drsFault",
    "ersFault",
    "gearBoxDamage",
    "engineDamage",
    "engineMGUHWear",
    "engineESWear",
    "engineCEWear",
    "engineICEWear",
    "engineMGUKWear",
    "engineTCWear",
  ],
  carSetup: [
    "frontWing",
    "rearWing",
    "onThrottle",
    "offThrottle",
    "frontCamber",
    "rearCamber",
    "frontToe",
    "rearToe",
    "frontSuspension",
    "rearSuspension",
    "frontAntiRollBar",
    "rearAntiRollBar",
    "frontRideHeight",
    "rearRideHeight",
    "brakePressure",
    "brakeBias",
    "engineBraking",
    "rearLeftTyrePressure",
    "rearRightTyrePressure",
    "frontLeftTyrePressure",
    "frontRightTyrePressure",
    "fuelLoad",
  ],
  motionEx: [
    "suspensionPositionRL",
    "suspensionPositionRR",
    "suspensionPositionFL",
    "suspensionPositionFR",
    "suspensionVelocityRL",
    "suspensionVelocityRR",
    "suspensionVelocityFL",
    "suspensionVelocityFR",
    "wheelSpeedRL",
    "wheelSpeedRR",
    "wheelSpeedFL",
    "wheelSpeedFR",
    "wheelSlipRatioRL",
    "wheelSlipRatioRR",
    "wheelSlipRatioFL",
    "wheelSlipRatioFR",
    "wheelSlipAngleRL",
    "wheelSlipAngleRR",
    "wheelSlipAngleFL",
    "wheelSlipAngleFR",
    "wheelLatForceRL",
    "wheelLatForceRR",
    "wheelLatForceFL",
    "wheelLatForceFR",
    "wheelLongForceRL",
    "wheelLongForceRR",
    "wheelLongForceFL",
    "wheelLongForceFR",
    "wheelVertForceRL",
    "wheelVertForceRR",
    "wheelVertForceFL",
    "wheelVertForceFR",
    "heightOfCOGAboveGround",
    "localVelocityX",
    "localVelocityY",
    "localVelocityZ",
    "angularVelocityX",
    "angularVelocityY",
    "angularVelocityZ",
    "angularAccelerationX",
    "angularAccelerationY",
    "angularAccelerationZ",
    "frontWheelsAngle",
    "frontAeroHeight",
    "rearAeroHeight",
    "frontRollAngle",
    "rearRollAngle",
    "chassisYaw",
    "chassisPitch",
  ],
};
const F1_STATE_BOOLEAN_FIELDS: Record<string, string[]> = {
  carTelemetry: ["drs"],
  carStatus: ["drsAllowed"],
};

const F1_STATE_OPTIONAL_FIELDS: Record<string, string[]> = {
  session: ["sessionTimeLeft"],
};

function validLapDataCars(record: Record<string, unknown>): boolean {
  return (
    Array.isArray(record.allCars) && record.allCars.every((car) =>
      hasFiniteFields(car, ["currentLapTime", "lastLapTime", "bestLapTime", "position", "pitStatus", "numPitStops", "totalDistance"])
      && optionalFinite(car, ["deltaToCarInFront", "deltaToRaceLeader"]))
  );
}

function validCarStatusCars(record: Record<string, unknown>): boolean {
  return Array.isArray(record.allCars) && record.allCars.every((car) => hasFiniteFields(car, ["tyreCompound", "tyreVisualCompound", "tyreAge"]));
}

function validCarDamageEngineFlags(record: Record<string, unknown>): boolean {
  return (record.engineBlown === undefined || typeof record.engineBlown === "boolean")
    && (record.engineSeized === undefined || typeof record.engineSeized === "boolean");
}

function validSessionCollection(record: Record<string, unknown>): boolean {
  const samples = record.weatherForecastSamples;
  return samples === undefined || (
    Array.isArray(samples) && samples.every((sample) =>
      hasFiniteFields(sample, [
        "sessionType", "timeOffsetMinutes", "weather", "trackTemperature", "trackTemperatureChange",
        "airTemperature", "airTemperatureChange", "rainPercentage",
      ]))
  );
}

const F1_STATE_COLLECTION_CHECKS: Record<string, (record: Record<string, unknown>) => boolean> = {
  lapData: validLapDataCars,
  carStatus: validCarStatusCars,
  carDamage: validCarDamageEngineFlags,
  session: validSessionCollection,
};

function validF1StateObject(key: string, value: unknown): boolean {
  if (value === null) return true;
  const fields = F1_STATE_FIELDS[key];
  if (!fields || !hasFiniteFields(value, fields, F1_STATE_BOOLEAN_FIELDS[key] ?? [])) return false;
  const optional = F1_STATE_OPTIONAL_FIELDS[key];
  if (optional && !optionalFinite(value, optional)) return false;
  return F1_STATE_COLLECTION_CHECKS[key]?.(value as Record<string, unknown>) ?? true;
}

function validDriverHistory(value: unknown): boolean {
  return hasFiniteFields(value, ["bestS1", "bestS2", "bestS3", "lastS1", "lastS2", "lastS3", "bestLapTime"]);
}
const INVALID_CHECKPOINT = "Invalid or unsupported F1-2025 parser checkpoint";
const CHECKPOINT_TIMES = ["carStatusUpdatedAt", "sessionUpdatedAt", "seenStartLightsAt", "raceStartAt", "lastHeaderSessionTime", "sessionObservedAtSeconds", "participantsObservedAtSeconds"];
const CHECKPOINT_STATES = ["motion", "carTelemetry", "lapData", "finalClassification", "carStatus", "carDamage", "carSetup", "motionEx", "session"] as const;

function validCheckpointFrames({ format, version, openFrame, lastFrame, packetFormat, playerCarIndex }: F1ParserCheckpoint): boolean {
  return format === "raceiq:f1-2025-parser"
    && (version === 1 || version === 2)
    && validOpenFrame(openFrame)
    && (lastFrame === undefined || Number.isInteger(lastFrame))
    && (packetFormat === undefined || isF1PacketFormat(packetFormat))
    && Number.isInteger(playerCarIndex);
}

function validCarTelemetry2(value: unknown): boolean {
  return value == null || hasFiniteFields(
    value,
    ["activeAeroMode", "activeAeroActivationDistance", "overtakeActivationDistance"],
    ["activeAeroAvailable", "overtakeAvailable", "overtakeActive", "regulations2026", "drivingWrongWay"],
  );
}

/** Entries of a map keyed by an integer, as a checkpoint stores it. */
function validNumberedEntries(value: unknown, validEntry: (entry: unknown) => boolean): boolean {
  return Array.isArray(value) && value.every((entry) => Array.isArray(entry) && entry.length === 2 && Number.isInteger(entry[0]) && validEntry(entry[1]));
}

const validLapSectors = (value: unknown) => validNumberedEntries(value, (sector) => hasFiniteFields(sector, ["s1", "s2", "s3", "lapTime"]));

function validCheckpointDrivers({ participants, driverHistory, driverLapSectors }: F1ParserCheckpoint): boolean {
  return Array.isArray(participants)
    && participants.every((participant) => hasFiniteFields(participant, ["driverId", "teamId"]) && typeof participant.name === "string"
      && (participant.aiControlled === undefined || participant.aiControlled === 0 || participant.aiControlled === 1)
      && (participant.networkId === undefined || (Number.isInteger(participant.networkId) && participant.networkId >= 0 && participant.networkId <= 255)))
    && validNumberedEntries(driverHistory, validDriverHistory)
    && validNumberedEntries(driverLapSectors, validLapSectors);
}

function parseCheckpoint(bytes: Uint8Array): F1ParserCheckpoint {
  let checkpoint: F1ParserCheckpoint | null;
  try {
    checkpoint = JSON.parse(new TextDecoder().decode(bytes)) as F1ParserCheckpoint | null;
  } catch {
    throw new Error(INVALID_CHECKPOINT);
  }
  if (
    !checkpoint
    || !validCheckpointFrames(checkpoint)
    || !validCarTelemetry2(checkpoint.carTelemetry2)
    || !validCheckpointDrivers(checkpoint)
    || !optionalFinite(checkpoint, CHECKPOINT_TIMES)
  ) throw new Error(INVALID_CHECKPOINT);
  for (const key of CHECKPOINT_STATES) if (!validF1StateObject(key, checkpoint[key])) throw new Error(INVALID_CHECKPOINT);
  return checkpoint;
}

function parseCheckpointSessionUID(value: unknown): bigint {
  const sessionUID = typeof value === "string" && /^\d{1,20}$/.test(value) ? BigInt(value) : null;
  if (sessionUID === null || sessionUID > 0xffff_ffff_ffff_ffffn) throw new Error(INVALID_CHECKPOINT);
  return sessionUID;
}

export class F1StateAccumulator {
  private packetFormat: F1PacketFormat = 2025;
  private sessionUID: bigint = 0n;

  private motion: F1MotionData | null = null;
  private carTelemetry: F1CarTelemetryData | null = null;
  private carTelemetry2: F1CarTelemetry2Data | null = null;
  private lapData: F1LapData | null = null;
  private finalClassification: F1FinalClassificationData | null = null;
  private carStatus: F1CarStatusData | null = null;
  private carDamage: F1CarDamageData | null = null;
  private carSetup: F1CarSetup | null = null;
  private motionEx: F1MotionExData | null = null;
  private session: F1SessionData | null = null;
  private sessionObservedAtSeconds: number | null = null;
  private participants: F1ParticipantData[] = [];
  private participantsObservedAtSeconds: number | null = null;
  private driverHistory = new Map<number, F1DriverHistoryData>();
  private driverLapSectors = new Map<number, Map<number, F1LapSectorData>>();
  private playerCarIndex = 0;
  private carStatusUpdatedAt: number | undefined;
  private sessionUpdatedAt: number | undefined;
  private seenStartLightsAt: number | undefined;
  private raceStartAt: number | undefined;
  private lastHeaderSessionTime: number | undefined;
  private openFrame: F1OpenFrame | null = null;
  private lastFrame: number | undefined;

  invalidateDriverEvidence(): void {
    this.participantsObservedAtSeconds = null;
    this.sessionObservedAtSeconds = null;
  }

  reset(): void {
    this.packetFormat = 2025;
    this.sessionUID = 0n;
    this.motion = null;
    this.carTelemetry = null;
    this.carTelemetry2 = null;
    this.lapData = null;
    this.finalClassification = null;
    this.carStatus = null;
    this.carDamage = null;
    this.carSetup = null;
    this.motionEx = null;
    this.session = null;
    this.sessionObservedAtSeconds = null;
    this.participants = [];
    this.participantsObservedAtSeconds = null;
    this.driverHistory = new Map();
    this.driverLapSectors = new Map();
    this.playerCarIndex = 0;
    this.carStatusUpdatedAt = undefined;
    this.sessionUpdatedAt = undefined;
    this.seenStartLightsAt = undefined;
    this.raceStartAt = undefined;
    this.lastHeaderSessionTime = undefined;
    this.openFrame = null;
    this.lastFrame = undefined;
  }

  captureCheckpoint(): Uint8Array {
    const checkpoint: F1ParserCheckpoint = {
      format: "raceiq:f1-2025-parser",
      version: 2,
      openFrame: this.openFrame,
      lastFrame: this.lastFrame,
      packetFormat: this.packetFormat,
      carTelemetry2: this.carTelemetry2,
      sessionUID: this.sessionUID.toString(10),
      motion: this.motion,
      carTelemetry: this.carTelemetry,
      lapData: this.lapData,
      finalClassification: this.finalClassification,
      carStatus: this.carStatus,
      carDamage: this.carDamage,
      carSetup: this.carSetup,
      motionEx: this.motionEx,
      session: this.session,
      participants: this.participants.slice(),
      driverHistory: [...this.driverHistory],
      driverLapSectors: [...this.driverLapSectors].map(([driver, sectors]) => [driver, [...sectors]]),
      playerCarIndex: this.playerCarIndex,
      carStatusUpdatedAt: this.carStatusUpdatedAt,
      sessionUpdatedAt: this.sessionUpdatedAt,
      seenStartLightsAt: this.seenStartLightsAt,
      raceStartAt: this.raceStartAt,
      lastHeaderSessionTime: this.lastHeaderSessionTime,
      sessionObservedAtSeconds: this.sessionObservedAtSeconds ?? undefined,
      participantsObservedAtSeconds: this.participantsObservedAtSeconds ?? undefined,
    };
    // JSON numbers support -0, but stringify normally discards its sign.
    const json = JSON as typeof JSON & { rawJSON(text: string): unknown };
    return Buffer.from(
      json.stringify(checkpoint, (_key, value) => (typeof value === "number" && Object.is(value, -0) ? json.rawJSON("-0") : value)),
      "utf8",
    );
  }

  /** Restored state is no proof of who drives until the game sends its session and participants again. */
  restoreCheckpoint(bytes: Uint8Array): void {
    this.resumeCheckpoint(bytes);
    this.invalidateDriverEvidence();
  }

  /** Continues the recording the checkpoint was taken from, so driver evidence keeps its original times and still expires. */
  resumeCheckpoint(bytes: Uint8Array): void {
    const checkpoint = parseCheckpoint(bytes);
    const sessionUID = parseCheckpointSessionUID(checkpoint.sessionUID);
    this.sessionUID = sessionUID;
    this.packetFormat = checkpoint.packetFormat ?? 2025;
    this.carTelemetry2 = checkpoint.carTelemetry2 ?? null;
    this.motion = checkpoint.motion; this.carTelemetry = checkpoint.carTelemetry; this.lapData = checkpoint.lapData;
    this.finalClassification = checkpoint.finalClassification; this.carStatus = checkpoint.carStatus;
    this.carDamage = checkpoint.carDamage; this.carSetup = checkpoint.carSetup; this.motionEx = checkpoint.motionEx;
    // Checkpoints from before driver ownership was recorded hold a boolean here.
    const isSpectating: unknown = checkpoint.session?.isSpectating;
    this.session = checkpoint.session && typeof isSpectating === "boolean" ? { ...checkpoint.session, isSpectating: Number(isSpectating) } : checkpoint.session;
    this.participants = checkpoint.participants.slice();
    this.sessionObservedAtSeconds = checkpoint.sessionObservedAtSeconds ?? null;
    this.participantsObservedAtSeconds = checkpoint.participantsObservedAtSeconds ?? null;
    this.driverHistory = new Map(checkpoint.driverHistory);
    this.driverLapSectors = new Map(checkpoint.driverLapSectors.map(([driver, sectors]) => [driver, new Map(sectors)]));
    this.playerCarIndex = checkpoint.playerCarIndex;
    this.carStatusUpdatedAt = checkpoint.carStatusUpdatedAt;
    this.sessionUpdatedAt = checkpoint.sessionUpdatedAt;
    this.seenStartLightsAt = checkpoint.seenStartLightsAt;
    this.raceStartAt = checkpoint.raceStartAt;
    this.lastHeaderSessionTime = checkpoint.lastHeaderSessionTime;
    this.openFrame = checkpoint.openFrame ?? null;
    this.lastFrame = checkpoint.lastFrame;
  }

  /**
   * Feed a parsed F1 packet into the accumulator.
   * Returns the snapshot of a game frame on the datagram that ends it: the last of its main packets, or the
   * first datagram of another frame when a main packet got lost.
   */
  feed(header: F1Header, buf: Buffer): TelemetryPacket | null {
    return this.advance(header, buf, true);
  }

  primeParserState(header: F1Header, buf: Buffer): void {
    this.advance(header, buf, false);
  }

  /** What the frame still being received looks like so far. */
  openFrameSnapshot(): TelemetryPacket | null {
    return this.openFrame && this.snapshot(this.openFrame);
  }

  private advance(header: F1Header, buf: Buffer, emit: boolean): TelemetryPacket | null {
    if (!isF1PacketFormat(header.packetFormat)) return null;
    const format: F1PacketFormat = header.packetFormat;
    if (format === 2026 && (header.playerCarIndex >= 24 || header.packetVersion !== 1 || F1_2026_PACKET_SIZES[header.packetId] !== buf.length)) return null;
    this.followSession(header, format);

    const mainBit = MAIN_PACKET_BITS[header.packetId] ?? 0;
    const late = this.isLate(header.overallFrameIdentifier);
    if (late && mainBit) return null;
    if (header.packetId === F1_PACKET_IDS.FINAL_CLASSIFICATION) return this.classify(header, format, buf, emit, late);

    const closed = late ? null : this.closeOtherFrame(header, emit);
    if (!late) this.followSessionTime(header.sessionTime);
    this.applyState(header, format, buf);
    return mainBit === 0 ? closed : this.receiveMainPacket(header, mainBit, emit) ?? closed;
  }

  private followSession(header: F1Header, format: F1PacketFormat): void {
    const sessionUID = header.sessionUID === 0n ? this.sessionUID : header.sessionUID;
    if (sessionUID !== this.sessionUID || format !== this.packetFormat || header.playerCarIndex !== this.playerCarIndex) {
      this.reset();
      this.sessionUID = sessionUID;
      this.packetFormat = format;
    }
    this.playerCarIndex = header.playerCarIndex;
  }

  /** A final classification ends the open frame at once, because the game can stop sending after it. */
  private classify(header: F1Header, format: F1PacketFormat, buf: Buffer, emit: boolean, late: boolean): TelemetryPacket | null {
    this.applyState(header, format, buf);
    const ended = this.openFrame ?? (late ? { overallFrameIdentifier: this.lastFrame!, sessionTime: this.lastHeaderSessionTime! } : header);
    const snapshot = emit ? this.snapshot(ended) : null;
    this.endFrame(ended.overallFrameIdentifier);
    if (!late) this.followSessionTime(header.sessionTime);
    return snapshot;
  }

  /** The snapshot of the open frame when the datagram is of another one. */
  private closeOtherFrame(header: F1Header, emit: boolean): TelemetryPacket | null {
    const open = this.openFrame;
    if (!open || open.overallFrameIdentifier === header.overallFrameIdentifier) return null;
    const snapshot = emit ? this.snapshot(open) : null;
    this.endFrame(open.overallFrameIdentifier);
    return snapshot;
  }

  /** The frame's snapshot when this was the last of its main packets. */
  private receiveMainPacket(header: F1Header, mainBit: number, emit: boolean): TelemetryPacket | null {
    const open = this.openFrame ??= { overallFrameIdentifier: header.overallFrameIdentifier, sessionTime: header.sessionTime, seen: 0 };
    open.seen |= mainBit;
    if (open.seen !== ALL_MAIN_PACKETS) return null;
    const snapshot = emit ? this.snapshot(open) : null;
    this.endFrame(open.overallFrameIdentifier);
    return snapshot;
  }

  private isLate(frame: number): boolean {
    if (this.openFrame?.overallFrameIdentifier === frame) return false;
    const newest = this.openFrame?.overallFrameIdentifier ?? this.lastFrame;
    return newest !== undefined && frame <= newest && newest - frame < LATE_FRAME_LIMIT;
  }

  private endFrame(frame: number): void {
    this.lastFrame = frame;
    this.openFrame = null;
  }

  private followSessionTime(sessionTime: number): void {
    if (this.lastHeaderSessionTime !== undefined && sessionTime < this.lastHeaderSessionTime) {
      this.seenStartLightsAt = undefined;
      this.raceStartAt = undefined;
    }
    this.lastHeaderSessionTime = sessionTime;
  }

  private snapshot(header: F1FrameHeader): TelemetryPacket | null {
    if (!this.motion || !this.carTelemetry || !this.lapData || !this.session) return null;
    return this.buildPacket({ packetFormat: this.packetFormat, overallFrameIdentifier: header.overallFrameIdentifier, sessionTime: header.sessionTime });
  }

  private applyState(header: F1Header, format: F1PacketFormat, buf: Buffer): void {
    const data = buf.subarray(F1_HEADER_SIZE);
    switch (header.packetId) {
      case F1_PACKET_IDS.MOTION:
        this.motion = format === 2026 ? decode2026Motion(data, this.playerCarIndex) : (decodeF1Motion(data, this.playerCarIndex) ?? this.motion);
        break;
      case F1_PACKET_IDS.SESSION: {
        const session = format === 2026 ? decode2026Session(data) : decodeF1Session(data);
        this.sessionObservedAtSeconds = session && header.packetVersion === 1 && header.gameYear === 25 &&
          Number.isFinite(header.sessionTime) ? header.sessionTime : null;
        if (session) {
          this.session = session;
          this.sessionUpdatedAt = header.sessionTime;
        }
        break;
      }
      case F1_PACKET_IDS.LAP_DATA:
        this.lapData = decodeF1LapData(data, this.playerCarIndex, format === 2026 ? 24 : 22) ?? this.lapData;
        break;
      case F1_PACKET_IDS.PARTICIPANTS:
        this.participants = format === 2026 ? decode2026Participants(data) : decodeF1Participants(data);
        this.participantsObservedAtSeconds = header.packetVersion === 1 && header.gameYear === 25 &&
          Number.isFinite(header.sessionTime) ? header.sessionTime : null;
        break;
      case F1_PACKET_IDS.CAR_SETUP:
        this.carSetup = decodeF1CarSetup(data, this.playerCarIndex) ?? this.carSetup;
        break;
      case F1_PACKET_IDS.CAR_TELEMETRY:
        this.carTelemetry = format === 2026 ? decode2026CarTelemetry(data, this.playerCarIndex) : (decodeF1CarTelemetry(data, this.playerCarIndex) ?? this.carTelemetry);
        break;
      case F1_PACKET_IDS.CAR_STATUS: {
        const carStatus = format === 2026 ? decode2026CarStatus(data, this.playerCarIndex) : decodeF1CarStatus(data, this.playerCarIndex);
        if (carStatus) {
          this.carStatus = carStatus;
          this.carStatusUpdatedAt = header.sessionTime;
        }
        break;
      }
      case F1_PACKET_IDS.CAR_TELEMETRY_2:
        if (format === 2026) this.carTelemetry2 = decode2026CarTelemetry2(data, this.playerCarIndex);
        break;
      case F1_PACKET_IDS.EVENT: {
        const event = decodeF1Event(data);
        if (event) this.applyEvent(event, header.sessionTime);
        break;
      }
      case F1_PACKET_IDS.FINAL_CLASSIFICATION:
        this.finalClassification = decodeF1FinalClassification(data, this.playerCarIndex) ?? this.finalClassification;
        break;
      case F1_PACKET_IDS.CAR_DAMAGE:
        this.carDamage = decodeF1CarDamage(data, this.playerCarIndex) ?? this.carDamage;
        break;
      case F1_PACKET_IDS.SESSION_HISTORY: {
        const history = decodeF1SessionHistory(data);
        if (history) this.applySessionHistory(history);
        break;
      }
      case F1_PACKET_IDS.MOTION_EX:
        this.motionEx = decodeF1MotionEx(data);
        break;
    }
  }

  private applyEvent(event: F1EventData, sessionTime: number): void {
    if (event.code === "SSTA") {
      this.seenStartLightsAt = undefined;
      this.raceStartAt = undefined;
    } else if (event.code === "STLG") {
      this.seenStartLightsAt = event.numLights && event.numLights > 0 ? sessionTime : undefined;
    } else if (event.code === "LGOT" && this.seenStartLightsAt !== undefined && sessionTime >= this.seenStartLightsAt) {
      this.raceStartAt = sessionTime;
      this.seenStartLightsAt = undefined;
    }
  }

  private applySessionHistory(decoded: F1SessionHistoryData): void {
    let lapSectorMap = this.driverLapSectors.get(decoded.carIndex);
    if (!lapSectorMap) {
      lapSectorMap = new Map();
      this.driverLapSectors.set(decoded.carIndex, lapSectorMap);
    }

    for (const { lapNumber, sectors } of decoded.lapSectors) {
      const existing = lapSectorMap.get(lapNumber);
      const completeness = (sectors.s1 > 0 ? 1 : 0) + (sectors.s2 > 0 ? 1 : 0) + (sectors.s3 > 0 ? 1 : 0) + (sectors.lapTime > 0 ? 1 : 0);
      const existingCompleteness = existing ? (existing.s1 > 0 ? 1 : 0) + (existing.s2 > 0 ? 1 : 0) + (existing.s3 > 0 ? 1 : 0) + (existing.lapTime > 0 ? 1 : 0) : -1;
      if (completeness > existingCompleteness) {
        lapSectorMap.set(lapNumber, sectors);
      }
    }

    this.driverHistory.set(decoded.carIndex, decoded.history);
  }

  private buildPacket(header: F1FrameHeader & Pick<F1Header, "packetFormat">): TelemetryPacket {
    const m = this.motion!;
    const ct = this.carTelemetry!;
    const ld = this.lapData!;
    const cs = this.carStatus;
    const cd = this.carDamage;
    const mx = this.motionEx;
    const sess = this.session;

    const trackId = sess?.trackId == null || sess.trackId < 0 ? "" : String(sess.trackId);
    const player = this.participants[this.playerCarIndex];
    const carId = player == null || player.teamId < 0 ? "" : String(player.teamId);

    // Build grid data
    const grid: F1GridEntry[] = [];
    if (ld.allCars.length > 0 && this.participants.length > 0) {
      for (let i = 0; i < ld.allCars.length && i < this.participants.length; i++) {
        const car = ld.allCars[i];
        const participant = this.participants[i];
        const csEntry = cs?.allCars[i];
        const history = this.driverHistory.get(i);
        const motion = m.allCars[i];
        const formulaClassId = String(sess?.formula ?? 0);
        const formulaClassName = F1_FORMULA_NAMES[sess?.formula ?? 0] ?? `formula-${formulaClassId}`;

        grid.push({
          position: car.position,
          driverId: participant.driverId,
          teamId: participant.teamId,
          name: participant.name,
          carIndex: i,
          classId: formulaClassId,
          className: formulaClassName,
          classPosition: car.position,
          isPlayer: i === this.playerCarIndex,
          connected: car.resultStatus === 2 || car.resultStatus === 3,
          currentLapNum: car.currentLapNum,
          completedLapNumber: history?.lastLapNumber ?? Math.max(0, car.currentLapNum - 1),
          completionSourceSequence: header.overallFrameIdentifier,
          lapValidBitFlags: history?.lastLapValidBitFlags ?? 0,
          lastLapValid: history ? (history.lastLapValidBitFlags & 1) !== 0 : undefined,
          currentLapTime: car.currentLapTime,
          lapDistance: car.lapDistance,
          lastLapTime: car.lastLapTime,
          bestLapTime: history?.bestLapTime ?? car.bestLapTime,
          gapToLeader: car.deltaToRaceLeader,
          gapToCarAhead: car.deltaToCarInFront,
          pitStatus: car.pitStatus,
          pitState: f1PitState(car.pitStatus),
          numPitStops: car.numPitStops,
          tyreCompound: csEntry ? getF1CompoundName(csEntry.tyreVisualCompound) : "unknown",
          tyreAge: csEntry?.tyreAge ?? 0,
          penalties: 0,
          bestS1: history?.bestS1 ?? 0,
          bestS2: history?.bestS2 ?? 0,
          bestS3: history?.bestS3 ?? 0,
          lastS1: history?.lastS1 ?? 0,
          lastS2: history?.lastS2 ?? 0,
          lastS3: history?.lastS3 ?? 0,
          ...(motion ? { posX: motion.posX, posY: motion.posY, posZ: motion.posZ, velX: motion.velX, velY: motion.velY, velZ: motion.velZ, yaw: motion.yaw, speed: Math.hypot(motion.velX, motion.velY, motion.velZ) } : {}),
        });
      }


    }
    const playerCar = ld.allCars[this.playerCarIndex];
    const playerFormulaClassId = String(sess?.formula ?? 0);
    const playerCurrentLapValid = ld.currentLapInvalid === 0;
    const playerPitStatus = playerCar ? f1PitState(playerCar.pitStatus) : undefined;
    const vehicleFIAFlags = cs?.vehicleFIAFlags ?? -1;
    const flagStatus = f1FlagStatus(vehicleFIAFlags);
    const weatherType = String(sess?.weather ?? 0);
    const f1: F1ExtendedData = {
      ...(header.packetFormat === 2026 ? { packetFormat: 2026 as const } : {}),
      ...(this.carTelemetry2 ? { carTelemetry2: { ...this.carTelemetry2 } } : {}),
      drsAllowed: cs?.drsAllowed ?? false,
      drsActivated: ct.drs,
      drsZoneApproaching: false, // TODO: from motion extra data
      ...(cs
        ? {
            ersStoreEnergy: cs.ersStore,
            ersDeployMode: cs.ersDeployMode,
            ersDeployedThisLap: cs.ersDeployedThisLap,
            ersHarvestedThisLap: cs.ersHarvestedThisLap,
          }
        : {}),
      ...(cs?.ersHarvestLimitPerLap === undefined ? {} : { ersHarvestLimitPerLap: cs.ersHarvestLimitPerLap }),
      isSpectating: (sess?.isSpectating ?? 0) !== 0,
      playerCarIndex: this.playerCarIndex,
      playerFormulaClassId,
      playerCurrentLapValid,
      playerPitStatus,
      flagStatus,
      weatherType,
      tyreCompound: cs ? getF1CompoundName(cs.tyreVisualCompound) : "unknown",
      tyreVisualCompound: cs?.tyreVisualCompound ?? 0,
      tyreAge: cs?.tyreAge ?? 0,
      weather: sess?.weather ?? 0,
      trackTemperature: sess?.trackTemp ?? 0,
      airTemperature: sess?.airTemp ?? 0,
      rainPercentage: sess?.rainPercentage ?? 0,
      sessionType: F1_SESSION_TYPES[sess?.sessionType ?? 0] ?? "unknown",
      weekendLinkIdentifier: sess?.weekendLinkIdentifier,
      totalLaps: sess?.totalLaps ?? 0,
      currentSector: ld.sector,
      sector1Time: ld.sector1Time,
      sector2Time: ld.sector2Time,
      lastS1: this.driverHistory.get(this.playerCarIndex)?.lastS1 ?? 0,
      lastS2: this.driverHistory.get(this.playerCarIndex)?.lastS2 ?? 0,
      lastS3: this.driverHistory.get(this.playerCarIndex)?.lastS3 ?? 0,
      // Per-lap completed sector times from SessionHistory, keyed by lap
      // number (1-indexed). Let downstream code look up the authoritative
      // split for a specific lap rather than the fragile "last" pointer.
      lapSectors: Object.fromEntries(this.driverLapSectors.get(this.playerCarIndex) ?? []),
      brakeTempFL: ct.brakeTempFL,
      brakeTempFR: ct.brakeTempFR,
      brakeTempRL: ct.brakeTempRL,
      brakeTempRR: ct.brakeTempRR,
      tyrePressureFL: ct.tyrePressureFL,
      tyrePressureFR: ct.tyrePressureFR,
      tyrePressureRL: ct.tyrePressureRL,
      tyrePressureRR: ct.tyrePressureRR,
      frontLeftWingDamage: cd?.frontLeftWingDamage ?? 0,
      frontRightWingDamage: cd?.frontRightWingDamage ?? 0,
      rearWingDamage: cd?.rearWingDamage ?? 0,
      floorDamage: cd?.floorDamage ?? 0,
      diffuserDamage: cd?.diffuserDamage ?? 0,
      sidepodDamage: cd?.sidepodDamage ?? 0,
      // Extended CarStatus fields
      tractionControl: cs?.tractionControl,
      antiLockBrakes: cs?.antiLockBrakes,
      fuelMix: cs?.fuelMix,
      frontBrakeBias: cs?.frontBrakeBias,
      pitLimiterStatus: cs?.pitLimiterStatus,
      fuelRemainingLaps: cs?.fuelRemainingLaps,
      drsActivationDistance: cs?.drsActivationDistance,
      actualTyreCompound: cs?.actualTyreCompound,
      vehicleFIAFlags: cs?.vehicleFIAFlags,
      vehicleFIAFlagsUpdatedAt: this.carStatusUpdatedAt,
      enginePowerICE: cs?.enginePowerICE,
      enginePowerMGUK: cs?.enginePowerMGUK,
      // Extended CarDamage fields
      tyresDamageFL: cd?.tyresDamageFL,
      tyresDamageFR: cd?.tyresDamageFR,
      tyresDamageRL: cd?.tyresDamageRL,
      tyresDamageRR: cd?.tyresDamageRR,
      brakesDamageFL: cd?.brakesDamageFL,
      brakesDamageFR: cd?.brakesDamageFR,
      brakesDamageRL: cd?.brakesDamageRL,
      brakesDamageRR: cd?.brakesDamageRR,
      tyreBlistersFL: cd?.tyreBlistersFL,
      tyreBlistsFR: cd?.tyreBlistsFR,
      tyreBlistersRL: cd?.tyreBlistersRL,
      tyreBlistersRR: cd?.tyreBlistersRR,
      drsFault: cd?.drsFault,
      ersFault: cd?.ersFault,
      gearBoxDamage: cd?.gearBoxDamage,
      engineDamage: cd?.engineDamage,
      engineMGUHWear: cd?.engineMGUHWear,
      engineESWear: cd?.engineESWear,
      engineCEWear: cd?.engineCEWear,
      engineICEWear: cd?.engineICEWear,
      engineMGUKWear: cd?.engineMGUKWear,
      engineTCWear: cd?.engineTCWear,
      engineBlown: cd?.engineBlown,
      engineSeized: cd?.engineSeized,
      // Extended CarTelemetry fields
      tyresInnerTempFL: ct.tyresInnerTempFL,
      tyresInnerTempFR: ct.tyresInnerTempFR,
      tyresInnerTempRL: ct.tyresInnerTempRL,
      tyresInnerTempRR: ct.tyresInnerTempRR,
      engineTemperature: ct.engineTemperature,
      surfaceTypeFL: ct.surfaceTypeFL,
      surfaceTypeFR: ct.surfaceTypeFR,
      surfaceTypeRL: ct.surfaceTypeRL,
      surfaceTypeRR: ct.surfaceTypeRR,
      suggestedGear: ct.suggestedGear,
      // Extended LapData fields
      currentLapInvalid: ld.currentLapInvalid,
      penalties: ld.penalties,
      totalWarnings: ld.totalWarnings,
      cornerCuttingWarnings: ld.cornerCuttingWarnings,
      resultStatus: this.finalClassification?.resultStatus ?? ld.resultStatus,
      resultReason: this.finalClassification?.resultReason,
      resultSource: this.finalClassification ? "final-classification" : "lap-data",
      driverStatus: ld.driverStatus,
      pitLaneTimerActive: ld.pitLaneTimerActive,
      pitLaneTimeInLaneInMS: ld.pitLaneTimeInLaneInMS,
      speedTrapFastestSpeed: ld.speedTrapFastestSpeed,
      gridPosition: this.finalClassification?.gridPosition ?? ld.gridPosition,
      // Extended Session fields
      safetyCarStatus: sess?.safetyCarStatus,
      safetyCarStatusUpdatedAt: this.sessionUpdatedAt,
      raceStartAt: this.raceStartAt,
      trackLength: sess?.trackLength,
      pitSpeedLimit: sess?.pitSpeedLimit,
      formula: sess?.formula,
      sector2LapDistanceStart: sess?.sector2LapDistanceStart,
      sector3LapDistanceStart: sess?.sector3LapDistanceStart,
      pitStopWindowIdealLap: sess?.pitStopWindowIdealLap,
      pitStopWindowLatestLap: sess?.pitStopWindowLatestLap,
      weatherForecastSamples: sess?.weatherForecastSamples,
      sessionTimeLeftMs: sessionTimeLeftMs(sess),
      grid,
      setup: this.carSetup ?? undefined,
      motionEx: mx
        ? {
            wheelSlipAngleFL: mx.wheelSlipAngleFL,
            wheelSlipAngleFR: mx.wheelSlipAngleFR,
            wheelSlipAngleRL: mx.wheelSlipAngleRL,
            wheelSlipAngleRR: mx.wheelSlipAngleRR,
            wheelLatForceFL: mx.wheelLatForceFL,
            wheelLatForceFR: mx.wheelLatForceFR,
            wheelLatForceRL: mx.wheelLatForceRL,
            wheelLatForceRR: mx.wheelLatForceRR,
            wheelLongForceFL: mx.wheelLongForceFL,
            wheelLongForceFR: mx.wheelLongForceFR,
            wheelLongForceRL: mx.wheelLongForceRL,
            wheelLongForceRR: mx.wheelLongForceRR,
            wheelVertForceFL: mx.wheelVertForceFL,
            wheelVertForceFR: mx.wheelVertForceFR,
            wheelVertForceRL: mx.wheelVertForceRL,
            wheelVertForceRR: mx.wheelVertForceRR,
            frontWheelsAngle: mx.frontWheelsAngle,
            frontAeroHeight: mx.frontAeroHeight,
            rearAeroHeight: mx.rearAeroHeight,
            frontRollAngle: mx.frontRollAngle,
            rearRollAngle: mx.rearRollAngle,
            chassisYaw: mx.chassisYaw,
            chassisPitch: mx.chassisPitch,
            heightOfCOGAboveGround: mx.heightOfCOGAboveGround,
          }
        : undefined,
    };

    const actorSessionId = this.sessionUID.toString();
    // SESSION is native 2 Hz. A restored cache is display state, not fresh control evidence.
    const activeControl = this.session?.gamePaused === 0 && this.session.isSpectating === 0 &&
      this.sessionObservedAtSeconds !== null && this.sessionObservedAtSeconds <= header.sessionTime &&
      header.sessionTime - this.sessionObservedAtSeconds <= 1;
    const humanPlayer = activeControl && player?.aiControlled === 0 && Number.isInteger(player.networkId) ? player : null;
    let matchingHumanNetworkIds = 0;
    if (humanPlayer) {
      for (const participant of this.participants) {
        if (participant.aiControlled === 0 && participant.networkId === humanPlayer.networkId) {
          matchingHumanNetworkIds++;
          if (matchingHumanNetworkIds > 1) break;
        }
      }
    }
    const participantObservedAtSeconds = this.participantsObservedAtSeconds;
    const freshParticipant = participantObservedAtSeconds !== null && participantObservedAtSeconds <= header.sessionTime;
    // The UDP header selects the sender's local player; networkId 255 means offline,
    // not AI. This identifies a session-local control role, never a stable person.
    const offlineLocalActor: NativeDriverActor | null = humanPlayer?.networkId === 255 && freshParticipant &&
      this.sessionUID !== 0n && Number.isInteger(this.playerCarIndex) && this.playerCarIndex >= 0 &&
      this.playerCarIndex < this.participants.length
      ? { gameId: "f1-2025", source: "f1-2025-udp-local-controller", actorId: `${actorSessionId}:local-player`,
          bindingScope: "session", sessionId: actorSessionId, clockDomain: `f1-2025-session:${actorSessionId}`,
          observedAtMs: participantObservedAtSeconds! * 1000 }
      : null;
    const driverActor = offlineLocalActor ?? (humanPlayer && matchingHumanNetworkIds === 1 && freshParticipant
      ? f1ActorFromParticipant(actorSessionId, humanPlayer.aiControlled, humanPlayer.networkId, participantObservedAtSeconds!)
      : null);
    // Preserve the native fractional source observation for exact stint boundaries.
    if (driverActor && participantObservedAtSeconds !== null) {
      driverActor.observedAtMs = participantObservedAtSeconds * 1000;
      driverActor.evidenceExpiresAtMs = Math.min(participantObservedAtSeconds * 1000 + 6_000,
        this.sessionObservedAtSeconds! * 1000 + 1_000);
    }
    const packet: TelemetryPacket = {
      gameId: "f1-2025",
      sessionUID: this.sessionUID === 0n ? undefined : this.sessionUID.toString(),
      driverActor,
      f1,
      IsRaceOn: 1,
      TimestampMS: Math.round(header.sessionTime * 1000),
      EngineMaxRpm: cs?.maxRPM ?? 15000,
      EngineIdleRpm: cs?.idleRPM ?? 4000,
      CurrentEngineRpm: ct.rpm,

      AccelerationX: -m.gForceX * 9.81,
      AccelerationY: m.gForceY * 9.81,
      AccelerationZ: m.gForceZ * 9.81,

      VelocityX: m.velX,
      VelocityY: m.velY,
      VelocityZ: m.velZ,

      AngularVelocityX: mx?.angularVelocityX ?? 0,
      AngularVelocityY: mx?.angularVelocityY ?? 0,
      AngularVelocityZ: mx?.angularVelocityZ ?? 0,

      Yaw: m.yaw,
      Pitch: m.pitch,
      Roll: m.roll,

      // Not provided by F1 — compute at display time from SuspensionTravelM
      NormSuspensionTravelFL: 0,
      NormSuspensionTravelFR: 0,
      NormSuspensionTravelRL: 0,
      NormSuspensionTravelRR: 0,

      TireSlipRatioFL: mx?.wheelSlipRatioFL ?? 0,
      TireSlipRatioFR: mx?.wheelSlipRatioFR ?? 0,
      TireSlipRatioRL: mx?.wheelSlipRatioRL ?? 0,
      TireSlipRatioRR: mx?.wheelSlipRatioRR ?? 0,

      // MotionEx provides per-wheel speed (km/h); fall back to estimate from car speed
      WheelRotationSpeedFL: mx ? mx.wheelSpeedFL / 0.36 : ct.speed / 3.6 / 0.36,
      WheelRotationSpeedFR: mx ? mx.wheelSpeedFR / 0.36 : ct.speed / 3.6 / 0.36,
      WheelRotationSpeedRL: mx ? mx.wheelSpeedRL / 0.36 : ct.speed / 3.6 / 0.36,
      WheelRotationSpeedRR: mx ? mx.wheelSpeedRR / 0.36 : ct.speed / 3.6 / 0.36,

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

      SurfaceRumbleFL: 0,
      SurfaceRumbleFR: 0,
      SurfaceRumbleRL: 0,
      SurfaceRumbleRR: 0,

      // Tire slip angles: real MotionEx data or estimated from velocity/yaw
      TireSlipAngleFL: mx?.wheelSlipAngleFL ?? 0,
      TireSlipAngleFR: mx?.wheelSlipAngleFR ?? 0,
      TireSlipAngleRL: mx?.wheelSlipAngleRL ?? 0,
      TireSlipAngleRR: mx?.wheelSlipAngleRR ?? 0,

      TireCombinedSlipFL: mx ? Math.sqrt(mx.wheelSlipRatioFL ** 2 + mx.wheelSlipAngleFL ** 2) : 0,
      TireCombinedSlipFR: mx ? Math.sqrt(mx.wheelSlipRatioFR ** 2 + mx.wheelSlipAngleFR ** 2) : 0,
      TireCombinedSlipRL: mx ? Math.sqrt(mx.wheelSlipRatioRL ** 2 + mx.wheelSlipAngleRL ** 2) : 0,
      TireCombinedSlipRR: mx ? Math.sqrt(mx.wheelSlipRatioRR ** 2 + mx.wheelSlipAngleRR ** 2) : 0,

      // F1 MotionEx sends mm — convert to meters
      SuspensionTravelMFL: mx ? mx.suspensionPositionFL / 1000 : 0,
      SuspensionTravelMFR: mx ? mx.suspensionPositionFR / 1000 : 0,
      SuspensionTravelMRL: mx ? mx.suspensionPositionRL / 1000 : 0,
      SuspensionTravelMRR: mx ? mx.suspensionPositionRR / 1000 : 0,

      // Tire temps: F1 sends Celsius — keep as Celsius (convert-packet handles display)
      TireTempFL: ct.tyreTempFL,
      TireTempFR: ct.tyreTempFR,
      TireTempRL: ct.tyreTempRL,
      TireTempRR: ct.tyreTempRR,
      TireCarcassTempFL: ct.tyresInnerTempFL,
      TireCarcassTempFR: ct.tyresInnerTempFR,
      TireCarcassTempRL: ct.tyresInnerTempRL,
      TireCarcassTempRR: ct.tyresInnerTempRR,

      // Tire wear: F1 sends 0-100% from CarDamage packet, normalize to 0-1
      TireWearFL: cd ? cd.tyreWearFL / 100 : -1,
      TireWearFR: cd ? cd.tyreWearFR / 100 : -1,
      TireWearRL: cd ? cd.tyreWearRL / 100 : -1,
      TireWearRR: cd ? cd.tyreWearRR / 100 : -1,

      carId,
      CarClass: 0, // F1 is single-class
      CarPerformanceIndex: 0,
      DrivetrainType: 2, // AWD (hybrid with MGU-K)
      NumCylinders: 6, // V6 turbo hybrid

      PositionX: m.posX,
      PositionY: m.posY,
      PositionZ: m.posZ,

      Speed: ct.speed / 3.6, // km/h to m/s
      // F1 publishes both power channels in watts. TelemetryPacket.Power is
      // canonical watts; display consumers own any horsepower conversion.
      Power: cs ? cs.enginePowerICE + cs.enginePowerMGUK : 0,
      Torque: 0,

      Boost: 0,
      Fuel: cs && cs.fuelCapacity > 0 ? cs.fuelRemaining / cs.fuelCapacity : 0,
      FuelCapacity: cs && Number.isFinite(cs.fuelCapacity) && cs.fuelCapacity > 0 ? cs.fuelCapacity : undefined,

      DistanceTraveled: ld.lapDistance,
      BestLap: this.finalClassification?.bestLapTime ?? ld.bestLapTime,
      LastLap: ld.lastLapTime,
      CurrentLap: ld.currentLapTime,
      CurrentRaceTime: header.sessionTime,

      LapNumber: ld.currentLapNum,
      RacePosition: this.finalClassification?.position ?? ld.position,

      // F1: throttle/brake are 0.0-1.0 float, normalize to 0-255
      nativeInputs: { steering: ct.steer, steeringUnit: "ratio", steeringPositive: "right", throttle: ct.throttle, throttleUnit: "fraction", brake: ct.brake, brakeUnit: "fraction" },
      Accel: Math.round(ct.throttle * 255),
      Brake: Math.round(ct.brake * 255),
      Clutch: Math.round(ct.clutch * 2.55), // 0-100 to 0-255
      HandBrake: 0,
      Gear: ct.gear < 0 ? 0 : ct.gear === 0 ? 11 : ct.gear,
      Steer: Math.round(ct.steer * 127), // F1: +1 right, same sign as Forza raw int8

      NormDrivingLine: 0,
      NormAIBrakeDiff: 0,

      trackId,

      // DRS/ERS per-packet tracking
      DrsActive: cs?.drsAllowed && f1.drsActivated ? 1 : 0,
      ErsStoreEnergy: cs?.ersStore,
      ErsDeployMode: cs?.ersDeployMode,
      ErsDeployed: cs?.ersDeployedThisLap,
      ErsHarvested: cs?.ersHarvestedThisLap,

      // Weather/track conditions
      TrackTemp: sess?.trackTemp ?? 0,
      AirTemp: sess?.airTemp ?? 0,
      RainPercent: sess?.rainPercentage ?? 0,

      // Brake temps (per-packet, survives CSV storage)
      BrakeTempFrontLeft: ct.brakeTempFL,
      BrakeTempFrontRight: ct.brakeTempFR,
      BrakeTempRearLeft: ct.brakeTempRL,
      BrakeTempRearRight: ct.brakeTempRR,

      // Tyre pressures (per-packet)
      TirePressureFrontLeft: ct.tyrePressureFL,
      TirePressureFrontRight: ct.tyrePressureFR,
      TirePressureRearLeft: ct.tyrePressureRL,
      TirePressureRearRight: ct.tyrePressureRR,

      // Tyre compound
      TyreCompound: cs?.tyreVisualCompound ?? 0,
    };

    return packet;
  }
}
