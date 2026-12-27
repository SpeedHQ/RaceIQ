import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { inArray } from "drizzle-orm";
import { db } from "@raceiq/db";
import { laps, sessions } from "@raceiq/db/schema";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { registerDriverProfileLapNotifier } from "@raceiq/backend-core/driver-profile/lap-notifier";
import { parsePacket, resetParserState, subscribeParserSource } from "@raceiq/backend-core/games/packet-dispatch";
import { DirectSessionRecorderAdapter } from "@raceiq/backend-core/session-capture/direct-recorder";
import { readLiveLap } from "@raceiq/backend-core/session-capture/live-lap-reader";
import { LiveTelemetryPipeline } from "@raceiq/backend-core/telemetry/live-pipeline";
import { NO_LAP_SNAPSHOTS, RealDbAdapter, type LiveLapSnapshot } from "@raceiq/backend-core/telemetry/pipeline-ports";
import { iterateSessionCaptureRecords } from "@raceiq/capture-formats/session/framing";
import { NullWsAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { runWorkerJobsInline } from "@raceiq/worker-pool/client";
import { initServerGameAdapters } from "../../../src/games/init";
import { engineerDynamicsWorkerJob, engineerTraceWorkerJob } from "../../../src/worker-pool/jobs/engineer-lap";
import { queryCarDynamics, queryLapTrace } from "../../../src/worker-pool/jobs/engineer-lap-runner";
import { fixtureFrames } from "../../benchmarks/live-lossless-release.bench";

registerDriverProfileLapNotifier(() => {});

const FIXTURES = resolve(import.meta.dir, "../../../../../packages/test-fixtures/artifacts/sessions");
/** Each covers at least one lap boundary. AC Evo and iRacing confirm a lap start some frames late. */
const RECORDINGS = [
  { gameId: "f1-2025", file: "f1-2025-2026-04-22T11-42-43-029Z/f1-2025-2026-04-22T11-42-43-029Z.bin.gz", frames: 58_000 },
  { gameId: "ac-evo", file: "session-ac-evo-mid-2026-04-21T20-24-34-810Z.bin.gz", frames: 12_000 },
  { gameId: "iracing", file: "iracing-daytona-am-vantage-gt3-pit.bin.gz", frames: 5_500 },
  { gameId: "fm-2023", file: "fm-2023-with-pitting.bin.gz", frames: 16_000 },
] as const satisfies readonly { gameId: GameId; file: string; frames: number }[];
const READS_PER_RECORDING = 20;

interface LiveRead {
  snapshot: LiveLapSnapshot;
  role: "active" | "closed";
  packets: TelemetryPacket[] | null;
}

interface Recording {
  reads: LiveRead[];
  beforeFirstLap: ReturnType<DirectSessionRecorderAdapter["lapSnapshots"]>;
  afterEnd: ReturnType<DirectSessionRecorderAdapter["lapSnapshots"]>;
  /** Lap changes after which the previous lap was neither readable live nor published. */
  unreadable: { sessionId: number; lap: number }[];
  finished: Map<number, { id: number; packets: TelemetryPacket[] }>;
  storedFrames: { chunks: number; frames: string[] };
  sessionId: number;
  sessionIds: number[];
  directory: string;
}

async function storedFrames(manifestPath: string): Promise<Recording["storedFrames"]> {
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as { chunks: { path: string }[] };
  // Neighbouring files overlap by however many frames were in flight at the split, so only distinct frames are comparable.
  const distinct = new Set<string>();
  for (const chunk of manifest.chunks) {
    const bytes = await readFile(resolve(dirname(manifestPath), chunk.path));
    for (const record of iterateSessionCaptureRecords(bytes, 0, { strict: true })) {
      if (record.kind !== "frame") continue;
      distinct.add(new Bun.CryptoHasher("sha256").update(record.frame).digest("hex"));
    }
  }
  return { chunks: manifest.chunks.length, frames: [...distinct] };
}

async function record(gameId: GameId, source: ReturnType<typeof fixtureFrames>, readWhileRecording: boolean): Promise<Recording> {
  resetParserState(gameId);
  const known = new Set((await db.select({ id: sessions.id }).from(sessions).all()).map(({ id }) => id));
  const recorder = new DirectSessionRecorderAdapter("others");
  const failures: unknown[] = [];
  const ws = new class extends NullWsAdapter {
    override broadcastNotification(event: Record<string, unknown>) {
      if (event.type === "recording-failed") failures.push(event.error);
    }
  }();
  const pipeline = new LiveTelemetryPipeline(new RealDbAdapter({ notifyDriverProfile: false }), ws, {
    recorder, bypassPacketRateFilter: true, skipHistorySeeding: true, skipDevState: true,
  });
  const unsubscribe = subscribeParserSource((input) => pipeline.captureParserSource(input));
  const beforeFirstLap = recorder.lapSnapshots();
  const reads: LiveRead[] = [];
  const unreadable: Recording["unreadable"] = [];
  const readEvery = Math.floor(source.length / READS_PER_RECORDING);
  let lastActive: LiveLapSnapshot | null = null;
  const read = async (role: LiveRead["role"], snapshot: LiveLapSnapshot | null) => {
    if (!snapshot) return;
    const result = await readLiveLap(snapshot);
    reads.push({ role, snapshot, packets: result.status === "ok" ? result.packets : null });
  };
  try {
    for (let index = 0; index < source.length; index++) {
      const input = source[index]!;
      const bytes = Buffer.from(input.bytes);
      const packet = parsePacket(bytes, input.timestampMs);
      if (packet) await pipeline.processPacket(packet, bytes, input.timestampMs);
      if ((index & 127) === 127) await new Promise((done) => setImmediate(done));
      const snapshots = recorder.lapSnapshots();
      const { active } = snapshots;
      const lapChanged = active !== null && lastActive !== null && active.path !== lastActive.path;
      if (lapChanged && snapshots.closed?.lapNumber !== lastActive!.lapNumber) unreadable.push({ sessionId: lastActive!.sessionId, lap: lastActive!.lapNumber });
      if (readWhileRecording && (lapChanged || index % readEvery === 0)) {
        await read("active", snapshots.active);
        await read("closed", snapshots.closed);
      }
      lastActive = active ?? lastActive;
    }
    await pipeline.finalizeCurrentSession();
  } finally {
    unsubscribe();
  }
  if (failures.length > 0) throw new Error(`Recording failed: ${String(failures[0])}`);
  const created = (await db.select().from(sessions).all()).filter(({ id }) => !known.has(id));
  const sessionIds = created.map(({ id }) => id);
  const rows = await db.select({ id: laps.id, lapNumber: laps.lapNumber, sessionId: laps.sessionId }).from(laps).where(inArray(laps.sessionId, sessionIds)).all();
  const session = created.find(({ id }) => id === rows.at(-1)?.sessionId);
  if (!session) throw new Error("The recording saved no lap");
  const finished: Recording["finished"] = new Map();
  for (const row of rows) {
    if (row.sessionId !== session.id) continue;
    const lap = await getLapById(row.id);
    if (!lap || lap.parseError) throw new Error(lap?.parseError ?? `Lap ${row.id} is missing`);
    finished.set(row.lapNumber, { id: row.id, packets: lap.telemetry });
  }
  return {
    reads: reads.filter(({ snapshot }) => snapshot.sessionId === session.id), unreadable, sessionIds, beforeFirstLap, afterEnd: recorder.lapSnapshots(), finished, sessionId: session.id,
    storedFrames: await storedFrames(session.captureManifestFile!), directory: dirname(session.captureManifestFile!),
  };
}

describe.each(RECORDINGS)("reading a $gameId lap while it is recorded", ({ gameId, file, frames }) => {
  let watched: Recording;
  let unwatched: Recording;

  beforeAll(async () => {
    initServerGameAdapters();
    runWorkerJobsInline([engineerTraceWorkerJob, engineerDynamicsWorkerJob]);
    const source = fixtureFrames(await readFile(join(FIXTURES, file)), gameId, frames);
    watched = await record(gameId, source, true);
    unwatched = await record(gameId, source, false);
  }, 180_000);

  afterAll(async () => {
    runWorkerJobsInline(null);
    const recordings = [watched, unwatched].filter(Boolean);
    const ids = recordings.flatMap(({ sessionIds }) => sessionIds);
    if (ids.length > 0) {
      await db.delete(laps).where(inArray(laps.sessionId, ids)).run();
      await db.delete(sessions).where(inArray(sessions.id, ids)).run();
    }
    await Promise.all(recordings.map(({ directory }) => rm(directory, { recursive: true, force: true })));
  });

  test("no lap is offered before the first one or after the session", () => {
    expect(watched.beforeFirstLap).toEqual(NO_LAP_SNAPSHOTS);
    expect(watched.afterEnd).toEqual(NO_LAP_SNAPSHOTS);
  });

  test("an unfinished lap decodes to the same values as the finished lap over the same span", () => {
    const active = watched.reads.filter(({ role, packets }) => role === "active" && packets !== null);
    const compared = new Set<number>();
    for (const { snapshot, packets } of active) {
      const finished = watched.finished.get(snapshot.lapNumber);
      if (!finished) continue;
      expect(packets!.length).toBeLessThanOrEqual(finished.packets.length);
      expect(Bun.deepEquals(packets, finished.packets.slice(0, packets!.length))).toBe(true);
      compared.add(snapshot.lapNumber);
    }
    expect(compared.size).toBeGreaterThan(0);
  });

  test("the lap that just ended stays readable under its own number until it is published", () => {
    // A partial lap the detector discards is never saved, so it needs no snapshot.
    expect(watched.unreadable.filter(({ sessionId, lap }) => sessionId === watched.sessionId && watched.finished.has(lap))).toEqual([]);
    const closed = watched.reads.filter(({ role, snapshot }) => role === "closed" && snapshot.complete);
    expect(closed.length).toBeGreaterThan(0);
    for (const { snapshot, packets } of closed) {
      const finished = watched.finished.get(snapshot.lapNumber)!.packets;
      expect(packets).not.toBeNull();
      expect(Bun.deepEquals(packets, finished.slice(0, packets!.length))).toBe(true);
    }
  });

  test("reading changes nothing in the finished recording", () => {
    expect(watched.storedFrames.chunks).toBe(unwatched.storedFrames.chunks);
    // How much of the lead-in before the session is kept depends on disk timing, so compare from the common start.
    const [shorter, longer] = [watched.storedFrames.frames, unwatched.storedFrames.frames].sort((a, b) => a.length - b.length);
    expect(longer!.length - shorter!.length).toBeLessThan(200);
    expect(Bun.deepEquals(longer!.slice(-shorter!.length), shorter)).toBe(true);
    expect([...watched.finished].map(([lap, { packets }]) => [lap, packets.length])).toEqual(
      [...unwatched.finished].map(([lap, { packets }]) => [lap, packets.length]));
  });

  test("a file cut inside its last frame loses only that frame", async () => {
    const { snapshot, path } = await stagedLap(watched);
    const whole = await decodeCount(snapshot);
    const bytes = await readFile(path);
    const frames = [...iterateSessionCaptureRecords(bytes)].filter((entry) => entry.kind === "frame" && entry.offset >= snapshot.ownedByteOffset);
    const last = frames.at(-1)!;
    expect(whole).toBe(frames.length);
    for (let cut = last.endOffset - 1; cut >= last.offset; cut -= cut > last.offset + 16 ? 97 : 1) {
      expect(await decodeCount({ ...snapshot, writtenBytes: cut })).toBe(frames.length - 1);
    }
    expect(await decodeCount({ ...snapshot, candidateStartLocalOffset: frames.at(-3)!.offset })).toBe(frames.length - 3);
    await rm(path);
  });

  test("an unreadable lap is unavailable instead of an error", async () => {
    const { snapshot, path } = await stagedLap(watched);
    expect(await readLiveLap({ ...snapshot, writtenBytes: snapshot.ownedByteOffset })).toMatchObject({ status: "unavailable" });
    expect(await readLiveLap({ ...snapshot, writtenBytes: snapshot.writtenBytes + 1 })).toMatchObject({ status: "unavailable" });
    await rm(path);
    expect(await readLiveLap(snapshot)).toMatchObject({ status: "unavailable" });
    expect(await queryLapTrace({ source: { kind: "live", snapshot, trackId: null, valid: true }, channels: ["speed"] })).toMatchObject({ status: "unavailable" });
    expect(await queryLapTrace({ source: { kind: "saved", lapId: -1 }, channels: ["speed"] })).toMatchObject({ status: "unavailable" });
  });

  test("a trace summarises every recorded frame and returns 40 samples", async () => {
    const [lapNumber, { id, packets }] = [...watched.finished][0]!;
    const speeds = packets.map(({ Speed }) => Speed);
    const result = await queryLapTrace({ source: { kind: "saved", lapId: id }, channels: ["speed", "throttle"] });
    if (result.status !== "ok") throw new Error(JSON.stringify(result));
    expect(result.data).toMatchObject({ lap: lapNumber, lapId: id, complete: true });
    expect(result.data.coverage).toBeGreaterThan(gameId === "f1-2025" ? 0.9 : 0);
    const [speed, throttle] = result.data.channels;
    expect(speed).toMatchObject({ channel: "motion.speed", unit: "m/s", min: Math.min(...speeds), max: Math.max(...speeds) });
    expect(speed!.mean).toBeCloseTo(speeds.reduce((sum, value) => sum + value, 0) / speeds.length, 6);
    expect(speed!.samples).toHaveLength(40);
    expect(speed!.samples[0]!.value).toBe(speeds[0]!);
    expect(speed!.samples.at(-1)!.value).toBe(speeds.at(-1)!);
    expect(throttle!.channel).toBe("inputs.accel");
  });

  test("an unfinished lap is reported as partial, and a channel the game lacks is unavailable", async () => {
    const { snapshot, path } = await stagedLap(watched);
    const source = { kind: "live", snapshot, trackId: null, valid: true } as const;
    const trace = await queryLapTrace({ source, channels: ["speed"] });
    if (trace.status !== "ok") throw new Error(JSON.stringify(trace));
    expect(trace.data).toMatchObject({ lap: snapshot.lapNumber, lapId: null, complete: false });
    expect(trace.limitations).toContain(`Lap ${snapshot.lapNumber} is unfinished`);
    expect(await queryLapTrace({ source, channels: [gameId === "iracing" ? "tires.tire-slip-ratio" : "inputs.brake-raw"] })).toMatchObject({ status: "unavailable" });
    expect((await queryLapTrace({ source, channels: ["no such channel"] })).status).toBe("unavailable");
    expect((await queryCarDynamics({ sources: [source] })).status).toBe("unavailable");
    await rm(path);
  });
});

async function decodeCount(snapshot: LiveLapSnapshot): Promise<number> {
  const result = await readLiveLap(snapshot);
  if (result.status !== "ok") throw new Error(result.reason);
  return result.frameCount;
}

/** Copies the start of a finished lap file, as it was while the lap was still recording. */
async function stagedLap({ reads, directory }: Recording): Promise<{ snapshot: LiveLapSnapshot; path: string }> {
  const early = reads.find(({ role, snapshot, packets }) => role === "active" && packets !== null && packets.length > 200 && !snapshot.complete);
  if (!early) throw new Error("No unfinished lap was read");
  const manifest = JSON.parse(await readFile(join(directory, "capture-manifest.json"), "utf8")) as { chunks: { path: string }[] };
  const chunk = manifest.chunks.find(({ path }) => basename(path) === basename(early.snapshot.path));
  if (!chunk) throw new Error("The lap file is not in the manifest");
  const bytes = (await readFile(resolve(directory, chunk.path))).subarray(0, early.snapshot.writtenBytes);
  const path = join(tmpdir(), `raceiq-live-lap-${crypto.randomUUID()}.bin`);
  await Bun.write(path, bytes);
  const frames = [...iterateSessionCaptureRecords(Buffer.from(bytes))].filter((entry) => entry.kind === "frame");
  const writtenBytes = frames.at(-1)!.endOffset;
  await Bun.write(path, bytes.subarray(0, writtenBytes));
  return { path, snapshot: { ...early.snapshot, path, writtenBytes, candidateStartLocalOffset: null } };
}
