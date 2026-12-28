import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import { iterateSessionCaptureRecords, type SessionCaptureRecord } from "@raceiq/capture-formats/session/framing";
import { decodeLMUSourceFrame, encodeLMUSourceFrame } from "@raceiq/capture-formats/lmu/source-frame";
import { LmuOpponentIdentityTracker } from "@raceiq/capture-formats/lmu/opponent-snapshot";
import { SparseCaptureEncoder } from "@raceiq/capture-formats/session/sparse-recorder";
import { encodeFrameLength, encodeMetaFrame, encodeSparseCaptureFormatFrame } from "@raceiq/capture-formats/session/framing";
import {
  LMU_GAME_VERSION_OFFSET, LMU_SCORING_INFO, LMU_SCORING_INFO_OFFSET,
  LMU_SCORING_VEHICLE, LMU_SCORING_VEHICLE_SIZE, LMU_SCORING_VEHICLES_OFFSET,
  LMU_SESSION_EVENT_OFFSET, LMU_SHARED_MEMORY_SIZE, LMU_TELEMETRY,
  LMU_TELEMETRY_HEADER_OFFSET, LMU_TELEMETRY_INFO_OFFSET,
} from "@raceiq/capture-formats/lmu/layout";

let gridFirstFrame: Buffer | undefined;
const captureCache = new Map<string, Buffer>();

function readGridFirstFrame(): Buffer {
  if (gridFirstFrame) return gridFirstFrame;
  const fixture = gunzipSync(readFileSync(resolve(import.meta.dirname, "../../test/fixtures/sessions/lmu-real-opponents-grid-2026-10-22.bin.gz")));
  for (const record of iterateSessionCaptureRecords(fixture, 0, { strict: true })) {
    if (record.kind === "frame") {
      gridFirstFrame = Buffer.from(record.frame);
      return gridFirstFrame;
    }
  }
  throw new Error("LMU opponent grid fixture has no frame");
}


type OpponentMode = "telemetry" | "timing-only" | "unavailable";

interface LmuOpponentCaptureOptions {
  identity?: string;
  frequencyHz?: 20 | 100;
  opponentScoringHz?: 5;
  opponents?: boolean;
  opponentCount?: number;
  opponentMode?: OpponentMode;
  timingOnlyOpponent?: boolean;
  raceLineBoundaryFixture?: boolean;
  durationSeconds?: number;
  playerEnergy?: { batteryChargeFraction: number; stateOfCharge: number; virtualEnergy: number };
}

interface ResolvedOptions {
  identity: string;
  rate: number;
  durationSeconds: number;
  opponentCount: number;
  opponentMode: OpponentMode;
  timingOnlyOpponent: boolean;
  raceLineBoundaryFixture: boolean;
  scoringInterval: number;
  playerEnergy: LmuOpponentCaptureOptions["playerEnergy"];
}

interface VehicleState {
  completed: number;
  position: number[];
  orientation: number[];
  speed: number;
}

const PLAYER_ID = 42;
const FIXTURE_TRACK_NAME = "RaceIQ Opponent Fixture";

/** Controlled scoring geometry, not evidence of online LMU channel population. Output is memoized per options; callers receive a private copy. */
export function makeLmuOpponentCapture(options: LmuOpponentCaptureOptions = {}): Buffer {
  const key = JSON.stringify(options);
  let cached = captureCache.get(key);
  if (!cached) {
    cached = buildLmuOpponentCapture(options);
    captureCache.set(key, cached);
  }
  return Buffer.from(cached);
}

/** Opponent rows in shared memory; a timing-only opponent is an extra row on top of the requested count. */
function resolveOpponentCount(options: LmuOpponentCaptureOptions): number {
  if (!(options.opponents ?? true)) return 0;
  return (options.opponentCount ?? 1) + (options.timingOnlyOpponent ? 1 : 0);
}

