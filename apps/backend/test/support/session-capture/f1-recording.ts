import { readFile, stat, writeFile } from "node:fs/promises";
import { client } from "@raceiq/db";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { cacheDelete } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { importSessionFrames } from "@raceiq/backend-core/session-capture/import-pipeline";
import { recordingFiles, readRecordedSession, type RecordedSession } from "@raceiq/backend-core/session-capture/recording-pass";
import { iterateSessionCaptureRecordsFromSource } from "@raceiq/backend-core/session-capture/source-loader";
import { removeReplacedRecordingFiles } from "@raceiq/backend-core/session-capture/replaced-files";
import { encodeFrameLength, encodeMetaFrame, encodeSparseCaptureFormatFrame, iterateSessionCaptureRecords } from "@raceiq/capture-formats/session/framing";
import { runF1RecordingPass } from "@raceiq/race-strategy-core/server";
import { recordingFrames } from "./record-capture";

const APRIL_9 = "packages/test-fixtures/artifacts/sessions/f1-2025-2026-04-09T21-34-10-190Z.bin.gz";
const APRIL_22 = "packages/test-fixtures/artifacts/sessions/f1-2025-2026-04-22T11-42-43-029Z.bin.gz";
/** The recording holds two sessions. This is enough for the first lap of each. */
const TWO_SESSIONS = 90_000;
/** The first lap of the first session, and nothing of the second. */
const ONE_SESSION = 36_000;

async function* openingPackets(limit: number): AsyncGenerator<Buffer> {
  let packets = 0;
  for await (const { frame } of recordingFrames("f1-2025", APRIL_9)) {
    yield frame;
    if (++packets === limit) return;
  }
}

/** Imports the start of a real recording and returns its sessions in the order they were driven. */
export async function importF1Sessions(count: 1 | 2): Promise<number[]> {
  const { laps } = await importSessionFrames(openingPackets(count === 2 ? TWO_SESSIONS : ONE_SESSION), "f1-2025", { notifyDriverProfile: false });
  const ids = [...new Set(laps.map(({ sessionId }) => sessionId))];
  if (ids.length !== count) throw new Error(`Expected ${count} sessions, got ${ids.length}`);
  return ids;
}

const HEADER_BYTES = 29;
/** Bytes of one car in the packets that change with a pit stop. */
const LAP_DATA = { packetId: 2, bytes: 57 };
const CAR_STATUS = { packetId: 7, bytes: 55 };
const CAR_DAMAGE = { packetId: 10, bytes: 46 };

/** Changes a packet to what it would hold when the driver pits at the end of the given lap. */
class PitStopWriter {
  private lap = 0;
  private distance = 0;
  private readonly pitLap: number;

  constructor(pitLap: number) {
    this.pitLap = pitLap;
  }

  apply(frame: Buffer): Buffer {
    const packet = Buffer.from(frame);
    const car = (bytes: number): number => HEADER_BYTES + packet[27]! * bytes;
    if (packet[6] === LAP_DATA.packetId) this.writeLapData(packet, car(LAP_DATA.bytes));
    const { lap, pitLap } = this;
    if (packet[6] === CAR_STATUS.packetId) packet[car(CAR_STATUS.bytes) + 27] = lap > pitLap ? lap - pitLap - 1 : lap + 5;
    if (packet[6] === CAR_DAMAGE.packetId) {
      const wear = lap > pitLap ? (lap - pitLap) * 2 : (lap + 10) * 2.5;
      for (let wheel = 0; wheel < 4; wheel++) packet.writeFloatLE(wear, car(CAR_DAMAGE.bytes) + wheel * 4);
    }
    return packet;
  }

  private writeLapData(packet: Buffer, car: number): void {
    this.lap = packet[car + 33]!;
    this.distance = packet.readFloatLE(car + 20);
    const entering = this.lap === this.pitLap && this.distance > 4200;
    const leaving = this.lap === this.pitLap + 1 && this.distance < 300;
    if (entering || leaving) {
      packet[car + 34] = 1;
      packet[car + 46] = 1;
    }
    packet[car + 35] = this.lap > this.pitLap ? 1 : 0;
  }
}

async function* packetsWithPitStop(pitLap: number): AsyncGenerator<Buffer> {
  const writer = new PitStopWriter(pitLap);
  for await (const { frame } of recordingFrames("f1-2025", APRIL_22)) yield writer.apply(frame);
}

