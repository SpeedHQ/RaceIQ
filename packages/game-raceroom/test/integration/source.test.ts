import { mkdtemp, readFile, readdir, rmdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, spyOn, test } from "bun:test";
import { readRaceRoomDumpFramesFromBuffer } from "@raceiq/capture-formats/raceroom/dump";
import { decodeRaceRoomFrame } from "../../src/frame";
import { normalizeRaceRoomFrame } from "../../src/normalizer";
import { R3E, snapshot } from "../snapshot";

function withClock(start: number, run: (advance: (ms: number) => void) => Promise<void>): Promise<void> {
  let now = start;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  return run((ms) => { now += ms; }).finally(() => { clock.mockRestore(); });
}

async function createSource(initial: Buffer | null, options: { raw?: boolean } = {}) {
  const { RaceRoomTelemetrySource } = await import("../../src/source");
  let memory = initial;
  let disconnects = 0;
  let stops = 0;
  const sessions: (string | undefined)[] = [];
  const rawFrames: Buffer[] = [];
  let finishes = 0;
  const tracks: string[] = [];
  const common = {
    reader: {
      readLatest: () => memory === null ? null : Buffer.from(memory),
      disconnect: () => { disconnects++; },
      stop: () => { stops++; },
    },
    finish: async () => { finishes++; },
    registerTrack: async (id: string) => { tracks.push(id); },
  };
  const source = options.raw
    ? new RaceRoomTelemetrySource({
      ...common,
      dispatchRawFrame: async (raw) => {
        rawFrames.push(raw);
        const packet = normalizeRaceRoomFrame(raw);
        if (packet) sessions.push(packet.sessionUID);
      },
    })
    : new RaceRoomTelemetrySource({
      ...common,
      dispatch: async (packet) => { sessions.push(packet.sessionUID); },
    });
  return {
    source,
    sessions,
    rawFrames,
    tracks,
    setMemory(next: Buffer | null) { memory = next; },
    disconnects: () => disconnects,
    stops: () => stops,
    finishes: () => finishes,
  };
}

test("unchanged unpaused frozen telemetry finalizes once and creates no repeated sessions for 30 seconds", async () => {
  await withClock(1_000_000, async (advance) => {
    const harness = await createSource(snapshot(1, 0.25));
    await harness.source.pollOnce();
    expect(harness.sessions).toHaveLength(1);
    expect(harness.finishes()).toBe(0);
    expect(harness.disconnects()).toBe(0);

    for (let elapsed = 16; elapsed <= 30_000; elapsed += 16) {
      advance(16);
      await harness.source.pollOnce();
    }

    expect(harness.sessions).toHaveLength(1);
    expect(harness.finishes()).toBe(1);
    expect(harness.disconnects()).toBe(1);

    await harness.source.stop();
    expect(harness.finishes()).toBe(1);
    expect(harness.stops()).toBe(1);
  });
});

test("other fields changing while the simulation tick is frozen start no session", async () => {
  await withClock(1_500_000, async (advance) => {
    const frozen = snapshot(1, 0.25);
    const harness = await createSource(frozen);
    await harness.source.pollOnce();

    for (let change = 1; change <= 5; change++) {
      advance(3_100);
      await harness.source.pollOnce();
      const flickering = Buffer.from(frozen);
      flickering.writeFloatLE(change / 10, R3E.throttle_raw);
      harness.setMemory(flickering);
      advance(16);
      await harness.source.pollOnce();
    }

    expect(harness.sessions).toHaveLength(1);
    expect(harness.finishes()).toBe(1);
    await harness.source.stop();
  });
});

test("frozen telemetry resumes under a new epoch once the snapshot genuinely advances", async () => {
  await withClock(2_000_000, async (advance) => {
    const harness = await createSource(snapshot(1, 0.25));
    await harness.source.pollOnce();
    expect(harness.sessions).toHaveLength(1);

    advance(3_100);
    await harness.source.pollOnce();
    expect(harness.finishes()).toBe(1);
    expect(harness.disconnects()).toBe(1);

    advance(16);
    await harness.source.pollOnce();
    expect(harness.sessions).toHaveLength(1);

    advance(16);
    harness.setMemory(snapshot(1, 0.3));
    await harness.source.pollOnce();
    expect(harness.sessions).toHaveLength(2);
    expect(harness.sessions[1]).not.toBe(harness.sessions[0]);
    expect(harness.finishes()).toBe(1);

    await harness.source.stop();
    expect(harness.finishes()).toBe(2);
  });
});