function resolveOptions(options: LmuOpponentCaptureOptions): ResolvedOptions {
  const rate = options.frequencyHz ?? 20;
  return {
    identity: options.identity ?? "default",
    rate,
    durationSeconds: options.durationSeconds ?? 39,
    opponentCount: resolveOpponentCount(options),
    opponentMode: options.opponentMode ?? "telemetry",
    timingOnlyOpponent: Boolean(options.timingOnlyOpponent),
    raceLineBoundaryFixture: Boolean(options.raceLineBoundaryFixture),
    scoringInterval: options.opponentScoringHz === undefined ? 1 : rate / options.opponentScoringHz,
    playerEnergy: options.playerEnergy,
  };
}

function fixtureLabel(identity: string, separator: string, base: string): string {
  return identity === "default" ? base : `${base}${separator}${identity}`;
}

function writeText(memory: Buffer, offset: number, length: number, value: string): void {
  memory.fill(0, offset, offset + length);
  memory.write(value, offset, length, "utf8");
}

function writeDoubles(memory: Buffer, offset: number, values: readonly number[]): void {
  values.forEach((value, axis) => memory.writeDoubleLE(value, offset + axis * 8));
}

function opponentName(resolved: ResolvedOptions, index: number): string {
  if (resolved.timingOnlyOpponent && index === resolved.opponentCount - 1) return "Timing-only opponent";
  return index === 0 ? "Controlled opponent" : `Controlled opponent ${index + 1}`;
}

function opponentModeAt(resolved: ResolvedOptions, index: number): OpponentMode {
  return resolved.timingOnlyOpponent && index === resolved.opponentCount - 1 ? "timing-only" : resolved.opponentMode;
}

/** Seeds shared memory from the real grid frame with controlled headers, player energy and scoring rows. */
function createBaseMemory(resolved: ResolvedOptions, playerOffset: number, opponentOffsets: number[]): Buffer {
  const original = decodeLMUSourceFrame(readGridFirstFrame())!;
  assert(original.playerScoring);
  const memory = Buffer.alloc(LMU_SHARED_MEMORY_SIZE);
  memory.writeInt32LE(original.gameVersion, LMU_GAME_VERSION_OFFSET);
  memory.writeUInt32LE(485, LMU_SESSION_EVENT_OFFSET);
  memory.writeUInt8(1, LMU_TELEMETRY_HEADER_OFFSET);
  memory.writeUInt8(1, LMU_TELEMETRY_HEADER_OFFSET + 2);
  original.telemetry.copy(memory, LMU_TELEMETRY_INFO_OFFSET);
  original.scoringInfo.copy(memory, LMU_SCORING_INFO_OFFSET);
  for (const offset of [playerOffset, ...opponentOffsets]) original.playerScoring.copy(memory, offset);

  const trackName = fixtureLabel(resolved.identity, " ", FIXTURE_TRACK_NAME);
  writeText(memory, LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.trackName, 64, trackName);
  writeText(memory, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.trackName, 64, trackName);
  memory.writeInt32LE(PLAYER_ID, LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.id);
  writePlayerEnergy(memory, resolved.playerEnergy);
  memory.writeInt32LE(resolved.opponentCount + 1, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.numberOfVehicles);
  memory.writeUInt8(1, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.inRealtime);
  memory.writeDoubleLE(1200, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.lapDistance);
  return memory;
}

function writePlayerEnergy(memory: Buffer, energy: ResolvedOptions["playerEnergy"]): void {
  if (!energy) return;
  memory.writeDoubleLE(energy.batteryChargeFraction, LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.batteryChargeFraction);
  memory.writeFloatLE(energy.stateOfCharge, LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.stateOfCharge);
  memory.writeFloatLE(energy.virtualEnergy, LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.virtualEnergy);
}

