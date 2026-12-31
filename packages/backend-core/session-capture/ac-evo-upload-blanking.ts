import { GRAPHICS_EVO } from "@raceiq/capture-formats/ac-evo/structs";
import { unpackTriplet } from "@raceiq/capture-formats/kunos/pack-triplet";
import type { SessionCaptureRecord } from "@raceiq/capture-formats/session/framing";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { OnlineRecordingError } from "./online-recording-codec";

const CAR_SLOTS = 60;
const COORDINATE_BYTES = 12;
const CAR_ID_BYTES = 16;

type Records = () => AsyncIterable<SessionCaptureRecord>;

function carIdAt(graphics: Buffer, offset: number): Buffer {
  return graphics.subarray(offset, offset + CAR_ID_BYTES);
}

function slotOfCarId(graphics: Buffer): number | null {
  const base = GRAPHICS_EVO.car_ids_base.offset;
  const own = carIdAt(graphics, GRAPHICS_EVO.player_car_id_a.offset);
  if (own.every((byte) => byte === 0)) return null;
  for (let slot = 0; slot < CAR_SLOTS && base + (slot + 1) * CAR_ID_BYTES <= graphics.length; slot++) {
    if (carIdAt(graphics, base + slot * CAR_ID_BYTES).equals(own)) return slot;
  }
  return null;
}

/** Answers the driver's own car slot frame by frame, or null while the recording has not shown which one it is. */
function createOwnSlotReader(): (record: Extract<SessionCaptureRecord, { kind: "frame" }>, graphics: Buffer) => number | null {
  const game = getServerGame("ac-evo");
  const state = game.createParserState?.() ?? null;
  return ({ frame, frameTimeMs }, graphics) => {
    const packet = game.tryParse(frame, state, frameTimeMs);
    if (graphics.readUInt8(GRAPHICS_EVO.active_cars.offset) <= 1) return 0;
    return slotOfCarId(graphics) ?? packet?.acc?.acEvo?.playerSlot ?? null;
  };
}

function readGraphics(frame: Buffer): Buffer {
  const graphics = unpackTriplet(frame)?.graphics;
  if (!graphics || graphics.length < GRAPHICS_EVO.SIZE) throw new OnlineRecordingError("unsupported_recording_format");
  return graphics;
}

function blankOtherSlots(graphics: Buffer, base: number, slotBytes: number, ownSlot: number | null): void {
  const end = Math.min(base + CAR_SLOTS * slotBytes, graphics.length);
  if (ownSlot === null) {
    graphics.fill(0, base, end);
    return;
  }
  graphics.fill(0, base, Math.min(base + ownSlot * slotBytes, end));
  graphics.fill(0, Math.min(base + (ownSlot + 1) * slotBytes, end), end);
}

function blankPrivateFields(frame: Buffer, ownSlot: number | null): Buffer {
  const blanked = Buffer.from(frame);
  const graphics = readGraphics(blanked);
  const { driver_name, driver_surname, gap_ahead, gap_behind, focused_car_id_a, player_car_id_a, car_coordinates_base, car_ids_base } = GRAPHICS_EVO;
  graphics.fill(0, driver_name.offset, driver_name.offset + driver_name.size);
  graphics.fill(0, driver_surname.offset, driver_surname.offset + driver_surname.size);
  graphics.writeFloatLE(0, gap_ahead.offset);
  graphics.writeFloatLE(0, gap_behind.offset);
  const focused = carIdAt(graphics, focused_car_id_a.offset);
  if (!focused.equals(carIdAt(graphics, player_car_id_a.offset))) focused.fill(0);
  blankOtherSlots(graphics, car_coordinates_base.offset, COORDINATE_BYTES, ownSlot);
  blankOtherSlots(graphics, car_ids_base.offset, CAR_ID_BYTES, ownSlot);
  return blanked;
}

/** The first slot the recording proves. Recordings without car IDs need about a second of driving before they show it. */
async function findOwnSlot(records: Records): Promise<number | null> {
  const readSlot = createOwnSlotReader();
  for await (const record of records()) {
    if (record.kind !== "frame") continue;
    const slot = readSlot(record, readGraphics(record.frame));
    if (slot !== null) return slot;
  }
  return null;
}

/** Clears the driver's in-game name and everything about the other cars, on copies of the frames. */
export async function* withoutPrivateAcEvoData(records: Records): AsyncGenerator<SessionCaptureRecord> {
  const firstSlot = await findOwnSlot(records);
  const readSlot = createOwnSlotReader();
  for await (const record of records()) {
    if (record.kind !== "frame") yield record;
    else yield { ...record, frame: blankPrivateFields(record.frame, readSlot(record, readGraphics(record.frame)) ?? firstSlot) };
  }
}