test("pause timeout keeps the session alive and resume continues with the same identity", async () => {
  await withClock(3_000_000, async (advance) => {
    const race = snapshot(1, 0.2);
    const harness = await createSource(race, { raw: true });
    await harness.source.pollOnce();
    expect(harness.sessions).toHaveLength(1);

    advance(16);
    const paused = Buffer.from(race);
    paused.writeInt32LE(1, R3E.game_paused);
    harness.setMemory(paused);
    await harness.source.pollOnce();
    expect(harness.sessions).toHaveLength(1);
    expect(harness.finishes()).toBe(0);

    advance(3_100);
    await harness.source.pollOnce();
    expect(harness.finishes()).toBe(0);
    expect(harness.disconnects()).toBe(1);
    expect(harness.rawFrames).toHaveLength(2);

    advance(16);
    await harness.source.pollOnce();
    expect(harness.finishes()).toBe(0);
    expect(harness.disconnects()).toBe(1);
    expect(harness.rawFrames).toHaveLength(2);

    advance(16);
    harness.setMemory(snapshot(1, 0.3));
    await harness.source.pollOnce();
    expect(harness.sessions).toHaveLength(2);
    expect(harness.sessions[1]).toBe(harness.sessions[0]);
    expect(harness.rawFrames).toHaveLength(3);
    expect(harness.finishes()).toBe(0);

    await harness.source.stop();
    expect(harness.finishes()).toBe(1);
  });
});

test("quitting during a long pause ends the session once, and the next game starts another", async () => {
  await withClock(3_500_000, async (advance) => {
    const race = snapshot(1, 0.2);
    const harness = await createSource(race);
    await harness.source.pollOnce();
    const paused = Buffer.from(race);
    paused.writeInt32LE(1, R3E.game_paused);
    harness.setMemory(paused);
    for (let elapsed = 0; elapsed < 600_000; elapsed += 1_000) {
      advance(1_000);
      await harness.source.pollOnce();
    }
    expect(harness.finishes()).toBe(0);

    harness.setMemory(null);
    advance(1_000);
    await harness.source.pollOnce();
    expect(harness.finishes()).toBe(0);
    for (let elapsed = 0; elapsed < 30_000; elapsed += 1_000) {
      advance(1_000);
      await harness.source.pollOnce();
    }
    expect(harness.finishes()).toBe(1);

    harness.setMemory(snapshot(0, 0.1));
    advance(16);
    await harness.source.pollOnce();
    expect(harness.sessions).toHaveLength(2);
    expect(harness.sessions[1]).not.toBe(harness.sessions[0]);
    await harness.source.stop();
    expect(harness.finishes()).toBe(2);
  });
});

test("tick rollback finalizes the old session and a fast restart recovers after stale mapping disconnect", async () => {
  await withClock(4_000_000, async (advance) => {
    const harness = await createSource(snapshot(3, 0.5));
    await harness.source.pollOnce();
    expect(harness.sessions).toHaveLength(1);
    expect(harness.finishes()).toBe(0);

    advance(3_100);
    await harness.source.pollOnce();
    expect(harness.finishes()).toBe(1);
    expect(harness.disconnects()).toBe(1);

    // The reader can still return the old mapping snapshot after disconnect.
    advance(16);
    await harness.source.pollOnce();
    expect(harness.sessions).toHaveLength(1);
    expect(harness.finishes()).toBe(1);
    expect(harness.disconnects()).toBe(1);

    // The restarted game resets simulation ticks below the retained frozen snapshot.
    advance(16);
    harness.setMemory(snapshot(1, 0.1));
    await harness.source.pollOnce();
    expect(harness.sessions).toHaveLength(2);
    expect(harness.sessions[1]).not.toBe(harness.sessions[0]);
    expect(harness.finishes()).toBe(1);
    expect(harness.disconnects()).toBe(1);

    await harness.source.stop();
    expect(harness.finishes()).toBe(2);
  });
});

