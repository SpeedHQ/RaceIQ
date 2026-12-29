import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inArray } from "drizzle-orm";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { getSessionTelemetry, parseRawLapFrames, parseRawLapFramesFromBuffer, parseSessionLapsBatched } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { registerDriverProfileLapNotifier } from "@raceiq/backend-core/driver-profile/lap-notifier";
import { importSessionFrames } from "@raceiq/backend-core/session-capture/import-pipeline";
import { reprocessSession } from "@raceiq/backend-core/session-capture/reprocess";
import { iterateSessionCaptureRecordsFromSource, type SessionCaptureSource } from "@raceiq/backend-core/session-capture/source-loader";
import { encodeFrameLength, PARSER_BOOTSTRAP_VERSION, SESSION_SEGMENT_BOUNDARY, SESSION_SEGMENT_CONTEXT, SESSION_SEGMENT_CONTEXT_END } from "@raceiq/capture-formats/session/framing";
import { db } from "@raceiq/db";
import { laps, sessions } from "@raceiq/db/schema";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { initServerGameAdapters } from "../../../src/games/init";
import { buildLapsZip, importLapsZip } from "../../../src/laps/archive";
import { recordCapture, recordingFrames, type CaptureFrame, type RecordedCapture } from "../../support/session-capture/record-capture";

initGameAdapters();
initServerGameAdapters();
registerDriverProfileLapNotifier(() => {});

const SESSIONS = "packages/test-fixtures/artifacts/sessions";
const APRIL_22_FILE = `${SESSIONS}/f1-2025-2026-04-22T11-42-43-029Z/f1-2025-2026-04-22T11-42-43-029Z.bin.gz`;
const HEADER_BYTES = 29;
const [MOTION, LAP_DATA, CAR_TELEMETRY, CAR_STATUS, FINAL_CLASSIFICATION, MOTION_EX] = [0, 2, 6, 7, 8, 13];
const MAIN_PACKETS = new Set([MOTION, LAP_DATA, CAR_TELEMETRY, CAR_STATUS, MOTION_EX]);
/** A datagram this few frames behind the newest was overtaken on the network. */
const LATE_FRAMES = 8;

const packetId = (datagram: Buffer) => datagram[6]!;
const frameNumber = (datagram: Buffer) => datagram.readUInt32LE(23);

interface Snapshot { readonly packet: TelemetryPacket; readonly closedBy: Buffer }

interface FrameParts { frame: number; ids: Set<number>; positionX: number; lapDistance: number; speedKmh: number; fuel: number; suspension: number }

const NO_FRAME: Omit<FrameParts, "ids"> = { frame: -1, positionX: NaN, lapDistance: NaN, speedKmh: NaN, fuel: NaN, suspension: NaN };

/** Reads the values that tell frames apart straight from the datagrams. A lost part keeps the value of the frame before. */
class FrameReader {
  readonly frames: FrameParts[] = [];

  read(datagram: Buffer): void {
    const id = packetId(datagram);
    if (!MAIN_PACKETS.has(id)) return;
    let frame = this.frames.at(-1);
    const number = frameNumber(datagram);
    if (frame && number < frame.frame && frame.frame - number < LATE_FRAMES) return;
    if (frame?.frame !== number) this.frames.push(frame = { ...(frame ?? NO_FRAME), frame: number, ids: new Set() });
    frame.ids.add(id);
    const car = datagram[27]!;
    const data = datagram.subarray(HEADER_BYTES);
    if (id === MOTION) frame.positionX = data.readFloatLE(car * 60);
    else if (id === LAP_DATA) frame.lapDistance = data.readFloatLE(car * 57 + 20);
    else if (id === CAR_TELEMETRY) frame.speedKmh = data.readUInt16LE(car * 60);
    else if (id === CAR_STATUS) frame.fuel = data.readFloatLE(car * 55 + 5) / data.readFloatLE(car * 55 + 9);
    else frame.suspension = data.readFloatLE(0) / 1_000;
  }
}

const snapshotParts = (packet: TelemetryPacket) => [packet.PositionX, packet.DistanceTraveled, Math.round(packet.Speed * 3.6), packet.Fuel, packet.SuspensionTravelMRL];
const frameParts = (frame: FrameParts) => [frame.positionX, frame.lapDistance, frame.speedKmh, frame.fuel, frame.suspension];

