import { expect, test } from "bun:test";
import { raceRoomParser } from "../../src/game-parser";
import { resolveRaceRoomTiming } from "../../src/lap-policy";
import { encodeRaceRoomFrame } from "../../src/frame";
import { R3E, snapshot } from "../snapshot";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

test("synthetic native crossing preserves clean and invalid lap timing", () => {
  const state = raceRoomParser.createParserState();
  const packets: TelemetryPacket[] = [];
  for (let i = 0; i < 300; i++) {
    const memory = snapshot(1, i / 300, i > 150);
    if (i > 150) memory.writeFloatLE(-1, R3E.lap_time_current_self);
    const packet = raceRoomParser.tryParse(encodeRaceRoomFrame(memory, 1760000000000 + i * 200, 1), state)!;
    packets.push(packet);
  }
  const finish = snapshot(2, 0);
  finish.writeFloatLE(-1, R3E.lap_time_previous_self);
  finish.writeInt32LE(0, R3E.prev_lap_valid);
  const next = raceRoomParser.tryParse(encodeRaceRoomFrame(finish, 1760000060000, 1), state)!;
  expect(resolveRaceRoomTiming(packets, next)).toEqual({ seconds: 60, source: "derived-boundary" });
  expect(resolveRaceRoomTiming(packets, { ...next, LastLap: 59 })).toEqual({ seconds: 59, source: "native" });
  expect(resolveRaceRoomTiming(packets.slice(20), next)).toBeNull();
});
