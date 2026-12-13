import { describe, expect, test } from "bun:test";
import { readAMS2DumpFrames } from "@raceiq/capture-formats/ams2/dump";
import { registerServerGame } from "@raceiq/game-sdk/games/registry";
import { ams2ServerAdapter } from "@raceiq/game-ams2";
import { StrategyBoundary, StrategyBoundaryTracker, strategyBoundaryReason } from "@raceiq/race-strategy/server";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { registerGame } from "@raceiq/shared/games/registry";
import { materializeRawFixture } from "@raceiq/test-support/data/materialize-recording-fixtures";

registerServerGame(ams2ServerAdapter);
registerGame(ams2ServerAdapter);

/** Dense AMS2 race capture whose single stationary refuel jitters the odometer by sub-millimetre amounts. */
const FIXTURE_INDEX = "packages/test-fixtures/artifacts/sessions/ams2-invalid-finish-pit-timer-clear/fixture.json";

let cached: Promise<TelemetryPacket[]> | undefined;
function recordedPackets(): Promise<TelemetryPacket[]> {
  return cached ??= (async () => {
    const rawPath = await materializeRawFixture(FIXTURE_INDEX);
    const parserState = ams2ServerAdapter.createParserState();
    const packets: TelemetryPacket[] = [];
    for await (const frame of readAMS2DumpFrames(rawPath)) {
      const packet = ams2ServerAdapter.tryParse(frame, parserState);
      if (packet) packets.push(packet);
    }
    return packets;
  })();
}

/** Drive one tracker over consecutive packets and return every boundary keyed by its reason. */
function boundaryCounts(tracker: StrategyBoundaryTracker, packets: readonly TelemetryPacket[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (let index = 1; index < packets.length; index++) {
    const boundary = tracker.observe(packets[index - 1]!, packets[index]!);
    if (!boundary) continue;
    const reason = strategyBoundaryReason(boundary);
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  return counts;
}

function fuelBoundaries(tracker: StrategyBoundaryTracker, packets: readonly TelemetryPacket[]): number {
  let count = 0;
  for (let index = 1; index < packets.length; index++) {
    if (tracker.observe(packets[index - 1]!, packets[index]!) & StrategyBoundary.Fuel) count++;
  }
  return count;
}

describe("AMS2 recorded refuel boundaries", () => {
  test("a continuous stationary refuel coalesces to one refill boundary", async () => {
    const packets = await recordedPackets();
    expect(packets.length).toBeGreaterThan(20_000);

    // Before the fix, sub-millimetre odometer jitter cleared the refuel-coalescing flag on every
    // frame, so each cumulative 0.25 L rise became its own boundary (21 in this recording).
    const counts = boundaryCounts(new StrategyBoundaryTracker(), packets);
    expect([...counts.entries()]).toEqual([["refill", 1]]);
  });

  test("separate legitimate refueling stops remain distinct", async () => {
    const packets = await recordedPackets();
    const tracker = new StrategyBoundaryTracker();
    expect(fuelBoundaries(tracker, packets)).toBe(1);

    // After the recorded refuel the car drove a full lap, so the next stationary refuel is a new stop.
    const last = packets.at(-1)!;
    const continuation: TelemetryPacket[] = [last];
    let timestamp = last.TimestampMS;
    let distance = last.DistanceTraveled;
    let fuel = last.Fuel;
    for (let step = 0; step < 40; step++) {
      timestamp += 100; distance += 50; fuel -= 0.05;
      continuation.push({ ...last, TimestampMS: timestamp, DistanceTraveled: distance, Fuel: fuel });
    }
    for (let step = 0; step < 20; step++) {
      timestamp += 100; fuel += 0.4;
      continuation.push({ ...last, TimestampMS: timestamp, DistanceTraveled: distance, Fuel: fuel });
    }

    expect(fuelBoundaries(tracker, continuation)).toBe(1);
  });
});