const captures: RecordedCapture[] = [];
const importedSessions = new Set<number>();
afterAll(async () => {
  for (const capture of captures) await capture.dispose();
  if (importedSessions.size > 0) {
    await db.delete(laps).where(inArray(laps.sessionId, [...importedSessions])).run();
    await db.delete(sessions).where(inArray(sessions.id, [...importedSessions])).run();
  }
});

async function record(source: AsyncIterable<CaptureFrame> | Iterable<CaptureFrame>, lapLimit?: number) {
  const reader = new FrameReader();
  const snapshots: Snapshot[] = [];
  let liveUpdates = 0;
  const watched = async function* () {
    for await (const captured of source) {
      reader.read(captured.frame);
      yield captured;
    }
  };
  const capture = await recordCapture("f1-2025", watched(), {
    lapLimit,
    onSnapshot: (packet, closedBy) => { snapshots.push({ packet, closedBy }); },
    onLiveUpdate: () => { liveUpdates++; },
  });
  captures.push(capture);
  const rows = await db.select().from(laps).where(inArray(laps.sessionId, [...capture.sessionIds])).orderBy(laps.id).all();
  return { capture, frames: reader.frames, snapshots, liveUpdates, rows };
}

/** The frame each snapshot shows, in order; a frame can be missing but never shown twice. */
function framesShown(frames: readonly FrameParts[], snapshots: readonly Snapshot[]): number[] {
  let frame = -1;
  return snapshots.filter(({ closedBy }) => packetId(closedBy) !== FINAL_CLASSIFICATION).map(({ packet }, index) => {
    const parts = JSON.stringify(snapshotParts(packet));
    const from = frame + 1;
    do frame++; while (frame < frames.length && JSON.stringify(frameParts(frames[frame]!)) !== parts);
    if (frame === frames.length) throw new Error(`Snapshot ${index} shows no single frame from ${from} on`);
    return frame;
  });
}

/** Without the best lap of the session, which the live pipeline writes over the game's own one, and without its private marks. */
function comparable(packet: TelemetryPacket): TelemetryPacket {
  const copy: TelemetryPacket = { ...packet, BestLap: 0 };
  for (const mark of Object.getOwnPropertySymbols(copy)) Reflect.deleteProperty(copy, mark);
  return copy;
}

/** Laps as they are read back, beside the snapshots the live pipeline got while they were driven. */
async function expectReadBackAsDriven(rows: readonly (typeof laps.$inferSelect)[], snapshots: readonly Snapshot[]): Promise<TelemetryPacket[][]> {
  const telemetry: TelemetryPacket[][] = [];
  let nextLap = 0;
  for (const row of rows) {
    const lap = (await getLapById(row.id))!;
    expect(lap.parseError).toBeUndefined();
    // The next lap's first snapshot tells the lap time, and is read back as the finish when it still shows the line.
    const [own, finish] = [lap.telemetry.slice(0, -1), lap.telemetry.at(-1)!];
    const end = snapshots.findIndex(({ packet }, index) => index > nextLap && packet.CurrentRaceTime === finish.CurrentRaceTime && packet.PositionX === finish.PositionX);
    const start = end - own.length;
    if (nextLap > 0 && row.lapNumber > 1) expect(start).toBe(nextLap);
    nextLap = snapshots[end]!.packet.LapNumber === row.lapNumber ? end + 1 : end;
    const driven = snapshots.slice(start, end).map(({ packet }) => comparable(packet));
    const readBack = own.map(comparable);
    const different = readBack.findIndex((packet, index) => !Bun.deepEquals(packet, driven[index]));
    if (different >= 0) expect(readBack[different]).toEqual(driven[different]!);
    const { CurrentLap, DistanceTraveled, LapNumber, LastLap, ...shown } = comparable(snapshots[end]!.packet);
    expect(comparable(finish)).toMatchObject(shown);
    expect(finish.CurrentLap).toBeCloseTo(row.lapTime, 1);
    expect(finish.LapNumber).toBe(row.lapNumber);
    telemetry.push(lap.telemetry);
  }
  return telemetry;
}

async function expectImportedAlike(rows: readonly (typeof laps.$inferSelect)[], telemetry: readonly TelemetryPacket[][]): Promise<void> {
  const { bytes } = await buildLapsZip(rows.map(({ id }) => id));
  const { laps: imported } = await importLapsZip(bytes);
  for (const { sessionId } of imported) importedSessions.add(sessionId);
  expect(imported.map(({ lapNumber, lapTime, isValid }) => ({ lapNumber, lapTime, isValid })))
    .toEqual(rows.map(({ lapNumber, lapTime, isValid }) => ({ lapNumber, lapTime, isValid })));
  for (const [index, { lapId }] of imported.entries()) {
    const lap = (await getLapById(lapId))!;
    expect(lap.telemetry.length).toBe(telemetry[index]!.length);
    const different = lap.telemetry.findIndex((packet, at) => !Bun.deepEquals(packet, telemetry[index]![at]));
    if (different >= 0) expect(lap.telemetry[different]).toEqual(telemetry[index]![different]!);
  }
}

