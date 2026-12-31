import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { readF1LapSetup } from "@raceiq/backend-core/session-capture/f1-lap-setup";
import { assertF1ModeCounts, isF1ModeAllowed } from "@raceiq/backend-core/session-capture/f1-upload-mode";
import { createLapUploadCopy } from "@raceiq/backend-core/session-capture/lap-upload-copy";
import { compressNativeOnlineRecording, encodeNativeOnlineRecording } from "@raceiq/backend-core/session-capture/online-recording-codec";
import { F1_PACKET_IDS as PACKET, parseF1Header } from "@raceiq/capture-formats/f1-2025/f1-wire";
import { iterateSessionCaptureRecords, type SessionCaptureRecord } from "@raceiq/capture-formats/session/framing";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { MAX_ONLINE_UPLOAD_BYTES } from "@raceiq/online/server/payload";
import { processTelemetryBatch, type TelemetryBatchInput } from "@raceiq/telemetry-core/processor/batch";
import { initServerGameAdapters } from "../../../src/games/init";

const RECORDING = "packages/test-fixtures/artifacts/sessions/f1-2025-2026-04-09T21-34-10-190Z.bin.gz";
const LAP_TIME = 86.709;
const HEADER = 29;
const CARS = 22;
const SETUP_BYTES = 50;
const PARTICIPANT_BYTES = 57;

type Frame = Extract<SessionCaptureRecord, { kind: "frame" }>;

let context: Frame[] = [];
let lap: Frame[] = [];
let finish: Frame[] = [];
let native: Buffer;
let copy: Buffer;

const framesOf = (recording: Buffer) =>
  [...iterateSessionCaptureRecords(recording, 0, { strict: true })].filter((record): record is Frame => record.kind === "frame");
const packetIdOf = ({ frame }: Frame) => parseF1Header(frame).packetId;
const ownIndex = () => parseF1Header(lap[0]!.frame).playerCarIndex;

async function readBatch(records: Iterable<SessionCaptureRecord>) {
  const inputs: TelemetryBatchInput[] = [];
  for (const record of records) {
    if (record.kind === "frame") inputs.push({ data: record.frame, rawByteOffset: record.offset, frameTimeMs: record.frameTimeMs, timestampMs: record.frameTimeMs });
    else if (record.kind === "segment-context") inputs.push({ type: "segment-context", completeLapStart: true });
    else if (record.kind === "segment-context-end" || record.kind === "segment-boundary") inputs.push({ type: record.kind });
  }
  const parser = getServerGame("f1-2025");
  return processTelemetryBatch("f1-2025", inputs, { parser, ...(parser.lapPolicy ? { policies: { "f1-2025": parser.lapPolicy } } : {}) });
}

async function summaryOf(recording: Buffer) {
  const result = await readBatch(iterateSessionCaptureRecords(recording, 0, { strict: true }));
  return {
    sessions: result.sessions.map(({ carId, trackId }) => ({ carId, trackId })),
    laps: result.laps.filter(({ complete }) => complete).map(({ lapNumber, lapTime, valid, sectors, classification }) => ({ lapNumber, lapTime, valid, sectors, classification })),
  };
}

function encode(change: (frame: Buffer) => Buffer = (frame) => frame): Promise<Buffer> {
  const marker = (kind: "segment-context" | "segment-context-end") => ({ kind, offset: 0, endOffset: 0 });
  return encodeNativeOnlineRecording((async function* () {
    yield marker("segment-context");
    for (const record of context) yield { ...record, frame: change(record.frame) };
    yield marker("segment-context-end");
    for (const record of [...lap, ...finish]) yield { ...record, frame: change(record.frame) };
  })());
}

function changeOnePacket(packetId: number, at: "first" | "last", change: (body: Buffer) => void): Promise<Buffer> {
  const target = (at === "first" ? lap.find((record) => packetIdOf(record) === packetId) : lap.findLast((record) => packetIdOf(record) === packetId))!.frame;
  return encode((frame) => {
    if (frame !== target) return frame;
    const changed = Buffer.from(frame);
    change(changed.subarray(HEADER));
    return changed;
  });
}

/** What a badge says: DRS was open, or ERS energy was used. */
function aidsUsed(recording: Buffer) {
  const own = ownIndex();
  const packets = framesOf(recording);
  const energy = packets.filter((record) => packetIdOf(record) === PACKET.CAR_STATUS).map(({ frame }) => frame.readFloatLE(HEADER + own * 55 + 50));
  return {
    drs: packets.some((record) => packetIdOf(record) === PACKET.CAR_TELEMETRY && record.frame[HEADER + own * 60 + 18] === 1),
    ers: energy.some((value, index) => index > 0 && value > energy[index - 1]!),
  };
}

beforeAll(async () => {
  initGameAdapters();
  initServerGameAdapters();
  const records = [...iterateSessionCaptureRecords(gunzipSync(readFileSync(RECORDING)), 0, { strict: true })];
  const frames = records.filter((record): record is Frame => record.kind === "frame");
  const { byteOffset, frameCount } = (await readBatch(records)).laps.find(({ lapTime, valid }) => valid && lapTime === LAP_TIME)!;
  const start = frames.findIndex(({ offset }) => offset === byteOffset);
  const latest = new Map<number, Frame>();
  for (const record of frames.slice(0, start)) if (packetIdOf(record) !== PACKET.CAR_SETUP) latest.set(packetIdOf(record), record);
  context = [...latest.values()].sort((left, right) => left.offset - right.offset);
  lap = frames.slice(start, start + frameCount);
  finish = frames.slice(start + frameCount, start + frameCount + 1);
  native = await encode();
  copy = await createLapUploadCopy("f1-2025", native, lap.length);
}, 120_000);

