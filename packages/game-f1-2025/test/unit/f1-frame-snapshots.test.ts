import { describe, expect, test } from "bun:test";
import { F1_PACKET_IDS } from "@raceiq/capture-formats/f1-2025/f1-wire";
import { registerGame } from "@raceiq/shared/games/registry";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { F1StateAccumulator } from "../../src/f1-state";
import { f1Parser } from "../../src/game-parser";
import { f1ServerAdapter } from "../../src/index";
import { frame } from "../support/capture-frame";

registerGame(f1ServerAdapter);

/** A datagram the parser reads no values from. */
const TYRE_SETS = 12;
const { MOTION, SESSION, LAP_DATA, EVENT, CAR_TELEMETRY, CAR_STATUS, FINAL_CLASSIFICATION, MOTION_EX } = F1_PACKET_IDS;
/** The order in which the game sends the packets every frame has. */
const MAIN_PACKETS = [LAP_DATA, MOTION, MOTION_EX, CAR_TELEMETRY, CAR_STATUS] as const;

const MAIN_BODIES: Readonly<Record<number, (value: number) => Buffer>> = {
  [MOTION]: (value) => {
    const body = Buffer.alloc(60);
    body.writeFloatLE(value, 0);
    return body;
  },
  [LAP_DATA]: (value) => {
    const body = Buffer.alloc(57);
    body.writeUInt32LE(value * 1_000, 4);
    body.writeFloatLE(value, 20);
    body.writeUInt8(1, 33);
    return body;
  },
  [CAR_TELEMETRY]: (value) => {
    const body = Buffer.alloc(60);
    body.writeUInt16LE(value, 0);
    return body;
  },
  [CAR_STATUS]: (value) => {
    const body = Buffer.alloc(55);
    body.writeFloatLE(value, 5);
    body.writeFloatLE(1_000, 9);
    return body;
  },
  [MOTION_EX]: (value) => {
    const body = Buffer.alloc(237);
    body.writeFloatLE(value, 0);
    return body;
  },
};

interface Sent { id: number; frame: number; time?: number; uid?: bigint; body?: Buffer }

function datagram({ id, frame: frameNumber, time = frameNumber / 60, uid = 1n, body }: Sent): Buffer {
  const packet = frame(body ?? MAIN_BODIES[id]?.(frameNumber) ?? Buffer.alloc(60));
  packet.writeUInt16LE(2025, 0);
  packet.writeUInt8(25, 2);
  packet.writeUInt8(1, 5);
  packet.writeUInt8(id, 6);
  packet.writeBigUInt64LE(uid, 7);
  packet.writeFloatLE(time, 15);
  packet.writeUInt32LE(frameNumber, 19);
  packet.writeUInt32LE(frameNumber, 23);
  packet.writeUInt8(255, 28);
  return packet;
}

const gameFrame = (frameNumber: number, options: Omit<Sent, "id" | "frame"> = {}): Sent[] =>
  MAIN_PACKETS.map((id) => ({ id, frame: frameNumber, ...options }));

const send = (state: F1StateAccumulator, sent: readonly Sent[]): (TelemetryPacket | null)[] =>
  sent.map((part) => f1Parser.tryParse(datagram(part), state));

const session: Sent = { id: SESSION, frame: 9, body: (() => { const body = Buffer.alloc(125); body.writeUInt8(15, 6); return body; })() };

/** A parser that has just finished frame 10. */
function drivingState(): F1StateAccumulator {
  const state = f1Parser.createParserState();
  send(state, [session, ...gameFrame(10)]);
  return state;
}

/** The value each main packet carried; every packet of a frame carries its frame number. */
const parts = (packet: TelemetryPacket | null | undefined) => packet && {
  motion: packet.PositionX,
  lap: packet.CurrentLap,
  speed: Math.round(packet.Speed * 3.6),
  fuel: Math.round(packet.Fuel * 1_000),
  suspension: Math.round(packet.SuspensionTravelMRL * 1_000),
};
const whole = (frameNumber: number) => ({ motion: frameNumber, lap: frameNumber, speed: frameNumber, fuel: frameNumber, suspension: frameNumber });
const emitted = (packets: readonly (TelemetryPacket | null)[]) => packets.filter((packet) => packet !== null);