type SavedLap = [lapNumber: number, lapTime: number, isValid: boolean, invalidReason: string | null, fuelPerLap: number | null, tyreWear: number | null];

const summary = (rows: readonly (typeof laps.$inferSelect)[]) => rows.map(({ lapNumber, lapTime, isValid, invalidReason, fuelPerLap, tyreWear }): SavedLap =>
  [lapNumber, lapTime, isValid, invalidReason, fuelPerLap, tyreWear]);

const START_MOVED = "start/end positions too far apart";

describe("F1 recordings give one snapshot per game frame", () => {
  // Laps as saved when every datagram still gave a snapshot. The first lap then had no fuel use: its first snapshots came before the car status.
  const recordings: { name: string; path: string; framesWithoutSnapshot: number; classifications: number; saved: SavedLap[] }[] = [
    {
      name: "9 April: qualifying, then a race with two frames numbered zero",
      path: `${SESSIONS}/f1-2025-2026-04-09T21-34-10-190Z.bin.gz`,
      framesWithoutSnapshot: 0,
      classifications: 5,
      saved: [
        [1, 84.418, false, START_MOVED, 0.02, 3.41],
        [1, 87.857, true, null, 0.02, 3.44],
        [2, 87.316, true, null, 0.02, 6.84],
        [3, 86.84, true, null, 0.02, 9.94],
        [4, 86.709, true, null, 0.02, 13.5],
        [5, 90.704, true, null, 0.02, 17.15],
      ],
    },
    {
      name: "22 April: 29 frames before the first session packet, and a last frame that stops after two packets",
      path: APRIL_22_FILE,
      framesWithoutSnapshot: 30,
      classifications: 0,
      saved: [
        [1, 81.535, false, START_MOVED, 0.01, 5.66],
        [2, 79.328, true, null, 0.01, 9.42],
        [3, 79.997, true, null, 0.01, 14.24],
        [4, 80.914, true, null, 0.01, 18.24],
        [5, 81, true, null, 0.01, 22.87],
      ],
    },
  ];
  test.each(recordings)("$name", async ({ path, framesWithoutSnapshot, classifications, saved }) => {
    const { frames, snapshots, liveUpdates, rows } = await record(recordingFrames("f1-2025", path));
    expect(framesShown(frames, snapshots)).toHaveLength(frames.length - framesWithoutSnapshot);
    expect(snapshots.filter(({ closedBy }) => packetId(closedBy) === FINAL_CLASSIFICATION)).toHaveLength(classifications);
    expect(liveUpdates).toBe(snapshots.length);
    expect(summary(rows)).toEqual(saved);
    await expectImportedAlike(rows, await expectReadBackAsDriven(rows, snapshots));
  }, 60_000);
});

async function april22Datagrams(): Promise<Buffer[]> {
  const datagrams: Buffer[] = [];
  for await (const { frame } of recordingFrames("f1-2025", APRIL_22_FILE)) datagrams.push(frame);
  return datagrams;
}