test("tick rollback during active telemetry finalizes and starts a distinct session", async () => {
  await withClock(5_000_000, async (advance) => {
    const harness = await createSource(snapshot(3, 0.5));
    await harness.source.pollOnce();
    expect(harness.sessions).toHaveLength(1);

    advance(16);
    harness.setMemory(snapshot(1, 0.1));
    await harness.source.pollOnce();
    expect(harness.sessions).toHaveLength(2);
    expect(harness.sessions[1]).not.toBe(harness.sessions[0]);
    expect(harness.finishes()).toBe(1);
    expect(harness.disconnects()).toBe(0);

    await harness.source.stop();
    expect(harness.finishes()).toBe(2);
  });
});

test("menu transition finalizes once and repeated frozen menu telemetry is ignored", async () => {
  await withClock(6_000_000, async (advance) => {
    const race = snapshot(1, 0.2);
    const harness = await createSource(race);
    await harness.source.pollOnce();
    expect(harness.sessions).toHaveLength(1);

    advance(16);
    const menu = Buffer.from(race);
    menu.writeInt32LE(1, R3E.game_in_menus);
    harness.setMemory(menu);
    await harness.source.pollOnce();
    expect(harness.sessions).toHaveLength(1);
    expect(harness.finishes()).toBe(1);

    for (let elapsed = 0; elapsed <= 30_000; elapsed += 16) {
      advance(16);
      await harness.source.pollOnce();
    }
    expect(harness.sessions).toHaveLength(1);
    expect(harness.finishes()).toBe(1);
    expect(harness.disconnects()).toBe(1);

    advance(16);
    harness.setMemory(snapshot(1, 0.3));
    await harness.source.pollOnce();
    expect(harness.sessions).toHaveLength(2);
    expect(harness.sessions[1]).not.toBe(harness.sessions[0]);
    expect(harness.finishes()).toBe(1);

    await harness.source.stop();
    expect(harness.finishes()).toBe(2);
  });
});

test("dump recorder conserves genuine frames through freeze, pause and shutdown", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raceiq-raceroom-source-recorder-"));
  const { RaceRoomTelemetrySource } = await import("../../src/source");
  try {
    await withClock(7_000_000, async (advance) => {
      const first = snapshot(1, 0.2);
      const second = snapshot(1, 0.3);
      const paused = Buffer.from(second);
      paused.writeInt32LE(1, R3E.game_paused);
      const resumed = snapshot(1, 0.4);
      const sessions: (string | undefined)[] = [];
      let finishes = 0;
      let memory: Buffer | null = first;
      const source = new RaceRoomTelemetrySource({
        dump: true,
        dumpDirectory: directory,
        reader: {
          readLatest: () => memory === null ? null : Buffer.from(memory),
          disconnect: () => {},
          stop: () => {},
        },
        dispatch: async (packet) => { sessions.push(packet.sessionUID); },
        finish: async () => { finishes++; },
      });
      source.start();
      try {
        await source.pollOnce();
        expect(sessions).toHaveLength(1);
        advance(3_100);
        await source.pollOnce();
        expect(sessions).toHaveLength(1);
        expect(finishes).toBe(1);

        // Repeated frozen snapshots after timeout are neither recorded nor dispatched.
        advance(16);
        await source.pollOnce();
        advance(16);
        memory = second;
        await source.pollOnce();
        expect(sessions).toHaveLength(2);
        expect(finishes).toBe(1);

        advance(16);
        memory = paused;
        await source.pollOnce();
        expect(sessions).toHaveLength(2);
        expect(finishes).toBe(1);

        advance(3_100);
        await source.pollOnce();
        expect(sessions).toHaveLength(2);
        expect(finishes).toBe(1);

        advance(16);
        await source.pollOnce();
        advance(16);
        memory = resumed;
        await source.pollOnce();
        expect(sessions).toHaveLength(3);
        expect(sessions[2]).toBe(sessions[1]);
        expect(finishes).toBe(1);
      } finally {
        await source.stop();
      }
      expect(finishes).toBe(2);

      const files = await readdir(directory);
      expect(files).toHaveLength(1);
      const bytes = await readFile(join(directory, files[0]!));
      expect(bytes.readUInt32LE(12)).toBe(4);
      const records = [...readRaceRoomDumpFramesFromBuffer(bytes)];
      expect(records.map(record => decodeRaceRoomFrame(record)?.memory)).toEqual([first, second, paused, resumed]);
    });
  } finally {
    for (const file of await readdir(directory).catch(() => [])) await unlink(join(directory, file));
    await rmdir(directory);
  }
});