const classification = (() => {
  const body = Buffer.alloc(47);
  body.writeUInt8(1, 0);
  body.writeUInt8(4, 1);
  body.writeUInt8(3, 6);
  return body;
})();

describe("F1 snapshots per game frame", () => {
  test("a frame gives one snapshot on its last main packet, built from its own packets", () => {
    const packets = send(drivingState(), [...gameFrame(11), ...gameFrame(12)]);
    expect(packets.map((packet) => packet !== null)).toEqual([false, false, false, false, true, false, false, false, false, true]);
    expect(emitted(packets).map(parts)).toEqual([whole(11), whole(12)]);
  });

  test("the packet types may arrive in any order", () => {
    const packets = send(drivingState(), gameFrame(11).reverse());
    expect(packets.slice(0, -1)).toEqual([null, null, null, null]);
    expect(parts(packets.at(-1))).toEqual(whole(11));
  });

  test("slower packets never give a snapshot of their own", () => {
    const packets = send(drivingState(), [{ id: TYRE_SETS, frame: 11 }, session, { id: EVENT, frame: 11, body: Buffer.from("LGOT") }, ...gameFrame(11), { id: TYRE_SETS, frame: 11 }]);
    expect(packets.map((packet) => packet !== null)).toEqual([false, false, false, false, false, false, false, true, false]);
  });

  test("a frame that lost a packet is closed by the next frame and keeps the older value of that part", () => {
    const lost = gameFrame(11).filter(({ id }) => id !== MOTION);
    const packets = send(drivingState(), [...lost, ...gameFrame(12)]);
    expect(packets.map((packet) => packet !== null)).toEqual([false, false, false, false, true, false, false, false, true]);
    expect(emitted(packets).map(parts)).toEqual([{ ...whole(11), motion: 10 }, whole(12)]);
    expect(emitted(packets)[0]!.TimestampMS).toBe(Math.trunc(Math.fround(11 / 60) * 1_000));
  });

  test("a lost frame gives nothing and leaves the next frame whole", () => {
    expect(emitted(send(drivingState(), [...gameFrame(11), ...gameFrame(13)])).map(parts)).toEqual([whole(11), whole(13)]);
  });

  test("a main packet of a finished frame is ignored", () => {
    const state = drivingState();
    send(state, gameFrame(11).filter(({ id }) => id !== MOTION));
    const packets = send(state, [{ id: LAP_DATA, frame: 12 }, { id: MOTION, frame: 11 }, ...gameFrame(12).slice(2)]);
    expect(packets.map((packet) => packet !== null)).toEqual([true, false, false, false, false]);
    expect(parts(state.openFrameSnapshot())).toEqual({ ...whole(12), motion: 10 });
  });

  test("a rewind to an earlier frame closes the open frame without mixing the two", () => {
    const state = drivingState();
    const packets = send(state, [...gameFrame(500), ...gameFrame(501).slice(0, 2), ...gameFrame(200), ...gameFrame(201)]);
    expect(emitted(packets).map(parts)).toEqual([
      whole(500),
      { ...whole(500), lap: 501, motion: 501 },
      whole(200),
      whole(201),
    ]);
  });

  test("a new session drops the open frame of the old one", () => {
    const state = drivingState();
    const packets = send(state, [...gameFrame(11).slice(0, 3), { ...session, uid: 2n, frame: 1 }, ...gameFrame(1, { uid: 2n })]);
    expect(emitted(packets).map(parts)).toEqual([whole(1)]);
  });

  test("frames that share a millisecond are both kept", () => {
    const packets = emitted(send(drivingState(), [...gameFrame(11, { time: 5 }), ...gameFrame(12, { time: 5 })]));
    expect(packets.map(({ TimestampMS }) => TimestampMS)).toEqual([5_000, 5_000]);
    expect(packets.map(parts)).toEqual([whole(11), whole(12)]);
  });

  test("a classification closes the frame that is open with one snapshot that has both", () => {
    const packets = send(drivingState(), [...gameFrame(11).slice(0, 4), { id: FINAL_CLASSIFICATION, frame: 0, body: classification }, ...gameFrame(12)]);
    const [last, next, ...rest] = emitted(packets);
    expect(rest).toEqual([]);
    expect(packets.indexOf(last!)).toBe(4);
    expect(parts(last)).toEqual({ ...whole(11), fuel: 10 });
    expect(last).toMatchObject({ RacePosition: 4, f1: { resultSource: "final-classification", resultStatus: 3 } });
    expect(parts(next)).toEqual(whole(12));
  });

  test("a classification between frames gives a snapshot of its own at once", () => {
    const packets = send(drivingState(), [{ id: FINAL_CLASSIFICATION, frame: 11, body: classification }]);
    expect(packets[0]).toMatchObject({ RacePosition: 4, f1: { resultSource: "final-classification", resultStatus: 3 } });
  });

  test("no snapshot is given before every needed packet type arrived once", () => {
    const state = f1Parser.createParserState();
    expect(send(state, [...gameFrame(10), session])).toEqual([null, null, null, null, null, null]);
    expect(emitted(send(state, gameFrame(11))).map(parts)).toEqual([whole(11)]);
  });
});