describe("F1 laps from a damaged datagram stream", () => {
  test("lost, late and equally timed packets leave whole frames and laps that read back as driven", async () => {
    const byFrame: Buffer[][] = [];
    for (const datagram of await april22Datagrams()) {
      if (byFrame.at(-1)?.[0]!.readUInt32LE(23) === frameNumber(datagram)) byFrame.at(-1)!.push(datagram);
      else byFrame.push([datagram]);
    }
    const lapNumber = (datagrams: Buffer[]) => {
      const lapData = datagrams.find((datagram) => packetId(datagram) === LAP_DATA);
      return lapData?.[HEADER_BYTES + lapData[27]! * 57 + 33];
    };
    const drive = byFrame.findIndex((datagrams, index) => index > 3_000 && MAIN_PACKETS.size === datagrams.length);
    const without = (index: number, id: number) => { byFrame[index] = byFrame[index]!.filter((datagram) => packetId(datagram) !== id); };

    without(drive, MOTION);
    byFrame[drive + 100] = [];
    const late = byFrame[drive + 200]!.findIndex((datagram) => packetId(datagram) === CAR_STATUS);
    byFrame[drive + 201]!.splice(1, 0, ...byFrame[drive + 200]!.splice(late, 1));
    for (const datagram of byFrame[drive + 301]!) byFrame[drive + 300]![0]!.copy(datagram, 15, 15, 19);
    const lapChange = byFrame.findIndex((datagrams, index) => index > drive && lapNumber(datagrams) === 2);
    without(lapChange, CAR_STATUS);

    const { frames, snapshots, rows } = await record(byFrame.flat().map((frame) => ({ frame, frameTimeMs: undefined })), 2);
    const shown = framesShown(frames, snapshots);
    expect(shown.length).toBeGreaterThan(9_000);
    expect(shown).toEqual(Array.from({ length: shown.length }, (_, index) => shown[0]! + index));
    const equallyTimed = snapshots.filter(({ packet }) => packet.CurrentRaceTime === byFrame[drive + 300]![0]!.readFloatLE(15));
    expect(equallyTimed).toHaveLength(2);
    expect(equallyTimed[0]!.packet.DistanceTraveled).not.toBe(equallyTimed[1]!.packet.DistanceTraveled);
    expect(summary(rows).map((row) => row.slice(0, 4))).toEqual([[1, 81.535, false, START_MOVED], [2, 79.328, true, null]]);
    const [first, second] = await expectReadBackAsDriven(rows, snapshots);
    expect(first!.filter(({ CurrentRaceTime }) => CurrentRaceTime === equallyTimed[0]!.packet.CurrentRaceTime)).toHaveLength(2);
    expect(second!.every(({ LapNumber }) => LapNumber === 2)).toBe(true);
    await expectImportedAlike(rows, [first!, second!]);
  }, 60_000);
});

describe("F1 lap windows that do not start on a frame", () => {
  const source: SessionCaptureSource = { rawFile: APRIL_22_FILE, source: null, gameId: "f1-2025", carId: "", trackId: "" };

  test("laps saved when every datagram gave a snapshot open with one packet per frame", async () => {
    // Offsets and record counts that version stored for this file.
    const decoded = await parseSessionLapsBatched(source, [
      { id: 1, rawByteOffset: 1_833_110, rawFrameCount: 27_312 },
      { id: 2, rawByteOffset: 32_468_069, rawFrameCount: 26_508 },
      { id: 3, rawByteOffset: 62_200_574, rawFrameCount: 26_736 },
      { id: 4, rawByteOffset: 92_189_022, rawFrameCount: 27_036 },
      { id: 5, rawByteOffset: 122_514_557, rawFrameCount: 27_075 },
    ]);
    expect([...decoded.values()].map((packets) => [packets.length, packets[0]!.LapNumber, packets.at(-1)!.LapNumber, packets.at(-1)!.CurrentLap])).toEqual([
      [4_904, 1, 1, 81.535],
      [4_760, 2, 2, 79.328],
      [4_801, 3, 3, 79.997],
      [4_855, 4, 4, 80.914],
      [4_862, 5, 5, 81],
    ]);
  }, 30_000);

  test("a window may start at any packet of a frame", async () => {
    const offsets: number[] = [];
    let previous = -1;
    for await (const record of iterateSessionCaptureRecordsFromSource(source, { strict: false })) {
      if (record.kind !== "frame") continue;
      const id = packetId(record.frame);
      if (offsets.length === 0 && record.offset > 40_000_000 && id === LAP_DATA && frameNumber(record.frame) !== previous) offsets.push(record.offset);
      else if (offsets.length > 0 && MAIN_PACKETS.has(id)) offsets.push(record.offset);
      previous = frameNumber(record.frame);
      if (offsets.length === MAIN_PACKETS.size + 1) break;
    }
    const decoded = await parseSessionLapsBatched(source, offsets.map((rawByteOffset, id) => ({ id, rawByteOffset, rawFrameCount: 2_000 })));
    const [whole, ...later] = [...decoded.values()].map((packets) => packets.slice(0, 300));
    for (const packets of later.slice(0, -1)) expect(packets).toEqual(whole!);
    expect(later.at(-1)!.slice(0, 299)).toEqual(whole!.slice(1));
  }, 30_000);
});

