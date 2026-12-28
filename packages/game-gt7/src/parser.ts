import type { TelemetryParser } from "@raceiq/shared/telemetry/parser";
import type { LapIndexPacket } from "@raceiq/shared/telemetry/lap-index";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { identifyGT7Track } from "@raceiq/game-gt7-metadata/tracks";

const KEY = Buffer.from("Simulator Interface Packet GT7 ver 0.0", "ascii").subarray(0, 32);
const PACKET_MASKS = new Map([[296, 0xdeadbeaf], [316, 0xdeadbeef], [344, 0x55fabb4f], [368, 0xdeadbeef]]);
const PACKET_MAGIC = 0x47375330;
const G = Buffer.from("expand 32-byte k", "ascii");

function rotl(value: number, bits: number): number {
  return (value << bits) | (value >>> (32 - bits));
}

function salsa20Block(nonce: Buffer, counter: bigint): Buffer {
  const state = new Uint32Array(16);
  state[0] = G.readUInt32LE(0); state[5] = G.readUInt32LE(4);
  state[10] = G.readUInt32LE(8); state[15] = G.readUInt32LE(12);
  state[1] = KEY.readUInt32LE(0); state[2] = KEY.readUInt32LE(4);
  state[3] = KEY.readUInt32LE(8); state[4] = KEY.readUInt32LE(12);
  state[11] = KEY.readUInt32LE(16); state[12] = KEY.readUInt32LE(20);
  state[13] = KEY.readUInt32LE(24); state[14] = KEY.readUInt32LE(28);
  state[6] = nonce.readUInt32LE(0); state[7] = nonce.readUInt32LE(4);
  state[8] = Number(counter & 0xffff_ffffn); state[9] = Number(counter >> 32n);
  const x = new Uint32Array(state);
  for (let i = 0; i < 10; i++) {
    x[4] ^= rotl((x[0] + x[12]) >>> 0, 7); x[8] ^= rotl((x[4] + x[0]) >>> 0, 9);
    x[12] ^= rotl((x[8] + x[4]) >>> 0, 13); x[0] ^= rotl((x[12] + x[8]) >>> 0, 18);
    x[9] ^= rotl((x[5] + x[1]) >>> 0, 7); x[13] ^= rotl((x[9] + x[5]) >>> 0, 9);
    x[1] ^= rotl((x[13] + x[9]) >>> 0, 13); x[5] ^= rotl((x[1] + x[13]) >>> 0, 18);
    x[14] ^= rotl((x[10] + x[6]) >>> 0, 7); x[2] ^= rotl((x[14] + x[10]) >>> 0, 9);
    x[6] ^= rotl((x[2] + x[14]) >>> 0, 13); x[10] ^= rotl((x[6] + x[2]) >>> 0, 18);
    x[3] ^= rotl((x[15] + x[11]) >>> 0, 7); x[7] ^= rotl((x[3] + x[15]) >>> 0, 9);
    x[11] ^= rotl((x[7] + x[3]) >>> 0, 13); x[15] ^= rotl((x[11] + x[7]) >>> 0, 18);
    x[1] ^= rotl((x[0] + x[3]) >>> 0, 7); x[2] ^= rotl((x[1] + x[0]) >>> 0, 9);
    x[3] ^= rotl((x[2] + x[1]) >>> 0, 13); x[0] ^= rotl((x[3] + x[2]) >>> 0, 18);
    x[6] ^= rotl((x[5] + x[4]) >>> 0, 7); x[7] ^= rotl((x[6] + x[5]) >>> 0, 9);
    x[4] ^= rotl((x[7] + x[6]) >>> 0, 13); x[5] ^= rotl((x[4] + x[7]) >>> 0, 18);
    x[11] ^= rotl((x[10] + x[9]) >>> 0, 7); x[8] ^= rotl((x[11] + x[10]) >>> 0, 9);
    x[9] ^= rotl((x[8] + x[11]) >>> 0, 13); x[10] ^= rotl((x[9] + x[8]) >>> 0, 18);
    x[12] ^= rotl((x[15] + x[14]) >>> 0, 7); x[13] ^= rotl((x[12] + x[15]) >>> 0, 9);
    x[14] ^= rotl((x[13] + x[12]) >>> 0, 13); x[15] ^= rotl((x[14] + x[13]) >>> 0, 18);
  }
  const block = Buffer.allocUnsafe(64);
  for (let i = 0; i < 16; i++) block.writeUInt32LE((x[i]! + state[i]!) >>> 0, i * 4);
  return block;
}

