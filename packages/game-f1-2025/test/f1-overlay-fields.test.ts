import { expect, test } from "bun:test";
import { decodeF1LapData, decodeF1Session } from "../src/f1-packet-decoders";
import { f1Parser } from "../src/game-parser";

// Synthetic wire data, NOT a real game recording. Offsets from EA's official
// "Data Output from F1 25" UDP specification (v3): Session.sessionTimeLeft u16 @9 (seconds);
// LapData (57 B/car) deltaToCarInFront MS u16 @14 + minutes u8 @16, deltaToRaceLeader MS u16 @17 + minutes u8 @19.
function frame(id: number, size: number, player = 23): Buffer {
  const buf = Buffer.alloc(size);
  buf.writeUInt16LE(2026, 0);
  buf[2] = 26;
  buf[5] = 1;
  buf[6] = id;
  buf.writeBigUInt64LE(42n, 7);
  buf.writeFloatLE(12, 15);
  buf[27] = player;
  buf[28] = 255;
  return buf;
}

test("Session decoder reads native sessionTimeLeft seconds at body offset 9", () => {
  const body = Buffer.alloc(753 - 29);
  body.writeUInt16LE(1234, 9);
  body.writeUInt16LE(3600, 11); // sessionDuration must not leak into sessionTimeLeft
  body[13] = 80; // pitSpeedLimit stays at its own offset
  expect(decodeF1Session(body)).toMatchObject({ sessionTimeLeft: 1234, pitSpeedLimit: 80 });
});

test("LapData decoder combines native minute and millisecond delta parts per car", () => {
  const body = Buffer.alloc(57 * 22);
  const set = (car: number, ahead: [number, number], leader: [number, number]) => {
    const o = car * 57;
    body.writeUInt16LE(ahead[1], o + 14);
    body[o + 16] = ahead[0];
    body.writeUInt16LE(leader[1], o + 17);
    body[o + 19] = leader[0];
    body.writeFloatLE(1500, o + 20); // lapDistance neighbours the delta fields
  };
  set(0, [0, 0], [0, 0]);
  set(5, [0, 1500], [2, 30_250]);
  set(6, [1, 59_999], [3, 500]);
  const lap = decodeF1LapData(body, 5);
  expect(lap?.lapDistance).toBe(1500);
  expect(lap?.allCars[0]).toMatchObject({ deltaToCarInFront: 0, deltaToRaceLeader: 0 });
  expect(lap?.allCars[5]).toMatchObject({ deltaToCarInFront: 1.5, deltaToRaceLeader: 150.25 });
  expect(lap?.allCars[6]).toMatchObject({ deltaToCarInFront: 119.999, deltaToRaceLeader: 180.5 });
});

test("parser publishes native gaps and session time left in milliseconds", () => {
  const state = f1Parser.createParserState();
  const session = frame(1, 926);
  session.writeUInt16LE(900, 29 + 9);
  const motion = frame(0, 1325);
  const lap = frame(2, 1399);
  lap[29 + 23 * 57 + 32] = 2;
  lap.writeUInt16LE(2500, 29 + 23 * 57 + 14);
  lap[29 + 23 * 57 + 16] = 1;
  lap.writeUInt16LE(7000, 29 + 23 * 57 + 17);
  lap[29 + 23 * 57 + 19] = 1;
  lap[29 + 22 * 57 + 32] = 1;
  const telemetry = frame(6, 1448);
  for (const buf of [session, motion, lap, telemetry]) f1Parser.tryParse(buf, state);
  const participants = frame(4, 1470);
  participants[29] = 24;
  for (let i = 0; i < 24; i++) participants.write(`Driver ${i}`, 30 + i * 60 + 10, 32, "utf8");
  f1Parser.tryParse(participants, state);
  const status = frame(7, 1445);
  const packet = f1Parser.tryParse(status, state);
  expect(packet?.f1?.sessionTimeLeftMs).toBe(900_000);
  expect(packet?.f1?.grid.find((entry) => entry.position === 1)).toMatchObject({ gapToLeader: 0, gapToCarAhead: 0 });
  expect(packet?.f1?.grid.find((entry) => entry.position === 2)).toMatchObject({ gapToLeader: 67, gapToCarAhead: 62.5 });
});
