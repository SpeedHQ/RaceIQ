import { createSocket } from "node:dgram";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, type APIRequestContext } from "@playwright/test";
import { F1_HEADER_SIZE, F1_PACKET_IDS } from "@raceiq/capture-formats/f1-2025/f1-wire";
import type { IsolatedServer } from "@raceiq/e2e-support/server/isolated-server";
import type { SeededLapMeta } from "@raceiq/e2e-support/compare/helpers";

const TICK_SECONDS = 0.05;
const TRACK_LENGTH_M = 750;
const TICKS_PER_BURST = 10;

/** Every lap is a circle with its own radius and lap time, so a drawn car identifies its lap and its place on it. */
export function fieldLapShape(lapNumber: number): { radius: number; seconds: number } {
  return { radius: 100 + lapNumber * 0.4, seconds: 12 + lapNumber * 0.02 };
}

export function fieldLapPosition(lapNumber: number, progress: number): { x: number; z: number } {
  const { radius } = fieldLapShape(lapNumber), angle = progress * Math.PI * 2;
  return { x: Math.sin(angle) * radius, z: Math.cos(angle) * radius };
}

async function sendLaps(port: number, laps: number): Promise<void> {
  const socket = createSocket("udp4");
  let frame = 0;
  const send = (packetId: number, body: Buffer, time: number): Promise<void> => {
    const packet = Buffer.alloc(F1_HEADER_SIZE + body.length);
    packet.writeUInt16LE(2025, 0);
    packet.writeUInt8(25, 2);
    packet.writeUInt8(1, 3);
    packet.writeUInt8(1, 5);
    packet.writeUInt8(packetId, 6);
    packet.writeBigUInt64LE(9_100n, 7);
    packet.writeFloatLE(time, 15);
    packet.writeUInt32LE(frame, 19);
    packet.writeUInt32LE(frame, 23);
    packet.writeUInt8(255, 28);
    body.copy(packet, F1_HEADER_SIZE);
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    socket.send(packet, port, "127.0.0.1", (error) => error ? reject(error) : resolve());
    return promise;
  };
  try {
    const participants = Buffer.alloc(1 + 57 * 22);
    participants.writeUInt8(1, 0);
    participants.writeUInt8(1, 2);
    participants.write("Field fixture", 8, "utf8");
    await send(F1_PACKET_IDS.PARTICIPANTS, participants, 0);
    const session = Buffer.alloc(647);
    session.writeInt8(30, 1);
    session.writeInt8(20, 2);
    session.writeUInt8(laps + 1, 3);
    session.writeUInt16LE(TRACK_LENGTH_M, 4);
    session.writeUInt8(10, 6);
    const telemetry = Buffer.alloc(60 * 22);
    telemetry.writeUInt16LE(220, 0);
    telemetry.writeFloatLE(0.7, 2);
    telemetry.writeInt8(4, 15);
    telemetry.writeUInt16LE(10_000, 16);
    let lapStart = 0;
    for (let lap = 1; lap <= laps + 1; lap++) {
      const { seconds } = fieldLapShape(lap);
      const ticks = Math.floor(seconds / TICK_SECONDS);
      for (let tick = 0; tick < (lap <= laps ? ticks : 1); tick++) {
        const lapTime = tick * TICK_SECONDS, progress = lapTime / seconds, time = lapStart + lapTime;
        if (tick % 20 === 0) {
          await send(F1_PACKET_IDS.SESSION, session, time);
          await send(F1_PACKET_IDS.CAR_TELEMETRY, telemetry, time);
        }
        const position = fieldLapPosition(lap, progress);
        const motion = Buffer.alloc(60 * 22);
        motion.writeFloatLE(position.x, 0);
        motion.writeFloatLE(position.z, 8);
        motion.writeFloatLE(TRACK_LENGTH_M / seconds, 20);
        motion.writeFloatLE(progress * Math.PI * 2 + Math.PI / 2, 48);
        await send(F1_PACKET_IDS.MOTION, motion, time);
        const lapData = Buffer.alloc(57 * 22);
        lapData.writeUInt32LE(lap > 1 ? Math.round(fieldLapShape(lap - 1).seconds * 1_000) : 0, 0);
        lapData.writeUInt32LE(Math.round(lapTime * 1_000), 4);
        lapData.writeFloatLE(progress * TRACK_LENGTH_M, 20);
        lapData.writeFloatLE((lap - 1 + progress) * TRACK_LENGTH_M, 24);
        lapData.writeUInt8(1, 32);
        lapData.writeUInt8(lap, 33);
        lapData.writeUInt8(Math.min(2, Math.floor(progress * 3)), 36);
        lapData.writeUInt8(1, 44);
        lapData.writeUInt8(2, 45);
        await send(F1_PACKET_IDS.LAP_DATA, lapData, time);
        // The server's UDP socket buffers about 64 KB; a longer burst would drop packets.
        if (++frame % TICKS_PER_BURST === 0) await delay(5);
      }
      lapStart += seconds;
    }
  } finally {
    socket.close();
  }
}

async function readLaps(request: APIRequestContext): Promise<SeededLapMeta[]> {
  const response = await request.get("/api/laps?gameId=f1-2025");
  expect(response.ok(), await response.text()).toBe(true);
  return await response.json() as SeededLapMeta[];
}

/** Records laps through the real UDP pipeline, then slices them with the real compressor. Returns at least `count` valid laps. */
export async function recordFieldLaps(server: IsolatedServer, request: APIRequestContext, count: number): Promise<SeededLapMeta[]> {
  // Spare laps: the first and last one of a session may be classified as partial.
  await sendLaps(server.udpPort, count + 4);
  await expect.poll(async () => (await readLaps(request)).filter((lap) => lap.isValid).length, { timeout: 120_000 }).toBeGreaterThanOrEqual(count);
  // Shutdown closes the session; the compressor leaves an open one alone.
  await server.restart();
  let laps: SeededLapMeta[] = [];
  await expect.poll(async () => {
    laps = (await readLaps(request)).filter((lap) => lap.isValid && lap.lapTime > 0 && lap.processing.state === "ready");
    return laps.length;
  }, { timeout: 120_000 }).toBeGreaterThanOrEqual(count);
  await expect.poll(async () => {
    const response = await request.post("/api/storage/compress", { timeout: 120_000 });
    if (!response.ok()) return 0;
    const rows = await server.databaseStatement("SELECT COUNT(*) AS sliced FROM lap_slice_indexes WHERE payload IS NOT NULL AND failure IS NULL") as { sliced: number }[];
    return rows[0]!.sliced;
  }, { timeout: 180_000, intervals: [1_000, 2_000, 5_000] }).toBeGreaterThanOrEqual(count);
  return laps.sort((a, b) => a.lapNumber - b.lapNumber);
}

/** Overwrites one lap's recording file with bytes no decoder accepts. */
export async function damageLapFile(server: IsolatedServer, lapId: number): Promise<void> {
  const rows = await server.databaseStatement(
    "SELECT sessions.capture_manifest_file AS path FROM sessions JOIN laps ON laps.session_id = sessions.id WHERE laps.id = ?", [lapId]) as { path: string }[];
  const manifestPath = rows[0]!.path;
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as { chunks: { lapId?: string; path: string }[] };
  const chunk = manifest.chunks.find((candidate) => candidate.lapId === String(lapId));
  if (!chunk) throw new Error(`Lap ${lapId} has no recording file`);
  await writeFile(join(dirname(manifestPath), chunk.path), Buffer.alloc(4096, 0xa5));
}
