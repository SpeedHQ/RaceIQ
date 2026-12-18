import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { CapturingDbAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { LapDetector } from "@raceiq/game-sdk/lap-detection/detector";
import { initServerGameAdapters } from "../../src/games/init";
import { createLiveGameParserCodec } from "../../src/session-capture/live-game-codecs";

test("GT7 live checkpoint restores the next frame and attributes a resolved track to the session", async () => {
  initGameAdapters(true);
  initServerGameAdapters(true);
  const frame = await readFile(new URL("../../../../packages/game-gt7/test/fixtures/gt7-format-c-packet.udp", import.meta.url));
  const codec = createLiveGameParserCodec("gt7");
  const state = codec.createState();
  const first = codec.parseFrame(frame, state, 1000)!;
  const restored = codec.restoreState(codec.captureState(state));
  expect(codec.parseFrame(frame, restored, 1100)).toEqual(codec.parseFrame(frame, state, 1100));

  const db = new CapturingDbAdapter();
  const detector = new LapDetector({ db, bypassPacketRateFilter: true });
  await detector.feed(first);
  expect(db.sessions[0]).toMatchObject({ gameId: "gt7", carId: "2184", trackId: "unknown", sessionType: "time-trial" });
  await detector.feed({ ...first, trackId: "deep-forest", LapNumber: 2, TimestampMS: 1200 });
  expect(db.sessions[0]).toMatchObject({ carId: "2184", trackId: "deep-forest" });
  expect(detector.session?.trackId).toBe("deep-forest");
  await detector.finalizeCurrentSession();
});
