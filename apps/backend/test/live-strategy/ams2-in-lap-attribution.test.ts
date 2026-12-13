import { describe, expect, test } from "bun:test";
import { readAMS2DumpFrames } from "@raceiq/capture-formats/ams2/dump";
import { registerServerGame } from "@raceiq/game-sdk/games/registry";
import type { LapCompleteEvent } from "@raceiq/game-sdk/lap-detection/types";
import { ams2ServerAdapter } from "@raceiq/game-ams2";
import { StrategyRebuild } from "@raceiq/race-strategy/server";
import type { StintSummary } from "@raceiq/shared/racing/live/strategy";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { registerGame } from "@raceiq/shared/games/registry";
import { materializeRawFixture } from "@raceiq/test-support/data/materialize-recording-fixtures";

registerServerGame(ams2ServerAdapter);
registerGame(ams2ServerAdapter);

/** Official five-lap AMS2 race with one manual pit stop (in-lap 3, out-lap 4). */
const FIXTURE_INDEX = "packages/test-fixtures/artifacts/sessions/ams2-race-pit-stop/fixture.json";

let cached: Promise<StintSummary[]> | undefined;
function rebuiltStints(): Promise<StintSummary[]> {
  return cached ??= (async () => {
    const rawPath = await materializeRawFixture(FIXTURE_INDEX);
    const parserState = ams2ServerAdapter.createParserState();
    const rebuild = new StrategyRebuild(1, "local-player", new Date().toISOString());
    let pending: TelemetryPacket[] = [];
    let previous: TelemetryPacket | null = null;
    for await (const frame of readAMS2DumpFrames(rawPath)) {
      const packet = ams2ServerAdapter.tryParse(frame, parserState);
      if (!packet) continue;
      rebuild.ensure(packet);
      // AMS2 keeps the in-lap's number until the car leaves the pit lane, so the lap only completes
      // when the counter advances; this mirrors the source-backed detector's lap-close timing.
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

describe("AMS2 recorded in-lap attribution", () => {
  test("the completed in-lap stays with the outgoing stint across a pit stop", async () => {
    const stints = await rebuiltStints();
    // The in-lap (3) belongs to the stint the car entered the pit with; the out-lap (4) opens the next.
    expect(stints.map((stint) => [stint.firstLapNumber, stint.lastLapNumber, stint.completedLaps]))
      .toEqual([[1, 3, 3], [4, 5, 2]]);
    expect(stints[0]!.boundary.reason).toBe("refill");
    expect(stints[1]!.boundary.reason).toBe("recording-ended");
  });
});
