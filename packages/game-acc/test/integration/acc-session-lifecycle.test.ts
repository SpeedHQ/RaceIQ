import { registerGame } from "@raceiq/shared/games/registry";
import { accServerAdapter } from "../../src/index";
import { registerServerGame } from "@raceiq/game-sdk/games/registry";
/**
 * ACC session lifecycle tests.
 *
 * Regression 1: launching ACC at the main menu bricked the shared-memory
 * reader. `StatusCheckProcessor` called `onDisconnect()` the moment it saw
 * `status == AC_OFF`, tearing the reader down with no path to reconnect.
 * Entering a race afterwards produced zero packets — UI stuck on "Waiting".
 *
 * Regression 2: sessions never ended when the user exited to the main menu
 * while the game process stayed alive. Mirror of the AC Evo fix.
 */
import { describe, test, expect, afterAll } from "bun:test";
import { CapturingDbAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports"
import { LapDetectorAcc } from "../../src/lap-detector"
import { TripletPipeline } from "@raceiq/game-kunos/triplet-pipeline";
import { ParsingProcessor, StatusCheckProcessor } from "../../src/processors";
import { GRAPHICS, AC_STATUS, STATIC } from "@raceiq/capture-formats/acc/structs";
import { stopMaintenanceTasks } from "@raceiq/backend-core/telemetry/live-pipeline"
import { readKunosFrames } from "@raceiq/capture-formats/kunos/dump";
import { parseAccBuffers } from "../../src/parser";

registerGame(accServerAdapter);
registerServerGame(accServerAdapter);

afterAll(() => stopMaintenanceTasks());

const ACC_FIXTURE = "packages/test-fixtures/artifacts/sessions/acc-2026-04-10T02-55-22-777Z.bin.gz";

describe("ACC lap detector — session re-created on race re-entry", () => {
  test("a quick practice-to-practice track switch rotates once without waiting for silence", async () => {
    const first = readKunosFrames("acc", ACC_FIXTURE)[0];
    const db = new CapturingDbAdapter();
    const detector = new LapDetectorAcc({ db });
    const parser = new ParsingProcessor(-1, -1, packet => detector.feed(packet));
    const pipeline = new TripletPipeline();
    pipeline.register(new StatusCheckProcessor(), parser);
    async function feed(track: string, status: number) {
      const graphics = Buffer.from(first.graphics);
      graphics.writeInt32LE(status, GRAPHICS.status.offset);
      const staticData = Buffer.from(first.staticData);
      staticData.fill(0, STATIC.track.offset, STATIC.track.offset + STATIC.track.size);
      staticData.write(track, STATIC.track.offset, STATIC.track.size, "utf16le");
      await pipeline.process({ physics: first.physics, graphics, staticData });
    }
    await feed("monza", AC_STATUS.AC_LIVE);
    const monza = detector.session!.sessionId;
    expect(detector.session!.trackId).toBe("0");
    await feed("", AC_STATUS.AC_OFF);
    await feed("spa", AC_STATUS.AC_LIVE);
    const spa = detector.session!.sessionId;
    expect(spa).not.toBe(monza);
    expect(detector.session!.trackId).toBe("6");
    await feed("", AC_STATUS.AC_LIVE);
    await feed("spa", AC_STATUS.AC_LIVE);
    expect(detector.session!.sessionId).toBe(spa);
    expect(db.sessions).toHaveLength(2);
  });

  test("menu → race → menu → race produces two distinct sessions", async () => {
    // Regression: after the ACC fix, leaving a race to the main menu ends the
    // session (stale timer after 10s of silence). Re-entering a race must
    // immediately create a fresh session — not revive the old one or stay
    // "in waiting" forever.
    const frames = readKunosFrames("acc", ACC_FIXTURE);
    expect(frames.length).toBeGreaterThan(0);
    const first = frames[0];
    const packet = parseAccBuffers(first.physics, first.graphics, first.staticData, {
      carId: "1",
      trackId: "1",
    });
    expect(packet).not.toBeNull();

    const db = new CapturingDbAdapter();
    const detector = new LapDetectorAcc({ db });
    const originalNow = Date.now, start = originalNow();
    try {
      // Race 1
      Date.now = () => start;
      await detector.feed(packet!);
      expect(detector.session).not.toBeNull();
      const firstSid = detector.session!.sessionId;

      // User exits to main menu → 10s silence → session finalised
      Date.now = () => start + 11_000;
      await detector.flushStaleLap();
      expect(detector.session).toBeNull();
      Date.now = originalNow;

      // User enters a new race → detector must create a fresh session on the
      // very next packet, not leave the app in "Waiting" limbo.
      await detector.feed(packet!);
      expect(detector.session).not.toBeNull();
      expect(detector.session!.sessionId).not.toBe(firstSid);
      expect(db.sessions.length).toBe(2);
    } finally {
      Date.now = originalNow;
    }
  });
  test("session-start callback failure does not create a duplicate session on next packet", async () => {
    const first = readKunosFrames("acc", ACC_FIXTURE)[0];
    const packet = parseAccBuffers(first.physics, first.graphics, first.staticData, {
      carId: "1",
      trackId: "1",
    });
    expect(packet).not.toBeNull();

    const db = new CapturingDbAdapter();
    let starts = 0;
    const detector = new LapDetectorAcc({
      db,
      callbacks: {
        onSessionStart: () => {
          starts++;
          if (starts === 1) throw new Error("session callback failed");
        },
      },
    });

    await expect(detector.feed(packet!)).rejects.toThrow("session callback failed");
    expect(detector.session).not.toBeNull();
    await detector.feed(packet!);
    expect(db.sessions).toHaveLength(1);
    expect(starts).toBe(1);
    await detector.finalizeCurrentSession();
  });
});

describe("ACC lap detector — session lifecycle", () => {
  test("records game-reported session modes, including hotlap and unknown", async () => {
    const first = readKunosFrames("acc", ACC_FIXTURE)[0];
    for (const [ordinal, expected] of [
      [0, "practice"], [1, "qualifying"], [2, "race"], [3, "hotlap"],
      [4, "time-attack"], [5, "drift"], [6, "drag"], [7, "hot-stint"],
      [8, "hotlap-superpole"], [-1, "unknown"], [99, "unknown"],
    ] as const) {
      const graphics = Buffer.from(first.graphics);
      graphics.writeInt32LE(ordinal, GRAPHICS.session.offset);
      const packet = parseAccBuffers(first.physics, graphics, first.staticData, {
        carId: "1",
        trackId: "1",
      });
      const db = new CapturingDbAdapter();
      await new LapDetectorAcc({ db }).feed(packet!);
      expect(db.sessions[0].sessionType).toBe(expected);
    }
  });
  test("exposes documented penalty enums and retains native penalty seconds", () => {
    const first = readKunosFrames("acc", ACC_FIXTURE)[0];
    const parsePenalty = (code: number, seconds: number) => {
      const graphics = Buffer.from(first.graphics);
      graphics.writeInt32LE(code, GRAPHICS.penalty.offset);
      graphics.writeFloatLE(seconds, GRAPHICS.penaltyTime.offset);
      return parseAccBuffers(first.physics, graphics, first.staticData, {
        carId: "1",
        trackId: "1",
      })!.acc!;
    };

    expect(parsePenalty(0, 0)).toMatchObject({
      penalty: 0,
      penaltyType: "none",
      penaltyTime: 0,
    });
    expect(parsePenalty(1, 10.25)).toMatchObject({
      penalty: 1,
      penaltyType: "drive-through-cutting",
      penaltyTime: 10.25,
    });
    expect(parsePenalty(22, 4.5)).toMatchObject({
      penalty: 22,
      penaltyType: "disqualified-wrong-way",
      penaltyTime: 4.5,
    });
    expect(parsePenalty(18, 0)).toMatchObject({
      penalty: 18,
      penaltyType: "disqualified-wrong-way-old",
      penaltyTime: 0,
    });
    expect(parsePenalty(777, 0)).toMatchObject({
      penalty: 777,
      penaltyType: "unknown",
    });
    expect(parsePenalty(0, 9.75).penaltyTime).toBe(9.75);
  });

  test("flushStaleLap finalises session after 10s silence", async () => {
    const frames = readKunosFrames("acc", ACC_FIXTURE);
    expect(frames.length).toBeGreaterThan(0);

    const first = frames[0];
    const packet = parseAccBuffers(first.physics, first.graphics, first.staticData, {
      carId: "1",
      trackId: "1",
    });
    expect(packet).not.toBeNull();

    const db = new CapturingDbAdapter();
    const detector = new LapDetectorAcc({ db });
    const originalNow = Date.now, start = originalNow();
    try {
      Date.now = () => start;
      await detector.feed(packet!);
      expect(detector.session).not.toBeNull();

      Date.now = () => start + 5_000;
      await detector.flushStaleLap();
      expect(detector.session).not.toBeNull();

      Date.now = () => start + 11_000;
      await detector.flushStaleLap();
    } finally {
      Date.now = originalNow;
    }
    expect(detector.session).toBeNull();

    await detector.feed(packet!);
    expect(detector.session).not.toBeNull();
    expect(db.sessions.length).toBeGreaterThanOrEqual(2);

    await detector.finalizeCurrentSession();
    expect(detector.session).toBeNull();
  });
});