function decryptWithMask(datagram: Buffer, mask: number): Buffer | null {
  const seed = datagram.readUInt32LE(0x40);
  const nonce = Buffer.allocUnsafe(8);
  nonce.writeUInt32LE((seed ^ mask) >>> 0, 0);
  nonce.writeUInt32LE(seed, 4);
  const output = Buffer.allocUnsafe(datagram.length);
  for (let offset = 0, counter = 0n; offset < datagram.length; offset += 64, counter++) {
    const stream = salsa20Block(nonce, counter);
    for (let i = 0; i < Math.min(64, datagram.length - offset); i++) output[offset + i] = datagram[offset + i]! ^ stream[i]!;
  }
  return output.readUInt32LE(0) === PACKET_MAGIC ? output : null;
}

export function decryptGT7Datagram(datagram: Buffer): Buffer | null {
  if (!PACKET_MASKS.has(datagram.length)) return null;
  const preferred = PACKET_MASKS.get(datagram.length);
  const masks = [...new Set([preferred, 0xdeadbeaf, 0xdeadbeef, 0x55fabb4f].filter((v): v is number => v !== undefined))];
  for (const mask of masks) {
    const decoded = decryptWithMask(datagram, mask);
    if (decoded) return decoded;
  }
  return null;
}

export interface GT7ParserState {
  previousTimestampMs: number | null;
  /** Preserve a pause, but mark absence from the driving seat as a session boundary. */
  pausedAtMs?: number;
  sessionEnded?: true;
  /** First transient loading frame during a confirmed scheduled race. */
  loadingSinceMs?: number;
  /** The first lap counter beyond the scheduled race distance; emit it once. */
  finishedRaceLap?: number;
  /** A short driving-seat lead-in may precede loading; require stable entry for recording. */
  activeSeatFrames?: number;
  /** Native lap counter, timer, world X/Z and speed for detecting stale simulator snapshots. */
  motionSample?: [number, number, number, number, number];
  lapStartTimestampMs: number | null;
  lapNumber: number | null;
  /** True after GT7's native current-lap timer starts for the current lap. */
  lapTimerActive?: boolean;
  distanceM: number;
  lapDistanceM: number;
  lastLapSampleDistanceM: number;
  lapBounds: [number, number, number, number] | null;
  lapPositions: [number, number][];
  trackId: string | null;
  carId: string | null;
  sessionType: "race" | "time-trial" | null;
}
const CHECKPOINT_MAGIC = 0x37544752;
const MAX_LAP_POSITION_SAMPLES = 1100;
const CONFIRMED_DRIVING_SEAT_FRAMES = 3;
const TRANSIENT_RACE_LOADING_MS = 250;
const LAP_POSITION_SAMPLE_METERS = 20;

function captureParserCheckpoint(state: unknown): Uint8Array | null {
  if (!isGT7ParserState(state)) return null;
  const json = Buffer.from(JSON.stringify(state));
  const payload = Buffer.allocUnsafe(4 + json.length);
  payload.writeUInt32LE(CHECKPOINT_MAGIC, 0);
  json.copy(payload, 4);
  return payload;
}

function restoreParserCheckpoint(_state: unknown, payload: Uint8Array): GT7ParserState | null {
  if (payload.byteLength < 8 || payload.byteLength > 64 * 1024) return null;
  const bytes = Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength);
  if (bytes.readUInt32LE(0) !== CHECKPOINT_MAGIC) return null;
  try {
    const value: unknown = JSON.parse(bytes.toString("utf8", 4));
    return isGT7ParserState(value) ? value : null;
  } catch {
    return null;
  }
}

function nullableFinite(value: unknown): boolean {
  return value === null || (typeof value === "number" && Number.isFinite(value));
}

function validLapSamples(value: unknown): boolean {
  return Array.isArray(value) && value.length <= MAX_LAP_POSITION_SAMPLES &&
    value.every((point) => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite));
}

function optionalIntegerInRange(value: unknown, min: number, max = Infinity): boolean {
  return value === undefined || (typeof value === "number" && Number.isInteger(value) && value >= min && value <= max);
}

