import { expect, test } from "bun:test";
import { F1_2026_PACKET_SIZES } from "@raceiq/capture-formats/f1-2025/f1-wire";
import { decodeF1LapData, decodeF1Session } from "../../src/f1-packet-decoders";
import { f1Parser } from "../../src/game-parser";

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

test("Session decoder reads pit stop window laps at body offsets 653/654", () => {
  const body = Buffer.alloc(753 - 29);
  body[645] = 9;
  body[646] = 9;
  body[653] = 22;
  body[654] = 31;
  expect(decodeF1Session(body)).toMatchObject({ pitStopWindowIdealLap: 22, pitStopWindowLatestLap: 31 });
});

test("Session decoder reads native weather forecast samples and rejects truncated samples", () => {
  const body = Buffer.alloc(127 + 16);
  body[126] = 5;
  body[127] = 15;
  body[128] = 0;
  body[129] = 3;
  body.writeInt8(-5, 130);
  body[131] = 0;
  body.writeInt8(21, 132);
  body[133] = 2;
  body[134] = 40;
  body[135] = 16;
  body[136] = 10;
  body[137] = 4;
  body[138] = 4;
  body[139] = 1;
  body[140] = -2;
  body[141] = 0;
  body[142] = 80;

  expect(decodeF1Session(body)?.weatherForecastSamples).toEqual([
    {
      sessionType: 15,
      timeOffsetMinutes: 0,
      weather: 3,
      trackTemperature: -5,
      trackTemperatureChange: 0,
      airTemperature: 21,
      airTemperatureChange: 2,
      rainPercentage: 40,
    },
    {
      sessionType: 16,
      timeOffsetMinutes: 10,
      weather: 4,
      trackTemperature: 4,
      trackTemperatureChange: 1,
      airTemperature: -2,
      airTemperatureChange: 0,
      rainPercentage: 80,
    },
  ]);
  expect(decodeF1Session(body)?.rainPercentage).toBe(40);
  expect(decodeF1Session(Buffer.alloc(126))?.weatherForecastSamples).toEqual([]);
});

test("parser publishes session time left in milliseconds", () => {
  const state = f1Parser.createParserState();
  const session = frame(1, 926);
  session.writeUInt16LE(900, 29 + 9);
  session[29 + 126] = 2;
  session[29 + 127] = 15;
  session[29 + 128] = 0;
  session[29 + 129] = 3;
  session[29 + 130] = 24;
  session[29 + 131] = 0;
  session[29 + 132] = 21;
  session[29 + 133] = 2;
  session[29 + 134] = 40;
  session[29 + 135] = 16;
  session[29 + 136] = 10;
  session[29 + 137] = 4;
  session[29 + 138] = 20;
  session[29 + 139] = 1;
  session[29 + 140] = 18;
  session[29 + 141] = 0;
  session[29 + 142] = 80;
  const motion = frame(0, 1325);
  const lap = frame(2, 1399);
  lap[29 + 23 * 57 + 32] = 2;
  lap.writeUInt16LE(2500, 29 + 23 * 57 + 14);
  lap[29 + 23 * 57 + 16] = 1;
  lap.writeUInt16LE(7000, 29 + 23 * 57 + 17);
  lap[29 + 23 * 57 + 19] = 1;
  lap[29 + 22 * 57 + 32] = 1;
  const telemetry = frame(6, 1448);
  for (const buf of [session, motion, lap, frame(13, F1_2026_PACKET_SIZES[13]!), telemetry]) f1Parser.tryParse(buf, state);
  const participants = frame(4, 1470);
  participants[29] = 24;
  for (let i = 0; i < 24; i++) participants.write(`Driver ${i}`, 30 + i * 60 + 10, 32, "utf8");
  f1Parser.tryParse(participants, state);
  const status = frame(7, 1445);
  const packet = f1Parser.tryParse(status, state);
  expect(packet?.f1?.sessionTimeLeftMs).toBe(900_000);
  expect(packet?.f1?.weatherForecastSamples).toEqual([
    {
      sessionType: 15,
      timeOffsetMinutes: 0,
      weather: 3,
      trackTemperature: 24,
      trackTemperatureChange: 0,
      airTemperature: 21,
      airTemperatureChange: 2,
      rainPercentage: 40,
    },
    {
      sessionType: 16,
      timeOffsetMinutes: 10,
      weather: 4,
      trackTemperature: 20,
      trackTemperatureChange: 1,
      airTemperature: 18,
      airTemperatureChange: 0,
      rainPercentage: 80,
    },
  ]);
});

test("decodes the weekend link identifier, 0 when the packet is too short", () => {
  const body = Buffer.alloc(655);
  body.writeUInt32LE(2_738_640_918, 645);
  expect(decodeF1Session(body)?.weekendLinkIdentifier).toBe(2_738_640_918);
  expect(decodeF1Session(body.subarray(0, 648))?.weekendLinkIdentifier).toBe(0);
});