describe("the copy of an F1 lap that is uploaded", () => {
  test("keeps the car, track, lap time, sectors, validity and the use of DRS and ERS, and fits the upload limit", async () => {
    const before = await summaryOf(native);
    expect(before.sessions).toEqual([{ carId: "41", trackId: "32" }]);
    expect(before.laps).toMatchObject([{ lapTime: LAP_TIME, valid: true }]);
    expect(await summaryOf(copy)).toEqual(before);
    expect(aidsUsed(copy)).toEqual(aidsUsed(native));
    expect((await compressNativeOnlineRecording(copy)).byteLength).toBeLessThan(MAX_ONLINE_UPLOAD_BYTES);
  }, 60_000);

  test("has no name and no setup, and nothing about the other cars", async () => {
    const own = ownIndex();
    const participants = framesOf(native).filter((record) => packetIdOf(record) === PACKET.PARTICIPANTS);
    const names = new Set(participants.flatMap(({ frame }) => Array.from({ length: CARS }, (_, car) => {
      const at = HEADER + 1 + car * PARTICIPANT_BYTES + 7;
      return frame.toString("utf8", at, at + 32).split("\0")[0]!;
    })).filter((name) => name.length > 3));
    expect(names.size).toBeGreaterThan(0);
    for (const name of names) {
      expect(native.includes(name)).toBe(true);
      expect(copy.includes(name)).toBe(false);
    }
    const setup = framesOf(native).find((record) => packetIdOf(record) === PACKET.CAR_SETUP)!.frame.subarray(HEADER + own * SETUP_BYTES, HEADER + (own + 1) * SETUP_BYTES);
    expect(setup.some((byte) => byte !== 0)).toBe(true);
    expect(native.includes(setup)).toBe(true);
    expect(copy.includes(setup)).toBe(false);
    for (const { frame } of framesOf(copy)) {
      const { packetId } = parseF1Header(frame);
      const body = frame.subarray(HEADER);
      if (packetId === PACKET.CAR_SETUP) expect(body.every((byte) => byte === 0)).toBe(true);
      const entry = { [PACKET.MOTION]: 60, [PACKET.LAP_DATA]: 57, [PACKET.CAR_TELEMETRY]: 60, [PACKET.CAR_STATUS]: 55, [PACKET.CAR_DAMAGE]: 46 }[packetId];
      if (entry) {
        const others = Buffer.concat([body.subarray(0, own * entry), body.subarray((own + 1) * entry, CARS * entry)]);
        if (others.some((byte) => byte !== 0)) throw new Error(`Packet ${packetId} still has another car`);
      }
    }
  }, 60_000);

  test("a lap counts only when every session packet says the car has no upgrades", async () => {
    const mode = (gameMode: number, ruleSet: number, equalCars: number) => {
      const packet = Buffer.alloc(753);
      packet.set([gameMode, ruleSet], HEADER + 665);
      packet[HEADER + 679] = equalCars;
      return isF1ModeAllowed(packet);
    };
    expect(mode(5, 2, 0)).toBe(true);
    for (const online of [4, 6, 7, 15]) expect([mode(online, 1, 1), mode(online, 1, 0), mode(online, 12, 1)]).toEqual([true, false, false]);
    for (const other of [0, 17, 27, 28, 29, 30, 75, 127, 200]) expect(mode(other, 1, 1)).toBe(false);

    expect(() => assertF1ModeCounts(native)).not.toThrow();
    const unfilled = await changeOnePacket(PACKET.SESSION, "first", (body) => { body.fill(0, 679, 703); });
    expect(() => assertF1ModeCounts(unfilled)).not.toThrow();
    const switched = await changeOnePacket(PACKET.SESSION, "last", (body) => { body[679] = 0; });
    expect(() => assertF1ModeCounts(switched)).toThrow("mode_not_allowed");
  });
});

describe("the setup of an F1 lap", () => {
  test("is the driver's own setup as sorted JSON with the hash of those bytes", async () => {
    const setup = readF1LapSetup(native)!;
    const text = new TextDecoder().decode(setup.content);
    const values = JSON.parse(text) as Record<string, number>;
    expect(Object.keys(values)).toEqual(Object.keys(values).toSorted());
    expect(text).toBe(JSON.stringify(values));
    const body = lap.find((record) => packetIdOf(record) === PACKET.CAR_SETUP)!.frame.subarray(HEADER + ownIndex() * SETUP_BYTES);
    expect([values.frontWing, values.rearWing]).toEqual([body[0], body[1]]);
    expect(setup.sha256).toBe(new Bun.CryptoHasher("sha256").update(setup.content).digest("hex"));
  });

  test("is left out when it changed during the lap or was never received", async () => {
    const own = ownIndex() * SETUP_BYTES;
    expect(readF1LapSetup(await changeOnePacket(PACKET.CAR_SETUP, "last", (body) => { body[own]! += 1; }))).toBeNull();
    expect(readF1LapSetup(copy)).toBeNull();
  });
});