function validSeatCheckpoint(state: GT7ParserState): boolean {
  const motion = state.motionSample;
  return optionalIntegerInRange(state.activeSeatFrames, 0, CONFIRMED_DRIVING_SEAT_FRAMES) &&
    optionalIntegerInRange(state.finishedRaceLap, 1) &&
    (state.sessionEnded === undefined || state.sessionEnded === true) &&
    (motion === undefined || (Array.isArray(motion) && motion.length === 5 && motion.every(Number.isFinite)));
}

function validStateTiming(state: GT7ParserState): boolean {
  return nullableFinite(state.previousTimestampMs) && nullableFinite(state.lapStartTimestampMs) &&
    (state.lapNumber === null || (Number.isInteger(state.lapNumber) && state.lapNumber >= 0)) &&
    (state.lapTimerActive === undefined || typeof state.lapTimerActive === "boolean") &&
    (state.pausedAtMs === undefined || (typeof state.pausedAtMs === "number" && Number.isFinite(state.pausedAtMs))) &&
    (state.loadingSinceMs === undefined || Number.isFinite(state.loadingSinceMs)) &&
    validSeatCheckpoint(state);
}

function validStateGeometry(state: GT7ParserState): boolean {
  const distances = [state.distanceM, state.lapDistanceM, state.lastLapSampleDistanceM];
  return distances.every(n => Number.isFinite(n) && n >= 0) &&
    (state.lapBounds === null || (Array.isArray(state.lapBounds) && state.lapBounds.length === 4 && state.lapBounds.every(Number.isFinite))) &&
    validLapSamples(state.lapPositions);
}

function nullableString(value: unknown): boolean {
  return value === null || typeof value === "string";
}

function validSessionType(sessionType: unknown): boolean {
  return sessionType === null || sessionType === "race" || sessionType === "time-trial";
}

function isGT7ParserState(value: unknown): value is GT7ParserState {
  if (typeof value !== "object" || value === null) return false;
  const state = value as GT7ParserState;
  return validStateTiming(state) && validStateGeometry(state) &&
    nullableString(state.trackId) && nullableString(state.carId) && validSessionType(state.sessionType);
}

function resetLapTrackSamples(state: GT7ParserState, positionX: number, positionZ: number): void {
  state.lapDistanceM = 0;
  state.lastLapSampleDistanceM = 0;
  state.lapBounds = [positionX, positionX, positionZ, positionZ];
  state.lapPositions = [[positionX, positionZ]];
}

function finiteFloat(packet: Buffer, offset: number): number {
  const value = packet.readFloatLE(offset);
  return Number.isFinite(value) ? value : 0;
}

function normalizeWheelGear(value: number): number {
  return value === 0 ? -1 : value === 15 ? 0 : value;
}

function identifyCompletedLap(state: GT7ParserState): void {
  if (state.trackId || !state.lapBounds || state.lapPositions.length < 20) return;
  const [minX, maxX, minZ, maxZ] = state.lapBounds;
  const first = state.lapPositions[0]!;
  const last = state.lapPositions.at(-1)!;
  if (Math.hypot(first[0] - last[0], first[1] - last[1]) > Math.max(60, state.lapDistanceM * 0.05)) return;
  state.trackId = identifyGT7Track({ lengthM: state.lapDistanceM, minX, maxX, minZ, maxZ, points: state.lapPositions });
}

function sampleLapPosition(state: GT7ParserState, positionX: number, positionZ: number): void {
  if (!state.lapBounds) return;
  state.lapBounds[0] = Math.min(state.lapBounds[0], positionX);
  state.lapBounds[1] = Math.max(state.lapBounds[1], positionX);
  state.lapBounds[2] = Math.min(state.lapBounds[2], positionZ);
  state.lapBounds[3] = Math.max(state.lapBounds[3], positionZ);
  if (state.lapPositions.length >= MAX_LAP_POSITION_SAMPLES) return;
  if (state.lapDistanceM - state.lastLapSampleDistanceM < LAP_POSITION_SAMPLE_METERS) return;
  state.lapPositions.push([positionX, positionZ]);
  state.lastLapSampleDistanceM = state.lapDistanceM;
}

function isGT7SessionReset(state: GT7ParserState, carId: string, sessionType: GT7ParserState["sessionType"], lapNumber: number, flags: number): boolean {
  return (state.carId !== null && state.carId !== carId) ||
    (state.sessionType !== null && state.sessionType !== sessionType) ||
    (state.lapNumber !== null && lapNumber < state.lapNumber) || (flags & 4) !== 0;
}