/** Imports a real race with a pit stop that is too early for two clean laps before it. */
export async function importEarlyPitStop(): Promise<number[]> {
  const { laps } = await importSessionFrames(packetsWithPitStop(2), "f1-2025", { notifyDriverProfile: false });
  return [...new Set(laps.map(({ sessionId }) => sessionId))];
}

export async function storedSession(sessionId: number): Promise<RecordedSession> {
  const session = await readRecordedSession(sessionId);
  if (!session) throw new Error(`Session ${sessionId} does not exist`);
  return session;
}

export async function recordingSize(sessionId: number): Promise<number> {
  let bytes = 0;
  for (const file of await recordingFiles(await storedSession(sessionId))) bytes += (await stat(file).catch(() => null))?.size ?? 0;
  return bytes;
}

/** Gives an imported recording the arrival times that a live recording has. */
export async function addArrivalTimes(sessionId: number): Promise<void> {
  const session = await storedSession(sessionId);
  const parts = [encodeMetaFrame(), encodeSparseCaptureFormatFrame()];
  let position = parts[0]!.length + parts[1]!.length;
  const moved = new Map<number, number>();
  const source = await readFile(session.rawFile!);
  let packets = 0;
  for (const record of iterateSessionCaptureRecords(source)) {
    if (record.kind !== "frame") {
      parts.push(source.subarray(record.offset, record.endOffset));
      position += record.endOffset - record.offset;
      continue;
    }
    const prefix = encodeFrameLength(record.frame.length, 1_800_000_000_000 + Math.floor(packets++ * 1.6));
    moved.set(record.offset, position);
    parts.push(prefix, record.frame);
    position += prefix.length + record.frame.length;
  }
  await writeFile(session.rawFile!, Buffer.concat(parts));
  for (const { id, rawByteOffset } of session.laps) {
    await client.execute({ sql: "UPDATE laps SET raw_byte_offset=? WHERE id=?", args: [moved.get(rawByteOffset!)!, id] });
  }
}

/** Everything a driver can open: the recorded packets in order, and each lap as the pages read it. */
export async function readableContent(sessionId: number) {
  const session = await storedSession(sessionId);
  const hash = new Bun.CryptoHasher("sha256");
  const offsets = new Map<number, number>();
  let packets = 0;
  for await (const record of iterateSessionCaptureRecordsFromSource({ rawFile: session.rawFile!, source: null, captureFormatVersion: 1, gameId: "f1-2025", carId: session.carId, trackId: session.trackId })) {
    if (record.kind !== "frame") continue;
    offsets.set(record.offset, packets++);
    hash.update(`${record.frameTimeMs}:`).update(record.frame);
  }
  const laps = [];
  for (const { id, rawByteOffset } of session.laps) {
    cacheDelete(id);
    const lap = await getLapById(id);
    laps.push({ id, firstPacket: offsets.get(rawByteOffset!), parseError: lap?.parseError, // A restored checkpoint is no proof of who drives, so a compacted lap starts without `driverActor`.
      telemetry: lap?.telemetry?.map(({ driverActor: _driverActor, ...packet }) => packet) });
  }
  return { packets, sha256: hash.digest("hex"), laps };
}

/** Rows calculated from a recording, without the columns that say when that happened. */
export async function derivedRows(sessionId: number) {
  const rows = async (sql: string) => (await client.execute({ sql, args: [sessionId] })).rows.map((row) => ({ ...row }));
  return {
    conditions: await rows("SELECT * FROM lap_conditions WHERE session_id=? ORDER BY lap_id"),
    stops: await rows("SELECT * FROM pit_stop_measurements WHERE session_id=? ORDER BY lap"),
    stints: await rows("SELECT id, driver_key, ordinal, status, payload FROM strategy_stints WHERE session_id=? ORDER BY ordinal"),
    insights: await rows("SELECT m.lap_id, m.algo_version, m.insight_version, m.insights, m.segment_stats FROM lap_metrics m JOIN laps l ON l.id=m.lap_id WHERE l.session_id=? ORDER BY m.lap_id"),
  };
}

/** Runs the pass on sessions that would otherwise still count as just recorded, also when a file is newer than the clock. */
export function runPass(options: Parameters<typeof runF1RecordingPass>[0] = {}) {
  return runF1RecordingPass({ settleMs: -60_000, removeFiles: async (replaced) => { await removeReplacedRecordingFiles(replaced); }, ...options });
}
