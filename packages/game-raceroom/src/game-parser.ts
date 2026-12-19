import { decodeRaceRoomFrame } from "./frame";
import { isRaceRoomSessionEnd, normalizeRaceRoomFrame } from "./normalizer";

export interface RaceRoomParserState { timingContinuity: number; }

const CHECKPOINT_VERSION = 1;
const MAX_CONTINUITY = 0xffff_ffff;

function validState(state: unknown): state is RaceRoomParserState {
  const value = (state as RaceRoomParserState | null)?.timingContinuity;
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_CONTINUITY;
}

function captureParserCheckpoint(state: unknown): Uint8Array | null {
  if (!validState(state)) return null;
  const payload = new Uint8Array(5);
  payload[0] = CHECKPOINT_VERSION;
  new DataView(payload.buffer).setUint32(1, state.timingContinuity, true);
  return payload;
}

function restoreParserCheckpoint(_state: unknown, payload: Uint8Array): RaceRoomParserState | null {
  if (payload.length === 0) return { timingContinuity: 0 };
  if (payload.length !== 5 || payload[0] !== CHECKPOINT_VERSION) throw new Error("Invalid RaceRoom parser checkpoint");
  return { timingContinuity: new DataView(payload.buffer, payload.byteOffset, payload.byteLength).getUint32(1, true) };
}
function parse(raw: Buffer, state: RaceRoomParserState | null = null) {
  const frame = decodeRaceRoomFrame(raw);
  if (state && frame && (frame.memory.readInt32LE(20) === 1 ||
      frame.memory.readInt32LE(36) === 1 || isRaceRoomSessionEnd(frame.memory))) {
    if (!validState(state) || state.timingContinuity === MAX_CONTINUITY) throw new Error("RaceRoom timing continuity exhausted");
    state.timingContinuity++;
  }
  const packet = normalizeRaceRoomFrame(raw);
  if (packet?.raceroom && state) packet.raceroom.timingContinuity = state.timingContinuity;
  return packet;
}
export const raceRoomParser = {
  parserStateIsFrameLocal: false,
  canHandle: (frame: Buffer) => decodeRaceRoomFrame(frame) !== null,
  isSessionEndFrame: (frame: Buffer) => {
    const decoded = decodeRaceRoomFrame(frame);
    return decoded !== null && isRaceRoomSessionEnd(decoded.memory);
  },
  tryParse: parse,
  tryParseLapIndex: parse,
  createParserState: (): RaceRoomParserState => ({ timingContinuity: 0 }),
  primeParserState: (raw: Buffer, state: RaceRoomParserState) => { parse(raw, state); },
  captureParserCheckpoint,
  restoreParserCheckpoint,
};