interface LapSamplingInput {
  lapChanged: boolean;
  sessionReset: boolean;
  active: boolean;
  packetLapTimeMs: number | null;
  timestampMs: number;
  speed: number;
  positionX: number;
  positionZ: number;
}

function startLapTimer(state: GT7ParserState, input: LapSamplingInput): boolean {
  if (input.lapChanged || input.sessionReset || !input.active || state.lapTimerActive) return false;
  if (input.packetLapTimeMs === null || input.packetLapTimeMs <= 0 || input.packetLapTimeMs > 2_000) return false;
  state.lapTimerActive = true;
  return true;
}

function integrateGT7Distance(state: GT7ParserState, input: LapSamplingInput, sampleLap: boolean): void {
  if (state.previousTimestampMs === null) return;
  const elapsed = input.timestampMs - state.previousTimestampMs;
  if (elapsed < 0 || elapsed >= 1000) return;
  const distanceDelta = Math.max(0, input.speed) * (elapsed / 1000);
  state.distanceM += distanceDelta;
  if (sampleLap) state.lapDistanceM += distanceDelta;
}

function updateLapTimer(state: GT7ParserState, input: LapSamplingInput): boolean {
  if (state.lapNumber === null || state.lapStartTimestampMs === null || input.lapChanged) {
    state.lapStartTimestampMs = input.timestampMs;
  }
  if (input.lapChanged || input.sessionReset) state.lapTimerActive = false;
  return startLapTimer(state, input);
}

function advanceLapSampling(state: GT7ParserState, input: LapSamplingInput): boolean {
  const timerStarting = updateLapTimer(state, input);
  const samplingActive = input.packetLapTimeMs === null ? input.active : Boolean(state.lapTimerActive);
  const newLap = input.lapChanged || input.sessionReset || timerStarting;
  if (newLap || !state.lapBounds) resetLapTrackSamples(state, input.positionX, input.positionZ);
  const sampleThisFrame = samplingActive && !newLap;
  integrateGT7Distance(state, input, sampleThisFrame);
  if (sampleThisFrame) sampleLapPosition(state, input.positionX, input.positionZ);
  return timerStarting;
}

function updateGT7State(raw: Buffer, state: GT7ParserState, timestampMs: number, speed: number, flags: number) {
  const f = (offset: number) => finiteFloat(raw, offset);
  const packetLapNumber = raw.readUInt16LE(0x74);
  const lapNumber = packetLapNumber === 0xffff ? 0 : Math.max(1, packetLapNumber);
  const packetLapTimeMs = raw.length >= 368 ? raw.readInt32LE(0x15c) : null;
  const carId = String(raw.readUInt32LE(0x124));
  const sessionType: NonNullable<GT7ParserState["sessionType"]> = raw.readUInt16LE(0x76) === 0 ? "time-trial" : "race";
  const positionX = f(0x04);
  const positionZ = f(0x0c);
  const active = (flags & 1) !== 0 && (flags & 6) === 0;
  const lapChanged = state.lapNumber !== null && state.lapNumber !== lapNumber;
  const sessionReset = isGT7SessionReset(state, carId, sessionType, lapNumber, flags);
  if (sessionReset) state.trackId = null;
  if (lapChanged && !sessionReset) identifyCompletedLap(state);
  const nativeLapStarted = advanceLapSampling(state, { lapChanged, sessionReset, active, packetLapTimeMs, timestampMs, speed, positionX, positionZ });
  state.previousTimestampMs = timestampMs;
  state.lapNumber = lapNumber;
  state.carId = carId;
  state.sessionType = sessionType;
  return { active, lapNumber, carId, sessionType, nativeLapStarted };
}

function readDriverAids(flags: number): number {
  return ((flags & (1 << 11)) ? 1 : 0) | ((flags & (1 << 10)) ? 2 : 0) |
    ((flags & (1 << 6)) ? 4 : 0) | ((flags & (1 << 5)) ? 8 : 0);
}

function readCarCategory(raw: Buffer): string | undefined {
  if (raw.length < 368) return undefined;
  return raw.toString("ascii", 0x16c, 0x170).split("\0", 1)[0]?.trim();
}