/** Writes identity, place and name rows for the player (place 1) and each opponent (place index + 2). */
function writeScoringRows(memory: Buffer, resolved: ResolvedOptions, playerOffset: number, opponentOffsets: number[]): void {
  const rows: [number, number, string, number][] = [
    [playerOffset, PLAYER_ID, "Controlled player", 1],
    ...opponentOffsets.map((offset, index): [number, number, string, number] => [offset, 7 + index, opponentName(resolved, index), index + 2]),
  ];
  for (const [offset, id, name, place] of rows) {
    memory.writeInt32LE(id, offset + LMU_SCORING_VEHICLE.id);
    memory.writeUInt8(id === PLAYER_ID ? 1 : 0, offset + LMU_SCORING_VEHICLE.isPlayer);
    memory.writeUInt8(place, offset + LMU_SCORING_VEHICLE.place);
    memory.writeUInt8(2, offset + LMU_SCORING_VEHICLE.countLapFlag);
    writeText(memory, offset + LMU_SCORING_VEHICLE.driverName, 32, name);
  }
}

/** Moves a scoring vehicle around a circular 1200 m lap, `seconds` per lap, and returns its kinematics. */
function updateVehicle(memory: Buffer, rate: number, vehicleOffset: number, index: number, seconds: number, radialOffset: number): VehicleState {
  const samples = seconds * rate;
  const completed = Math.floor(index / samples);
  const progress = (index % samples) / samples;
  const angle = progress * Math.PI * 2;
  const radius = 1200 / (Math.PI * 2) + radialOffset;
  const position = [radius * Math.cos(angle), 0, radius * Math.sin(angle)];
  const orientation = [-Math.cos(angle), 0, Math.sin(angle), 0, 1, 0, -Math.sin(angle), 0, -Math.cos(angle)];
  const speed = radius * Math.PI * 2 / seconds;
  const lapTimes = completed ? [seconds, seconds / 3, seconds * 2 / 3] : [-1, -1, -1];
  memory.writeInt16LE(completed, vehicleOffset + LMU_SCORING_VEHICLE.totalLaps);
  memory.writeUInt8((Math.floor(progress * 3) + 1) % 3, vehicleOffset + LMU_SCORING_VEHICLE.sector);
  memory.writeDoubleLE(progress * 1200, vehicleOffset + LMU_SCORING_VEHICLE.lapDistance);
  memory.writeDoubleLE(100 + completed * seconds, vehicleOffset + LMU_SCORING_VEHICLE.lapStartElapsedTime);
  memory.writeDoubleLE(lapTimes[0]!, vehicleOffset + LMU_SCORING_VEHICLE.lastLapTime);
  memory.writeDoubleLE(lapTimes[1]!, vehicleOffset + LMU_SCORING_VEHICLE.lastSector1);
  memory.writeDoubleLE(lapTimes[2]!, vehicleOffset + LMU_SCORING_VEHICLE.lastSector2);
  writeDoubles(memory, vehicleOffset + LMU_SCORING_VEHICLE.position, position);
  writeDoubles(memory, vehicleOffset + LMU_SCORING_VEHICLE.localVelocity, [0, 0, -speed]);
  writeDoubles(memory, vehicleOffset + LMU_SCORING_VEHICLE.orientation, orientation);
  return { completed, position, orientation, speed };
}

/** Hides position (and for "unavailable" the last lap time) of an opponent whose mode is not full telemetry. */
function applyOpponentMode(memory: Buffer, opponentOffset: number, mode: OpponentMode): void {
  if (mode === "telemetry") return;
  for (const axis of [0, 2]) memory.writeDoubleLE(Number.NaN, opponentOffset + LMU_SCORING_VEHICLE.position + axis * 8);
  if (mode === "unavailable") memory.writeDoubleLE(-1, opponentOffset + LMU_SCORING_VEHICLE.lastLapTime);
}

function updateOpponents(memory: Buffer, resolved: ResolvedOptions, opponentOffsets: number[], index: number): void {
  opponentOffsets.forEach((opponentOffset, opponentIndex) => {
    updateVehicle(memory, resolved.rate, opponentOffset, index, 18, 3 + opponentIndex);
    applyOpponentMode(memory, opponentOffset, opponentModeAt(resolved, opponentIndex));
  });
}

