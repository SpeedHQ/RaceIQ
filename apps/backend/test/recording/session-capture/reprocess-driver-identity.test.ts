import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import { prepareOnlineLapRecording } from "@raceiq/backend-core/session-capture/online-recording-producer";
import { reprocessSession } from "@raceiq/backend-core/session-capture/reprocess";
import { db } from "@raceiq/db";
import { claimLocalAccountOwner } from "@raceiq/db/local-account-queries";
import { laps } from "@raceiq/db/schema";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { initServerGameAdapters } from "../../../src/games/init";
import { recordCapture, type RecordedCapture, recordingFrames } from "../../support/session-capture/record-capture";

initGameAdapters();
initServerGameAdapters();

const SESSION_TIME_OFFSET = 15;
const F1_FIXTURE = "packages/test-fixtures/artifacts/sessions/f1-2025-2026-04-09T21-34-10-190Z.bin.gz";
/** The recording holds no arrival times, so the steps of the game's own session clock stand in for them. */
async function* f1Frames() {
  let frameTimeMs = Date.UTC(2026, 0, 1);
  let previous = 0;
  for await (const { frame } of recordingFrames("f1-2025", F1_FIXTURE)) {
    const sessionMs = Math.round(frame.readFloatLE(SESSION_TIME_OFFSET) * 1000);
    const step = sessionMs - previous;
    if (step > 0 && step < 1000) frameTimeMs += step;
    previous = sessionMs;
    yield { frame, frameTimeMs };
  }
}

const EVO_FIXTURE = "packages/test-fixtures/artifacts/sessions/session-ac-evo-mid-2026-04-21T20-24-34-810Z.bin.gz";
async function* evoFrames() {
  let index = 0;
  for await (const { frame } of recordingFrames("ac-evo", EVO_FIXTURE)) yield { frame, frameTimeMs: Date.UTC(2026, 0, 1) + Math.round((index++ * 1000) / 60) };
}

const identityOf = async (lapId: number) => (await db.select({
  attribution: laps.driverAttribution, stints: laps.driverAttributionStints, clock: laps.sourceClockDomain, startMs: laps.sourceLapStartMs, endMs: laps.sourceLapEndMs,
}).from(laps).where(eq(laps.id, lapId)).get())!;
const NO_IDENTITY = { attribution: "Unknown", stints: null, clock: null, startMs: null, endMs: null } as const;

beforeAll(() => claimLocalAccountOwner("a2345678-1234-5678-9abc-def012345678"));

describe.each([["f1-2025", f1Frames, 4], ["ac-evo", evoFrames, 3]] as const)("reprocessing %s", (gameId, frames, lapLimit) => {
  let capture: RecordedCapture;
  let sessionId: number;
  let own: number[];

  beforeAll(async () => {
    capture = await recordCapture(gameId, frames(), { lapLimit, sourceOrigin: { kind: "native_capture" } });
    const rows = await db.select({ id: laps.id, sessionId: laps.sessionId, attribution: laps.driverAttribution }).from(laps).all();
    const recorded = rows.filter(({ id }) => capture.laps.some(({ lapId }) => lapId === id));
    sessionId = recorded.at(-1)!.sessionId;
    own = recorded.filter((lap) => lap.sessionId === sessionId && lap.attribution === "Self").map(({ id }) => id);
    expect(own.length).toBeGreaterThanOrEqual(2);
  }, 120_000);
  afterAll(() => capture.dispose());

  test("keeps the driver of laps that did not move", async () => {
    const before = await Promise.all(own.map(identityOf));
    await reprocessSession(sessionId);
    expect(await Promise.all(own.map(identityOf))).toEqual(before);
    if (gameId === "f1-2025") expect((await prepareOnlineLapRecording(own[1]!)).lapId).toBe(own[1]!);
  }, 60_000);

  test("never makes the lap of an unknown or another driver yours", async () => {
    const [first, second] = own as [number, number];
    const known = await Promise.all([identityOf(first), identityOf(second)]);
    const store = (id: number, { attribution, stints, clock, startMs, endMs }: Awaited<ReturnType<typeof identityOf>>) => db.update(laps).set({
      driverAttribution: attribution, driverAttributionStints: stints, sourceClockDomain: clock, sourceLapStartMs: startMs, sourceLapEndMs: endMs,
    }).where(eq(laps.id, id));
    await store(first, NO_IDENTITY);
    await store(second, { ...known[1], attribution: "Other" });
    await reprocessSession(sessionId);
    expect(await identityOf(first)).toEqual(NO_IDENTITY);
    expect((await identityOf(second)).attribution).toBe("Other");
    await store(first, known[0]);
    await store(second, known[1]);
  }, 60_000);

  test("forgets the driver of a lap that moved, and only of that lap", async () => {
    const [kept, moved] = own as [number, number];
    const before = await identityOf(kept);
    const { lapNumber } = (await db.select({ lapNumber: laps.lapNumber }).from(laps).where(eq(laps.id, moved)).get())!;
    const game = getServerGame(gameId);
    const createLapDetector = game.createLapDetector.bind(game);
    const detector = spyOn(game, "createLapDetector").mockImplementation((options) => {
      const insertLap = options.db.insertLap.bind(options.db);
      options.db.insertLap = (...args) => {
        if (args[1] === lapNumber) args[5] -= 500;
        return insertLap(...args);
      };
      return createLapDetector(options);
    });
    try { await reprocessSession(sessionId); } finally { detector.mockRestore(); }
    expect(await identityOf(moved)).toEqual(NO_IDENTITY);
    expect(await identityOf(kept)).toEqual(before);
  }, 60_000);
});