function readCurrentLapSeconds(raw: Buffer, active: boolean, state: GT7ParserState, timestampMs: number): number {
  if (raw.length >= 368) {
    const packetLapMs = raw.readInt32LE(0x15c);
    if (packetLapMs >= 0 && packetLapMs <= 3_600_000) return packetLapMs / 1000;
  }
  if (!active || state.lapStartTimestampMs === null) return 0;
  return Math.max(0, timestampMs - state.lapStartTimestampMs) / 1000;
}

function createGT7ParserState(): GT7ParserState {
  return { previousTimestampMs: null, lapStartTimestampMs: null, lapNumber: null, lapTimerActive: false, distanceM: 0,
    lapDistanceM: 0, lastLapSampleDistanceM: 0, lapBounds: null, lapPositions: [],
    trackId: null, carId: null, sessionType: null, activeSeatFrames: 0 };
}

function endDrivingSeat(state: GT7ParserState): void {
  const ended = state.sessionEnded || (state.lapNumber !== null &&
    (state.activeSeatFrames ?? CONFIRMED_DRIVING_SEAT_FRAMES) >= CONFIRMED_DRIVING_SEAT_FRAMES);
  Object.assign(state, createGT7ParserState());
  delete state.pausedAtMs;
  delete state.finishedRaceLap;
  delete state.motionSample;
  delete state.loadingSinceMs;
  if (ended) state.sessionEnded = true;
  else delete state.sessionEnded;
}

interface SeatFrame {
  rawLap: number;
  totalLaps: number;
  nativeTimerMs: number;
  speed: number;
  flags: number;
  carId: string;
  throttle: number;
  motion: NonNullable<GT7ParserState["motionSample"]>;
}

function readSeatFrame(raw: Buffer): SeatFrame {
  const rawLap = raw.readInt16LE(0x74);
  const nativeTimerMs = raw.length >= 368 ? raw.readInt32LE(0x15c) : 0;
  const speed = finiteFloat(raw, 0x4c);
  return { rawLap, nativeTimerMs, speed, totalLaps: raw.readInt16LE(0x76),
    flags: raw.readUInt16LE(0x8e), carId: String(raw.readUInt32LE(0x124)), throttle: raw[0x91]!,
    motion: [rawLap, nativeTimerMs, finiteFloat(raw, 0x04), finiteFloat(raw, 0x0c), speed] };
}

function isSameScheduledRaceLap(state: GT7ParserState, frame: SeatFrame): boolean {
  return state.sessionType === "race" && state.lapNumber === frame.rawLap &&
    frame.totalLaps > 0 && frame.rawLap > 0 && frame.rawLap <= frame.totalLaps &&
    state.carId === frame.carId && state.motionSample !== undefined &&
    frame.nativeTimerMs > state.motionSample[1] &&
    (state.activeSeatFrames ?? 0) >= CONFIRMED_DRIVING_SEAT_FRAMES;
}

function acceptSeatFrame(state: GT7ParserState, frame: SeatFrame, timestampMs: number): boolean {
  // Bit 0 identifies the driving seat, not merely a moving car. During
  // pit/reset transitions GT7 may assert loading on a single race frame.
  if ((frame.flags & 1) !== 0 && (frame.flags & 4) === 0) return true;
  if ((frame.flags & 1) !== 0 && isSameScheduledRaceLap(state, frame)) {
    state.loadingSinceMs ??= timestampMs;
    if (timestampMs - state.loadingSinceMs <= TRANSIENT_RACE_LOADING_MS) return false;
  }
  if (state.lapNumber !== null) endDrivingSeat(state);
  return false;
}

function recoverLoading(state: GT7ParserState, frame: SeatFrame, timestampMs: number): boolean {
  if (state.loadingSinceMs === undefined) return false;
  const recovered = isSameScheduledRaceLap(state, frame) &&
    timestampMs - state.loadingSinceMs <= TRANSIENT_RACE_LOADING_MS &&
    frame.nativeTimerMs - state.motionSample![1] <= TRANSIENT_RACE_LOADING_MS + 50;
  if (!recovered) endDrivingSeat(state);
  else {
    delete state.loadingSinceMs;
    state.previousTimestampMs = null;
  }
  return recovered;
}

