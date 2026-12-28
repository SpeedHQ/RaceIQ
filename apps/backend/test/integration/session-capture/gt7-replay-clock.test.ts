import { expect, test } from "bun:test";
import { readFile, writeFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeFrameLength } from "@raceiq/capture-formats/session/framing";
import { parseRawLapFrames } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { computeLapSegmentStats, steerScaleFor } from "@raceiq/backend-core/lap-analysis/metrics";
import { processLap } from "@raceiq/analysis-core/racing/analysis/laps/insights/process";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "../../../src/games/init";
import { createLiveGameParserCodec } from "../../../src/session-capture/live-game-codecs";

test("GT7 raw lap replay restores recorder timestamps, not decode wall time", async () => {
  initGameAdapters(true);
  initServerGameAdapters(true);
  const frame = await readFile(new URL("../../../../../packages/game-gt7/test/fixtures/gt7-format-c-packet.udp", import.meta.url));
  const dir = await mkdtemp(join(tmpdir(), "raceiq-gt7-clock-"));
  try {
    const rawFile = join(dir, "lap.bin");
    const times = [1_798_248_580_235, 1_798_248_580_251, 1_798_248_580_267];
    await writeFile(rawFile, Buffer.concat(times.flatMap(time => [encodeFrameLength(frame.length, time), frame])));
    const packets = await parseRawLapFrames({ rawFile, source: null, gameId: "gt7", carId: "2184", trackId: "unknown", captureFormatVersion: 1 }, 0, times.length);
    expect(packets.map(packet => packet.TimestampMS)).toEqual(times);
    expect(packets.map(packet => packet.extendedRaceIQ?.frameTimeMs)).toEqual(times);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("GT7 analysis uses driving lap time and ignores paused snapshots", async () => {
  initGameAdapters(true);
  initServerGameAdapters(true);
  const frame = await readFile(new URL("../../../../../packages/game-gt7/test/fixtures/gt7-format-c-packet.udp", import.meta.url));
  const codec = createLiveGameParserCodec("gt7");
  const basis = codec.parseFrame(frame, codec.createState(), 1000)!;
  const withTime = (clock: number, timestamp: number, distance: number) => ({
    ...basis, CurrentLap: clock, TimestampMS: timestamp, DistanceTraveled: distance,
  });
  const packets = [
    withTime(0, 1000, 0),
    withTime(1, 2000, 10),
    { ...withTime(1, 30_000, 10), gt7: { ...basis.gt7!, paused: true as const } },
    withTime(2, 31_000, 20),
    withTime(3, 32_000, 30),
  ];
  const processed = processLap(packets, "gt7");
  expect(processed.sourceIndices).toEqual([0, 1, 3, 4]);
  expect(processed.packets.map(packet => packet.CurrentLap)).toEqual([0, 1, 2, 3]);
  const segment = { type: "corner" as const, name: "Test zone", startFrac: 0, endFrac: 1 };
  // A segment's end is exclusive, leaving the last sample for the next window.
  expect(computeLapSegmentStats(packets, [segment], steerScaleFor("gt7"))[0]?.timeSec).toBe(2);
  expect(computeLapSegmentStats([packets[0]!, packets[3]!, packets[1]!], [segment], steerScaleFor("gt7"))).toEqual([]);
});
