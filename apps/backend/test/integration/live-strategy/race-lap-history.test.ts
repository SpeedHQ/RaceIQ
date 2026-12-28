import { afterAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { CapturingDbAdapter, NullSessionRecorderAdapter, NullWsAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { GapLapHistory } from "@raceiq/backend-core/live-strategy/gap-lap-history";
import { RaceLapHistory } from "@raceiq/backend-core/live-strategy/race-lap-history";
import { LiveTelemetryPipeline, stopMaintenanceTasks } from "@raceiq/backend-core/telemetry/live-pipeline";
import { META_FRAME_MAGIC } from "@raceiq/capture-formats/session/framing";
import type { RaceEventV1 } from "@raceiq/live-engineer-core/race-events/contracts";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { initServerGameAdapters } from "../../../src/games/init";

initGameAdapters();
initServerGameAdapters();

afterAll(() => stopMaintenanceTasks());

const FIXTURE = "packages/test-fixtures/artifacts/sessions/f1-2025-2026-04-22T11-42-43-029Z.bin.gz";

function recorder() {
  const gaps = new GapLapHistory();
  const race = new RaceLapHistory();
  const observe = (lap: number, over: Record<string, unknown> = {}): void => {
    const packet = { gameId: "fm-2023", IsRaceOn: 1, LapNumber: lap, CurrentLap: 0, TimestampMS: lap * 90_000, RacePosition: 4, ...over } as unknown as TelemetryPacket;
    race.observe(packet, gaps.observe(packet));
  };
  return { race, observe };
}

test("a game without rival data still records the player's position", () => {
  const { race, observe } = recorder();
  observe(1);
  observe(2, { RacePosition: 3 });
  expect(race.laps).toEqual([{ lap: 1, caution: false, cars: [{ carId: "player", isPlayer: true, position: 3, classPosition: null, inPit: null, pitted: false }] }]);
});

test("reports when the recording joined a running session", () => {
  const joined = recorder();
  expect(joined.race.recordingStart).toBeNull();
  joined.observe(7, { CurrentLap: 31 });
  expect(joined.race.recordingStart).toEqual({ lap: 7, lapTimeS: 31, joinedMidSession: true });
  const fromStart = recorder();
  fromStart.observe(1);
  expect(fromStart.race.recordingStart?.joinedMidSession).toBe(false);
  fromStart.race.reset();
  expect(fromStart.race.recordingStart).toBeNull();
});

test("a flashback replaces the lap it repeats", () => {
  const { race, observe } = recorder();
  observe(1);
  observe(2);
  observe(3, { RacePosition: 5 });
  observe(2);
  observe(3, { RacePosition: 2 });
  expect(race.laps.map(({ lap, cars }) => [lap, cars[0]!.position])).toEqual([[1, 4], [2, 2]]);
});

test("records an event once while it repeats, with its lap", () => {
  const { race, observe } = recorder();
  const event = (sessionTimeMs: number) => ({ events: [{ family: "FlagsMonitor", eventKey: "yellow", payload: {}, sessionTimeMs } as unknown as RaceEventV1] });
  observe(3);
  race.onEvents(event(1000));
  race.onEvents(event(4000));
  race.onEvents(event(8000));
  race.onEvents(event(20_000));
  expect(race.events.map(({ lap, sessionTimeMs }) => [lap, sessionTimeMs])).toEqual([[3, 1000], [3, 20_000]]);
});

test("a recorded F1 race gives the positions and gaps of the raw grid", async () => {
  const buf = Buffer.from(gunzipSync(readFileSync(FIXTURE)));
  let offset = buf.length >= 8 && buf.readUInt32LE(0) === META_FRAME_MAGIC ? 8 + buf.readUInt32LE(4) : 0;
  const serverGame = getServerGame("f1-2025");
  const parserState = serverGame.createParserState?.() ?? null;
  const pipeline = new LiveTelemetryPipeline(new CapturingDbAdapter(), new NullWsAdapter(), { bypassPacketRateFilter: true, skipHistorySeeding: true, skipDevState: true, recorder: new NullSessionRecorderAdapter() });
  const expected: { lap: number; position: number; gapToCarAhead: number }[] = [];
  let lastLap: number | null = null;
  while (offset + 4 <= buf.length) {
    const length = buf.readUInt32LE(offset);
    if (offset + 4 + length > buf.length) break;
    const packet = serverGame.tryParse(buf.subarray(offset + 4, offset + 4 + length), parserState);
    offset += 4 + length;
    if (!packet) continue;
    await pipeline.processPacket(packet);
    if (lastLap !== null && packet.LapNumber > lastLap) {
      const player = packet.f1!.grid.find(({ isPlayer }) => isPlayer)!;
      expected.push({ lap: lastLap, position: player.position, gapToCarAhead: player.gapToCarAhead });
    }
    lastLap = packet.LapNumber;
  }

  const { gaps, race, sections, reference } = pipeline.sessionHistory;
  expect(expected.length).toBeGreaterThan(2);
  expect(race.laps.map(({ lap, cars }) => ({ lap, position: cars.find(({ isPlayer }) => isPlayer)!.position }))).toEqual(expected.map(({ lap, position }) => ({ lap, position })));
  gaps.crossings.forEach(({ field, gaps: signedGaps }, index) => {
    const ahead = field.cars.find(({ position }) => position === expected[index]!.position - 1)!;
    expect(signedGaps.get(ahead.id)).toBeCloseTo(expected[index]!.gapToCarAhead, 9);
  });
  expect(sections.laps.length).toBeGreaterThan(1);
  for (const { lapTimeS, segmentTimes } of sections.laps) {
    const total = segmentTimes.reduce<number>((sum, time) => sum + time!, 0);
    expect(Math.abs(total - lapTimeS)).toBeLessThan(0.05);
  }
  expect(reference.referenceTrace()?.lapTimeS).toBe(sections.sessionBest!.lapTimeS);
}, 180_000);