function acceptRaceProgress(state: GT7ParserState, frame: SeatFrame, finished: boolean): boolean {
  if (state.finishedRaceLap !== undefined) {
    // Results screens can hold the final lap counter and even change the
    // total-laps field to zero. They are not a new time trial.
    if (frame.rawLap >= state.finishedRaceLap || finished) return false;
    endDrivingSeat(state);
  }
  return !finished || (state.sessionType === "race" && state.lapNumber !== null && state.lapNumber <= frame.totalLaps);
}

function seatFrames(state: GT7ParserState): number {
  return state.activeSeatFrames ?? (state.lapNumber === null ? 0 : CONFIRMED_DRIVING_SEAT_FRAMES);
}

function isIdleMenu(frame: SeatFrame): boolean {
  // A post-race/track-entry menu can have CAR_ON_TRACK set for minutes.
  return frame.rawLap <= 0 && frame.totalLaps <= 0 && frame.nativeTimerMs === 0 &&
    frame.speed < 0.5 && frame.throttle === 0;
}

function isFrozenPause(state: GT7ParserState, frame: SeatFrame): boolean {
  // Clearing the pause bit can precede actual simulation. A frozen pose
  // and native timer within one frame must not advance live state.
  const previous = state.motionSample;
  return state.pausedAtMs !== undefined && previous !== undefined &&
    frame.rawLap === previous[0] && frame.speed > 0.5 && frame.nativeTimerMs > 0 &&
    Math.abs(frame.nativeTimerMs - previous[1]) <= 50 &&
    frame.motion[2] === previous[2] && frame.motion[3] === previous[3] && frame.speed === previous[4];
}

function updateSeatConfirmation(state: GT7ParserState, frame: SeatFrame, paused: boolean): boolean {
  const previous = state.motionSample;
  const progressed = !previous || frame.motion.some((value, index) => index < 4 && value !== previous[index]);
  const previousSeatFrames = seatFrames(state);
  // Count distinct simulator samples, not network sequences restored after replay.
  const driving = previousSeatFrames >= CONFIRMED_DRIVING_SEAT_FRAMES || frame.rawLap > 0 ||
    (frame.totalLaps > 0 && frame.speed > 0.5);
  if (!paused && progressed && driving) {
    state.activeSeatFrames = Math.min(CONFIRMED_DRIVING_SEAT_FRAMES, previousSeatFrames + 1);
  }
  state.motionSample = frame.motion;
  return (state.activeSeatFrames ?? previousSeatFrames) < CONFIRMED_DRIVING_SEAT_FRAMES;
}

function readPausedSample(state: GT7ParserState, timestampMs: number): ReturnType<typeof updateGT7State> | null {
  if (state.lapNumber === null || state.carId === null || state.sessionType === null) return null;
  state.pausedAtMs ??= timestampMs;
  // Keep identity and sampler frozen; do not integrate the paused interval.
  state.previousTimestampMs = null;
  return { active: false, lapNumber: state.lapNumber, carId: state.carId, sessionType: state.sessionType, nativeLapStarted: false };
}

function resumeLapClock(state: GT7ParserState, timestampMs: number): void {
  if (state.pausedAtMs !== undefined && state.lapStartTimestampMs !== null) {
    state.lapStartTimestampMs += Math.max(0, timestampMs - state.pausedAtMs);
  }
  delete state.pausedAtMs;
}

function readGT7Session(raw: Buffer, state: GT7ParserState, frame: SeatFrame, timestampMs: number) {
  if (!acceptSeatFrame(state, frame, timestampMs)) return null;
  const loadingRecovered = recoverLoading(state, frame, timestampMs);
  const finished = frame.totalLaps > 0 && frame.rawLap > frame.totalLaps;
  if (!acceptRaceProgress(state, frame, finished)) return null;
  if (seatFrames(state) < CONFIRMED_DRIVING_SEAT_FRAMES && isIdleMenu(frame)) {
    if (state.lapNumber !== null) endDrivingSeat(state);
    return null;
  }
  const paused = (frame.flags & 2) !== 0 || isFrozenPause(state, frame);
  // Reject paused packets that do not yet have a session without mutating motion.
  if (paused) {
    const sample = readPausedSample(state, timestampMs);
    if (!sample) return null;
    const provisionalDrivingSeat = updateSeatConfirmation(state, frame, true);
    return { sample, finished, loadingRecovered, provisionalDrivingSeat, paused, sessionRestarted: false };
  }
  const provisionalDrivingSeat = updateSeatConfirmation(state, frame, false);
  const sessionRestarted = !provisionalDrivingSeat && state.sessionEnded === true;
  resumeLapClock(state, timestampMs);
  if (!provisionalDrivingSeat) delete state.sessionEnded;
  const sample = updateGT7State(raw, state, timestampMs, frame.speed, frame.flags);
  if (finished) state.finishedRaceLap = frame.rawLap;
  return { sample, finished, loadingRecovered, provisionalDrivingSeat, paused, sessionRestarted };
}