describe("F1 parser checkpoints inside a frame", () => {
  const stream = [...gameFrame(11), ...gameFrame(12).filter(({ id }) => id !== MOTION), ...gameFrame(13)];

  test.each([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])("the parser goes on alike from a checkpoint after %i packets", (position) => {
    const expected = send(drivingState(), stream).slice(position);
    const before = drivingState();
    send(before, stream.slice(0, position));
    const restored = f1Parser.createParserState();
    restored.restoreCheckpoint(before.captureCheckpoint());
    expect(send(restored, stream.slice(position))).toEqual(expected);
  });

  test.each([0, 1, 2, 3, 4, 5, 6])("packets that only prime the parser leave the state that parsing them leaves, after %i packets", (position) => {
    const parsed = drivingState();
    const primed = drivingState();
    send(parsed, stream.slice(0, position));
    for (const part of stream.slice(0, position)) f1Parser.primeParserState!(datagram(part), primed);
    expect(primed.captureCheckpoint()).toEqual(parsed.captureCheckpoint());
  });

  test("a checkpoint from before frames were tracked loads with no open frame", () => {
    const before = drivingState();
    send(before, gameFrame(11).slice(0, 2));
    const { openFrame, lastFrame, ...old } = JSON.parse(Buffer.from(before.captureCheckpoint()).toString("utf8"));
    expect(openFrame).toMatchObject({ overallFrameIdentifier: 11 });
    expect(lastFrame).toBe(10);
    const restored = new F1StateAccumulator();
    restored.restoreCheckpoint(Buffer.from(JSON.stringify({ ...old, version: 1 })));
    expect(restored.openFrameSnapshot()).toBeNull();
    const packets = send(restored, [...gameFrame(11).slice(2), ...gameFrame(12)]);
    expect(packets.map((packet) => packet !== null)).toEqual([false, false, false, true, false, false, false, true]);
    expect(emitted(packets).map(parts)).toEqual([whole(11), whole(12)]);
  });

  test("a damaged open frame is rejected", () => {
    const state = JSON.parse(Buffer.from(drivingState().captureCheckpoint()).toString("utf8"));
    for (const openFrame of [{}, { overallFrameIdentifier: 11, sessionTime: 1, seen: 31 }, { overallFrameIdentifier: 1.5, sessionTime: 1, seen: 1 }]) {
      expect(() => new F1StateAccumulator().restoreCheckpoint(Buffer.from(JSON.stringify({ ...state, openFrame })))).toThrow("Invalid or unsupported F1-2025 parser checkpoint");
    }
  });
});