describe("F1 laps saved when every datagram gave a snapshot, with a packet lost in the last frame", () => {
  // The window that version stored for lap 2 of the 22 April race. It ends just before lap 3's first datagram, which only tells the lap time.
  const LAP_2 = { rawByteOffset: 32_468_069, rawFrameCount: 26_508 };
  const LAP_3_FRAMES = 26_736;
  /** Datagrams that hold every slower packet type once. */
  const WARM_UP = 4_000;
  let datagrams: Buffer[];
  let start: number;
  let directory: string;

  beforeAll(async () => {
    datagrams = [];
    for await (const record of iterateSessionCaptureRecordsFromSource({ rawFile: APRIL_22_FILE, source: null, gameId: "f1-2025", carId: "", trackId: "" }, { strict: false })) {
      if (record.kind !== "frame") continue;
      if (record.offset === LAP_2.rawByteOffset) start = datagrams.length;
      datagrams.push(Buffer.from(record.frame));
      if (datagrams.length === start + LAP_2.rawFrameCount + LAP_3_FRAMES + 1_000) break;
    }
    directory = await mkdtemp(join(tmpdir(), "f1-lost-packet-"));
  }, 30_000);
  afterAll(() => rm(directory, { recursive: true, force: true }));

  const losses = [
    { lost: "nothing", id: null },
    { lost: "motion", id: MOTION },
    { lost: "lap data", id: LAP_DATA },
    { lost: "extended motion", id: MOTION_EX },
    { lost: "car telemetry", id: CAR_TELEMETRY },
    { lost: "car status", id: CAR_STATUS },
  ];

  function damagedLap(id: number | null | undefined): Buffer[] {
    const lap = datagrams.slice(start, start + LAP_2.rawFrameCount);
    if (id === null) return lap;
    const lost = lap.findLastIndex((datagram) => packetId(datagram) === id);
    expect(frameNumber(lap[lost]!)).toBe(frameNumber(lap.at(-1)!));
    return lap.toSpliced(lost, 1);
  }

  test.each(losses)("lap 2 opens with its finish without $lost", async ({ id }) => {
    const lap = damagedLap(id);
    const warmUp = datagrams.slice(start - WARM_UP, start);
    const stored: Buffer[] = [];
    const offsets: number[] = [];
    let offset = 0;
    for (const datagram of [...warmUp, ...lap, ...datagrams.slice(start + LAP_2.rawFrameCount, start + LAP_2.rawFrameCount + 1_000)]) {
      const bytes = Buffer.concat([encodeFrameLength(datagram.length), datagram]);
      offsets.push(offset);
      offset += bytes.length;
      stored.push(bytes);
    }
    const bytes = Buffer.concat(stored);
    const rawFile = join(directory, `open-${id}.bin`);
    await writeFile(rawFile, bytes);
    const source: SessionCaptureSource = { rawFile, source: null, gameId: "f1-2025", carId: "", trackId: "", captureFormatVersion: 1 };
    const window = { rawByteOffset: offsets[WARM_UP]!, rawFrameCount: lap.length };

    const opened = await parseRawLapFrames(source, window.rawByteOffset, window.rawFrameCount);
    expect(opened).toHaveLength(4_760);
    expect(opened.at(-1)).toMatchObject({ LapNumber: 2, CurrentLap: 79.328, LastLap: 79.328 });
    expect(opened.at(-2)!.CurrentRaceTime).toBe(lap.at(-1)!.readFloatLE(15));
    expect(opened.at(-2)!.LapNumber).toBe(2);
    expect(parseRawLapFramesFromBuffer(bytes, window.rawByteOffset, window.rawFrameCount, "f1-2025")).toEqual(opened);
    const batched = await parseSessionLapsBatched(source, [
      { id: 2, ...window },
      { id: 3, rawByteOffset: offsets[WARM_UP + lap.length]!, rawFrameCount: 900 },
    ]);
    expect(batched.get(2)).toEqual(opened);
    expect(batched.get(3)![0]).toMatchObject({ LapNumber: 3, CurrentRaceTime: datagrams[start + LAP_2.rawFrameCount]!.readFloatLE(15) });
  }, 30_000);

  test.each(losses)("lap 2 imports and is detected again with its time without $lost", async ({ id }) => {
    const game = getServerGame("f1-2025");
    const state: unknown = game.createParserState!();
    for (const datagram of datagrams.slice(0, start)) game.primeParserState(datagram, state);
    const current: Record<string, unknown> = JSON.parse(Buffer.from(game.captureParserCheckpoint!(state)!).toString("utf8"));
    const payload = Buffer.from(JSON.stringify({ ...current, version: 1, openFrame: undefined, lastFrame: undefined }));
    const { laps: imported } = await importSessionFrames([
      SESSION_SEGMENT_BOUNDARY,
      { kind: "parser-bootstrap", gameId: "f1-2025", formatVersion: PARSER_BOOTSTRAP_VERSION, payload },
      ...damagedLap(id),
      SESSION_SEGMENT_CONTEXT,
      datagrams[start + LAP_2.rawFrameCount]!,
      SESSION_SEGMENT_CONTEXT_END,
    ], "f1-2025");
    for (const { sessionId } of imported) importedSessions.add(sessionId);
    const saved = [{ lapNumber: 2, lapTime: 79.328, isValid: true }];
    expect(imported.map(({ lapNumber, lapTime, isValid }) => ({ lapNumber, lapTime, isValid }))).toEqual(saved);

    const { sessionId } = imported[0]!;
    await reprocessSession(sessionId);
    const detected = await db.select().from(laps).where(inArray(laps.sessionId, [sessionId])).all();
    expect(detected.map(({ lapNumber, lapTime, isValid }) => ({ lapNumber, lapTime, isValid }))).toEqual(saved);
    expect((await getLapById(detected[0]!.id))!.telemetry.at(-1)).toMatchObject({ LapNumber: 2, CurrentLap: 79.328 });
  }, 30_000);

  test("lap 3 exported on its own does not start with the lost packet's frame of lap 2", async () => {
    const game = getServerGame("f1-2025");
    const state: unknown = game.createParserState!();
    for (const datagram of [...datagrams.slice(0, start), ...damagedLap(CAR_STATUS)]) game.primeParserState(datagram, state);
    const lap3 = start + LAP_2.rawFrameCount;
    const { laps: imported } = await importSessionFrames([
      SESSION_SEGMENT_BOUNDARY,
      { kind: "parser-bootstrap", gameId: "f1-2025", formatVersion: PARSER_BOOTSTRAP_VERSION, payload: Buffer.from(game.captureParserCheckpoint!(state)!) },
      ...datagrams.slice(lap3, lap3 + LAP_3_FRAMES),
      SESSION_SEGMENT_CONTEXT,
      datagrams[lap3 + LAP_3_FRAMES]!,
      SESSION_SEGMENT_CONTEXT_END,
    ], "f1-2025");
    for (const { sessionId } of imported) importedSessions.add(sessionId);
    const saved = [{ lapNumber: 3, lapTime: 79.997, isValid: true }];
    expect(imported.map(({ lapNumber, lapTime, isValid }) => ({ lapNumber, lapTime, isValid }))).toEqual(saved);
    const { sessionId } = imported[0]!;
    await reprocessSession(sessionId);
    const detected = await db.select().from(laps).where(inArray(laps.sessionId, [sessionId])).all();
    expect(detected.map(({ lapNumber, lapTime, isValid }) => ({ lapNumber, lapTime, isValid }))).toEqual(saved);
    expect((await getLapById(detected[0]!.id))!.telemetry[0]).toMatchObject({ LapNumber: 3, CurrentRaceTime: datagrams[lap3]!.readFloatLE(15) });
  }, 30_000);
});