type GT7SessionFrame = NonNullable<ReturnType<typeof readGT7Session>>;

function readGT7Metadata(raw: Buffer, frame: SeatFrame, session: GT7SessionFrame): NonNullable<TelemetryPacket["gt7"]> {
  const { sessionType, nativeLapStarted } = session.sample;
  const suggestedGear = raw[0x90]! >>> 4;
  const carCategory = readCarCategory(raw);
  const metadata: NonNullable<TelemetryPacket["gt7"]> = { sessionType, driverAids: readDriverAids(frame.flags) };
  if (sessionType === "race") {
    if (frame.totalLaps > 0) metadata.totalLaps = frame.totalLaps;
    const fieldSize = raw.readInt16LE(0x86);
    if (fieldSize > 0) metadata.fieldSize = fieldSize;
  }
  if (suggestedGear < 15) metadata.suggestedGear = normalizeWheelGear(suggestedGear);
  if (carCategory) metadata.carCategory = carCategory;
  return Object.assign(metadata, sessionMarkers(session, nativeLapStarted));
}

function sessionMarkers(session: GT7SessionFrame, nativeLapStarted: boolean): Partial<NonNullable<TelemetryPacket["gt7"]>> {
  return {
    ...(session.paused ? { paused: true as const } : {}),
    ...(session.loadingRecovered ? { transientLoadingRecovered: true as const } : {}),
    ...(session.provisionalDrivingSeat ? { provisionalDrivingSeat: true as const } : {}),
    ...(session.sessionRestarted ? { sessionRestarted: true as const } : {}),
    ...(nativeLapStarted ? { nativeLapStarted: true as const } : {}),
    ...(session.finished ? { raceCompleted: true as const } : {}),
  };
}

