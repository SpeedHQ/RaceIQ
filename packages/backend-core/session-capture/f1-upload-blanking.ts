import { F1_HEADER_SIZE, F1_NATIVE_PACKET_IDS as PACKET, isF1NativePacket } from "@raceiq/capture-formats/f1-2025/f1-wire";
import type { SessionCaptureRecord } from "@raceiq/capture-formats/session/framing";
import { OnlineRecordingError } from "./online-recording-codec";

const CARS = 22;
const PACKET_ID_AT = 6;
const PLAYER_CAR_INDEX_AT = 27;
const PARTICIPANT_BYTES = 57;
/** AI control, driver, network ID, team and My Team flag prove whose lap it is. The number, nationality and name follow them. */
const PARTICIPANT_IDENTITY_BYTES = 5;
const TIME_TRIAL_SET_BYTES = 24;
/** Events without a car: start lights, DRS disabled, flashback, buttons and safety car. */
const EVENTS_WITHOUT_CAR: ReadonlySet<string> = new Set(["STLG", "DRSD", "FLBK", "BUTN", "SCAR"]);

/** Packets with one entry for each car: where the entries start after the header, and their size. EA, Data Output from F1 25 v3. */
const CAR_ENTRIES: Readonly<Partial<Record<number, { start: number; size: number }>>> = {
  [PACKET.MOTION]: { start: 0, size: 60 },
  [PACKET.LAP_DATA]: { start: 0, size: 57 },
  [PACKET.PARTICIPANTS]: { start: 1, size: PARTICIPANT_BYTES },
  [PACKET.CAR_TELEMETRY]: { start: 0, size: 60 },
  [PACKET.CAR_STATUS]: { start: 0, size: 55 },
  [PACKET.FINAL_CLASSIFICATION]: { start: 1, size: 46 },
  [PACKET.CAR_DAMAGE]: { start: 0, size: 46 },
};

function blankOtherCars(body: Buffer, { start, size }: { start: number; size: number }, playerIndex: number): void {
  body.fill(0, start, start + playerIndex * size);
  body.fill(0, start + (playerIndex + 1) * size, start + CARS * size);
}

function blankOtherLapPositions(body: Buffer, playerIndex: number): void {
  for (let at = 2; at < body.length; at++) if ((at - 2) % CARS !== playerIndex) body[at] = 0;
}

function blankPrivateFields(packetId: number, body: Buffer, playerIndex: number): void {
  if (packetId === PACKET.PARTICIPANTS) {
    const own = 1 + playerIndex * PARTICIPANT_BYTES;
    body.fill(0, own + PARTICIPANT_IDENTITY_BYTES, own + PARTICIPANT_BYTES);
  } else if (packetId === PACKET.CAR_SETUP || packetId === PACKET.LOBBY_INFO) {
    body.fill(0);
  } else if (packetId === PACKET.TIME_TRIAL) {
    body.fill(0, 2 * TIME_TRIAL_SET_BYTES);
  } else if (packetId === PACKET.EVENT && !EVENTS_WITHOUT_CAR.has(body.toString("latin1", 0, 4))) {
    body.fill(0, 4);
  } else if (packetId === PACKET.LAP_POSITIONS) {
    blankOtherLapPositions(body, playerIndex);
  }
}

/** Answers null for a packet that only describes another car. */
function blankPacket(frame: Buffer): Buffer | null {
  if (!isF1NativePacket(frame)) throw new OnlineRecordingError("unsupported_recording_format");
  const packetId = frame[PACKET_ID_AT]!;
  const playerIndex = frame[PLAYER_CAR_INDEX_AT]!;
  if ((packetId === PACKET.SESSION_HISTORY || packetId === PACKET.TYRE_SETS) && frame[F1_HEADER_SIZE] !== playerIndex) return null;
  const blanked = Buffer.from(frame);
  const body = blanked.subarray(F1_HEADER_SIZE);
  const entries = CAR_ENTRIES[packetId];
  if (entries) blankOtherCars(body, entries, playerIndex);
  blankPrivateFields(packetId, body, playerIndex);
  return blanked;
}

/** Clears every setup, every name and the other cars, on copies of the packets. */
export async function* withoutPrivateF1Data(records: () => AsyncIterable<SessionCaptureRecord>): AsyncGenerator<SessionCaptureRecord> {
  for await (const record of records()) {
    const frame = record.kind === "frame" ? blankPacket(record.frame) : null;
    if (record.kind !== "frame") yield record;
    else if (frame) yield { ...record, frame };
  }
}