function writePlayerTelemetry(memory: Buffer, player: VehicleState, elapsed: number): void {
  memory.writeDoubleLE(elapsed, LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.elapsedTime);
  memory.writeDoubleLE(100 + player.completed * 12, LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.lapStartElapsedTime);
  memory.writeInt32LE(player.completed + 1, LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.lapNumber);
  writeDoubles(memory, LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.position, player.position);
  writeDoubles(memory, LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.localVelocity, [0, 0, -player.speed]);
  writeDoubles(memory, LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.orientation, player.orientation);
}

/** Frame indices the race-line boundary fixture omits to create capture gaps. */
function isDroppedFrame(index: number): boolean {
  return (index >= 101 && index < 120) || (index >= 201 && index < 220) || index === 501 || (index >= 401 && index < 403);
}

function frameTimestamp(resolved: ResolvedOptions, index: number): number {
  const skew = resolved.raceLineBoundaryFixture && index >= 220 ? 1 : 0;
  return 1_790_000_000_000 + index * (1000 / resolved.rate) + skew;
}

function buildLmuOpponentCapture(options: LmuOpponentCaptureOptions): Buffer {
  const resolved = resolveOptions(options);
  const playerOffset = LMU_SCORING_VEHICLES_OFFSET;
  const opponentOffsets = Array.from({ length: resolved.opponentCount }, (_, index) => playerOffset + (index + 1) * LMU_SCORING_VEHICLE_SIZE);
  const memory = createBaseMemory(resolved, playerOffset, opponentOffsets);
  writeScoringRows(memory, resolved, playerOffset, opponentOffsets);

  const encoder = new SparseCaptureEncoder("lmu");
  const tracker = new LmuOpponentIdentityTracker();
  const sessionKey = fixtureLabel(resolved.identity, ":", "controlled-opponent-fixture");
  const parts = [encodeMetaFrame(), encodeSparseCaptureFormatFrame()];
  let offset = parts.reduce((total, part) => total + part.length, 0);
  let scoringElapsed = 100;
  for (let index = 0; index <= resolved.durationSeconds * resolved.rate; index++) {
    if (resolved.raceLineBoundaryFixture && isDroppedFrame(index)) continue;
    const elapsed = 100 + index / resolved.rate;
    const timestamp = frameTimestamp(resolved, index);
    const player = updateVehicle(memory, resolved.rate, playerOffset, index, 12, 0);
    if (index % resolved.scoringInterval === 0) {
      scoringElapsed = elapsed;
      updateOpponents(memory, resolved, opponentOffsets, index);
    }
    if (resolved.raceLineBoundaryFixture && opponentOffsets.length > 0 && index === 300)
      memory.writeDoubleLE(Number.NaN, opponentOffsets[0]! + LMU_SCORING_VEHICLE.position);
    memory.writeDoubleLE(scoringElapsed, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.currentElapsedTime);
    writePlayerTelemetry(memory, player, elapsed);
    const competitors = tracker.snapshot(memory, sessionKey, BigInt(index + 1), PLAYER_ID);
    assert.equal(competitors?.length, resolved.opponentCount + 1);
    const frame = encodeLMUSourceFrame(memory, timestamp, { context: {
      schemaVersion: 1, status: "active", playerVehicleId: PLAYER_ID, supplemental: [], competitors: competitors!,
      key: { sessionKey, captureSequence: String(index + 1), frameTime: { domain: "wall-clock", milliseconds: timestamp } },
    } });
    assert(frame);
    const encoded = encoder.encode(frame, offset);
    const prefix = encodeFrameLength(encoded.length, timestamp);
    parts.push(prefix, encoded);
    offset += prefix.length + encoded.length;
  }
  return gzipSync(Buffer.concat(parts));
}