function parseGT7(buffer: Buffer, state: GT7ParserState, timestampMs = Date.now()): TelemetryPacket | null {
  const raw = decryptGT7Datagram(buffer);
  if (!raw) return null;
  const frame = readSeatFrame(raw);
  const session = readGT7Session(raw, state, frame, timestampMs);
  if (!session) return null;
  const { active, lapNumber, carId } = session.sample;
  const { speed, flags } = frame;
  const f = (offset: number) => finiteFloat(raw, offset);
  const gearByte = raw[0x90]!;
  const gear = normalizeWheelGear(gearByte & 0x0f);
  const qx = f(0x1c), qy = f(0x20), qz = f(0x24), qw = f(0x28);
  // GT7 uses a Y-up world and the car points along local -Z.
  // Project the rotated nose into RaceIQ's atan2(x, z) heading convention.
  const yaw = Math.atan2(-2 * (qx * qz + qw * qy), 2 * (qx * qx + qy * qy) - 1);
  const pitch = Math.asin(Math.max(-1, Math.min(1, 2 * (qw * qx - qy * qz))));
  const roll = Math.atan2(2 * (qw * qz + qx * qy), 1 - 2 * (qx * qx + qz * qz));
  const wheelRotation = [0xa4, 0xa8, 0xac, 0xb0].map(f);
  const wheelRadius = [0xb4, 0xb8, 0xbc, 0xc0].map(f);
  const slip = wheelRotation.map((rotation, index) => speed < 1 ? 1 : Math.abs(rotation * wheelRadius[index]!) / speed);
  const suspension = [0xc4, 0xc8, 0xcc, 0xd0].map(f);
  const tireTemp = [0x60, 0x64, 0x68, 0x6c].map(f);
  const aids = readDriverAids(flags);
  return {
    gameId: "gt7", carId, trackId: state.trackId ?? "unknown", gt7: readGT7Metadata(raw, frame, session),
    IsRaceOn: active ? 1 : 0,
    TimestampMS: timestampMs,
    EngineMaxRpm: 0, EngineIdleRpm: 0, CurrentEngineRpm: f(0x3c),
    AccelerationX: 0, AccelerationY: 0, AccelerationZ: 0,
    VelocityX: f(0x10), VelocityY: f(0x14), VelocityZ: f(0x18),
    AngularVelocityX: f(0x2c), AngularVelocityY: f(0x30), AngularVelocityZ: f(0x34),
    Yaw: yaw, Pitch: pitch, Roll: roll,
    NormSuspensionTravelFL: 0, NormSuspensionTravelFR: 0, NormSuspensionTravelRL: 0, NormSuspensionTravelRR: 0,
    TireSlipRatioFL: slip[0]!, TireSlipRatioFR: slip[1]!, TireSlipRatioRL: slip[2]!, TireSlipRatioRR: slip[3]!,
    WheelRotationSpeedFL: wheelRotation[0]!, WheelRotationSpeedFR: wheelRotation[1]!, WheelRotationSpeedRL: wheelRotation[2]!, WheelRotationSpeedRR: wheelRotation[3]!,
    WheelOnRumbleStripFL: 0, WheelOnRumbleStripFR: 0, WheelOnRumbleStripRL: 0, WheelOnRumbleStripRR: 0,
    WheelInPuddleDepthFL: 0, WheelInPuddleDepthFR: 0, WheelInPuddleDepthRL: 0, WheelInPuddleDepthRR: 0,
    SurfaceRumbleFL_2: 0, SurfaceRumbleFR_2: 0, SurfaceRumbleRL_2: 0, SurfaceRumbleRR_2: 0, TireSlipCombinedFL_2: 0,
    TireTempFL: tireTemp[0]!, TireTempFR: tireTemp[1]!, TireTempRL: tireTemp[2]!, TireTempRR: tireTemp[3]!,
    Boost: f(0x50) - 1, Fuel: f(0x44), FuelCapacity: f(0x48), DistanceTraveled: state.distanceM,
    BestLap: Math.max(0, raw.readInt32LE(0x78)) / 1000, LastLap: Math.max(0, raw.readInt32LE(0x7c)) / 1000,
    CurrentLap: readCurrentLapSeconds(raw, active, state, timestampMs),
    CurrentRaceTime: 0, LapNumber: lapNumber, RacePosition: raw.readInt16LE(0x84),
    Accel: raw.readUInt8(0x91), Brake: raw.readUInt8(0x92), Clutch: Math.max(0, Math.min(255, Math.round(f(0xf4) * 255))), HandBrake: aids & 4 ? 255 : 0,
    Gear: gear, Steer: 0, NormDrivingLine: 0, NormAIBrakeDiff: 0,
    TireWearFL: 0, TireWearFR: 0, TireWearRL: 0, TireWearRR: 0,
    SurfaceRumbleFL: 0, SurfaceRumbleFR: 0, SurfaceRumbleRL: 0, SurfaceRumbleRR: 0,
    TireSlipAngleFL: 0, TireSlipAngleFR: 0, TireSlipAngleRL: 0, TireSlipAngleRR: 0,
    TireCombinedSlipFL: 0, TireCombinedSlipFR: 0, TireCombinedSlipRL: 0, TireCombinedSlipRR: 0,
    SuspensionTravelMFL: suspension[0]!, SuspensionTravelMFR: suspension[1]!, SuspensionTravelMRL: suspension[2]!, SuspensionTravelMRR: suspension[3]!,
    CarClass: 0, CarPerformanceIndex: 0, DrivetrainType: 0, NumCylinders: 0,
    PositionX: f(0x04), PositionY: f(0x08), PositionZ: f(0x0c), Speed: speed, Power: 0, Torque: 0,
  };
}

export const gt7Parser: TelemetryParser<GT7ParserState> & {
  captureParserCheckpoint: typeof captureParserCheckpoint;
  restoreParserCheckpoint: typeof restoreParserCheckpoint;
} = {
  canHandle: buffer => PACKET_MASKS.has(buffer.length) && decryptGT7Datagram(buffer) !== null,
  tryParse(buffer, state, timestampMs) { return parseGT7(buffer, state, timestampMs); },
  tryParseLapIndex(buffer, state, timestampMs): LapIndexPacket | null { return parseGT7(buffer, state, timestampMs) as LapIndexPacket | null; },
  primeParserState(buffer, state) { if (state) parseGT7(buffer, state); },
  createParserState: createGT7ParserState,
  captureParserCheckpoint,
  restoreParserCheckpoint,
};