test("a session that starts inside an imported file keeps every datagram of its first frame", async () => {
  const datagrams: Buffer[] = [];
  let race = -1;
  for await (const { frame } of recordingFrames("f1-2025", `${SESSIONS}/f1-2025-2026-04-09T21-34-10-190Z.bin.gz`)) {
    const uid = frame.readBigUInt64LE(7);
    if (race < 0 && datagrams.length > 0 && uid !== 0n && datagrams[0]!.readBigUInt64LE(7) !== uid) race = datagrams.length;
    if (uid === 0n && datagrams.length === 0) continue;
    datagrams.push(frame);
    if (race >= 0 && datagrams.length === race + 45_000) break;
  }
  const { laps: imported } = await importSessionFrames(datagrams.slice(race - 6_000), "f1-2025", { requireLaps: false });
  for (const { sessionId } of imported) importedSessions.add(sessionId);
  const [first] = await getSessionTelemetry(imported.at(-1)!.sessionId, "f1-2025");
  const raceFrame = datagrams.slice(race).find((datagram) => MAIN_PACKETS.has(packetId(datagram)))!;
  expect(first).toMatchObject({ sessionUID: String(raceFrame.readBigUInt64LE(7)), carId: "41", CurrentRaceTime: raceFrame.readFloatLE(15) });
}, 60_000);
