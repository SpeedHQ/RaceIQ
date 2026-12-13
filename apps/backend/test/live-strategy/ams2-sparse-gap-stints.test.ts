import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { readAMS2DumpFrames } from "@raceiq/capture-formats/ams2/dump";
import { registerServerGame } from "@raceiq/game-sdk/games/registry";
import type { LapCompleteEvent } from "@raceiq/game-sdk/lap-detection/types";
import { ams2ServerAdapter } from "@raceiq/game-ams2";
import { StrategyBoundary, StrategyBoundaryTracker, StrategyRebuild } from "@raceiq/race-strategy/server";
import type { StintSummary } from "@raceiq/shared/racing/live/strategy";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { registerGame } from "@raceiq/shared/games/registry";

registerServerGame(ams2ServerAdapter);
registerGame(ams2ServerAdapter);

/** Practice → sparse qualifying → race weekend whose sparse session samples frames >5 s apart. */
const FIXTURE = resolve(import.meta.dir, "../../../../packages/test-fixtures/artifacts/sessions/ams2-weekend-sparse-qualifying.bin.gz");

let cached: Promise<StintSummary[]> | undefined;
function rebuiltStints(): Promise<StintSummary[]> {
  return cached ??= (async () => {
    const parserState = ams2ServerAdapter.createParserState();
    const rebuild = new StrategyRebuild(1, "local-player", new Date().toISOString());
    let pending: TelemetryPacket[] = [];
    let previous: TelemetryPacket | null = null;
    for await (const frame of readAMS2DumpFrames(FIXTURE)) {
      const packet = ams2ServerAdapter.tryParse(frame, parserState);
      if (!packet) continue;
      rebuild.ensure(packet);
      // Close a lap when the counter advances, mirroring the source-backed detector's lap-close timing.
      if (previous && packet.LapNumber > previous.LapNumber) {
        rebuild.prepare({ lapNumber: previous.LapNumber, packets: pending, lapDistStart: 0,
          lapTime: previous.LastLap || 0, isValid: true, classification: null, sectors: null } as unknown as LapCompleteEvent);
        pending = [];
      }
      rebuild.observe(packet);
      pending.push(packet);
      previous = packet;
    }
    rebuild.finish();
    return rebuild.summaries();
  })();
}

describe("AMS2 sparse-capture stint boundaries", () => {
  test("only bounded moving qualifying replay steps qualify for the gap exception", () => {
    const start = { gameId: "ams2", sessionUID: "qualifying", ams2: { sessionType: "qualifying", inPits: false },
      TimestampMS: 0, LapNumber: 2, Speed: 24, DistanceTraveled: 100, Fuel: 20 } as TelemetryPacket;
    const end = { ...start, TimestampMS: 8_000, DistanceTraveled: 290, Fuel: 19.9 };
    const replay = new StrategyBoundaryTracker("replay");
    replay.observe({ ...start, TimestampMS: -16 }, start);
    expect(replay.observe(start, end)).toBe(StrategyBoundary.Gap);
    replay.observe({ ...start, TimestampMS: -1000 }, start);
    expect(replay.observe(start, end)).toBe(0);
    expect(new StrategyBoundaryTracker().observe(start, end)).toBe(StrategyBoundary.Gap);
    for (const change of [{ TimestampMS: 120_000 }, { Speed: 0 }, { LapNumber: 1 }, { LapNumber: 4 },
      { sessionUID: "different" }, { Fuel: 25 }, { DistanceTraveled: 100 }, { ams2: { ...start.ams2!, sessionType: "race" as const } }]) {
      expect(replay.observe(start, { ...end, ...change }) & StrategyBoundary.Gap).toBeTruthy();
    }
  });

  test("sparse qualifying stays intact between the two session resets", async () => {
    const stints = await rebuiltStints();
    // The race resets lap 5 to 1, then replaces tires 48 ms later. Preserve both real boundaries.
    expect(stints.map((stint) => stint.boundary.reason)).toEqual(["source-gap", "source-gap", "tire-replacement", "recording-ended"]);
    expect(stints.map((stint) => stint.completedLaps)).toEqual([3, 4, 0, 5]);
  });
});
