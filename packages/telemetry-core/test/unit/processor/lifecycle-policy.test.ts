import { describe, expect, test } from "bun:test";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { packet as fixturePacket } from "../../support/resolver";
import type { LapLifecyclePolicy } from "../../../src/processor/lifecycle-policy";
import { OrdinalDetectorEngine, type DetectorOwnershipTransition } from "../../../src/processor/ordinal-engine";

type Game = "iracing" | "lmu";

function engineFixture(options: { policy?: LapLifecyclePolicy | null } = {}, gameId: Game = "iracing") {
  let now = 1_000;
  let timestamp = 0;
  let ordinal = 0;
  const sessions: string[] = [];
  const finalized: Array<{ lap: number; pit: string | null; frames: number }> = [];
  const stale: Array<{ lap: number; lapTime: number }> = [];
  const logs: string[] = [];
  const transitions: DetectorOwnershipTransition[] = [];
  const engine = new OrdinalDetectorEngine({
    now: () => now,
    createSession: async (packet) => {
      sessions.push(packet.carId ?? "");
      return { carId: packet.carId ?? "", trackId: packet.trackId ?? "", gameId: packet.gameId, sessionUID: packet.sessionUID };
    },
    finalizeLap: async (_next, state) => {
      finalized.push({ lap: state.lapNumber, pit: state.currentPitCycleReason, frames: state.lapBuffer.length });
      return true;
    },
    finalizeIncompleteLap: async () => undefined,
    finalizeStaleLap: async (lapTime, _isComplete, _silenceMs, state) => {
      stale.push({ lap: state.lapNumber, lapTime });
    },
    finalizeSession: async () => undefined,
    log: (message) => logs.push(message),
  }, { bypassPacketRateFilter: true, ...options });
  engine.subscribeOwnership((transition) => transitions.push(transition));

  const packet = (values: Partial<TelemetryPacket> = {}): TelemetryPacket => fixturePacket(gameId, {
    carId: "car",
    trackId: "track",
    LapNumber: 1,
    CurrentLap: 20,
    LastLap: 0,
    DistanceTraveled: 800,
    TimestampMS: (timestamp += 100),
    ...values,
  });
  const feed = async (values: Partial<TelemetryPacket> = {}): Promise<void> => {
    now += 100;
    ordinal++;
    engine.observeSourceRecord(ordinal * 10, ordinal * 10 + 10, ordinal);
    await engine.feed(packet(values), ordinal * 10, ordinal);
    engine.drainOwnershipTransitions();
  };
  const fill = async (values: Partial<TelemetryPacket> = {}, count = 31): Promise<void> => {
    for (let index = 0; index < count; index++) await feed(values);
  };
  const silence = (ms: number): void => {
    now += ms;
  };
  const abandoned = (): number => transitions.filter((transition) => transition.kind === "window-abandoned").length;
  return { engine, packet, feed, fill, silence, abandoned, sessions, finalized, stale, logs };
}

const defaultCases = (["iracing", "lmu"] as const).flatMap((gameId) => [
  { name: `${gameId} without a policy`, gameId, options: {} },
  { name: `${gameId} with a null policy`, gameId, options: { policy: null } },
  { name: `${gameId} with an empty policy`, gameId, options: { policy: {} } },
]);

describe("ordinal detector default lifecycle rules", () => {
  test.each(defaultCases)("abandons the buffer on a distance drop: $name", async ({ gameId, options }) => {
    const { engine, feed, fill, abandoned, finalized } = engineFixture(options, gameId);
    await fill();
    await feed({ DistanceTraveled: 100 });
    expect(abandoned()).toBe(1);
    expect(finalized).toEqual([]);
    expect(engine.state.lapBuffer.map((packet) => packet.DistanceTraveled)).toEqual([100]);
  });

  test.each(defaultCases)("finalizes a distance drop with a new LastLap: $name", async ({ gameId, options }) => {
    const { engine, feed, fill, finalized } = engineFixture(options, gameId);
    await fill({ LastLap: 90 });
    await feed({ LastLap: 91, DistanceTraveled: 100 });
    expect(finalized).toEqual([{ lap: 1, pit: null, frames: 31 }]);
    expect(engine.state.lapBuffer).toHaveLength(1);
  });

  test.each(defaultCases)("finalizes a recrossed lap number again: $name", async ({ gameId, options }) => {
    const { feed, fill, finalized } = engineFixture(options, gameId);
    await fill({ LapNumber: 2 });
    await feed({ LapNumber: 3 });
    await feed({ LapNumber: 2 });
    await feed({ LapNumber: 3 });
    expect(finalized.map((lap) => lap.lap)).toEqual([2, 2]);
  });

  test.each(defaultCases)("finalizes a silent lap as stale: $name", async ({ gameId, options }) => {
    const { engine, fill, silence, stale } = engineFixture(options, gameId);
    await fill();
    silence(10_000);
    await engine.flushStaleLap();
    expect(stale).toEqual([{ lap: 1, lapTime: 20 }]);
    expect(engine.state.lapBuffer).toEqual([]);
    expect(engine.state.lapNumber).toBe(-1);
  });

  test.each(defaultCases)("marks no pit reason after a race-off mark: $name", async ({ gameId, options }) => {
    const { engine, feed, fill } = engineFixture(options, gameId);
    await fill();
    engine.markProvisionalSnapshot();
    await feed();
    expect(engine.state.currentPitCycleReason).toBeNull();
    expect(engine.state.nextPitCycleReason).toBeNull();
    expect(engine.state.raceOffObserved).toBe(false);
  });
});

describe("ordinal detector lifecycle policy hooks", () => {
  test("keeps the buffer when the policy rejects a lap reset", async () => {
    const { engine, packet, feed, fill, abandoned } = engineFixture({ policy: { resolveLapReset: () => ({ action: "none" }) } });
    await fill();
    expect(engine.shouldCheckpoint(packet({ DistanceTraveled: 100 }))).toBe(false);
    await feed({ DistanceTraveled: 100 });
    expect(abandoned()).toBe(0);
    expect(engine.state.lapBuffer).toHaveLength(32);
  });

  test("resets the buffer on a policy untimed-lap reset", async () => {
    const { engine, packet, feed, fill, abandoned } = engineFixture({
      policy: {
        resolveLapReset: (_previous, _lastLastLap, next) =>
          next.DistanceTraveled === 100 ? { action: "reset-untimed-lap" } : { action: "none" },
      },
    });
    await fill();
    expect(engine.shouldCheckpoint(packet({ DistanceTraveled: 100 }))).toBe(true);
    await feed({ DistanceTraveled: 100 });
    expect(abandoned()).toBe(1);
    expect(engine.state.lapBuffer).toHaveLength(1);
  });

  test.each([
    { carId: "car", expected: ["car"] },
    { carId: "other", expected: ["car", "other"] },
  ])("continuing a lap-number reset leaves other boundaries active: $carId", async ({ carId, expected }) => {
    const { feed, sessions } = engineFixture({ policy: { continuesSession: (reason) => reason === "lap-number-reset" } });
    await feed({ LapNumber: 3 });
    await feed({ LapNumber: 1, carId });
    expect(sessions).toEqual([...expected]);
  });

  test("keeps a silent lap when the policy retains it", async () => {
    const { engine, fill, silence, stale } = engineFixture({ policy: { retainLapOnSilence: true } });
    await fill();
    silence(10_000);
    await engine.flushStaleLap();
    expect(stale).toEqual([]);
    expect(engine.state.lapNumber).toBe(1);
    expect(engine.state.lapBuffer).toHaveLength(31);
  });

  test("abandons a repeated finish until a new session starts", async () => {
    const { feed, fill, abandoned, finalized } = engineFixture({
      policy: { isRepeatedFinish: (lapNumber, completedLaps) => completedLaps.has(lapNumber) },
    });
    await fill({ LapNumber: 2 });
    await feed({ LapNumber: 3 });
    await feed({ LapNumber: 2 });
    const abandonedBeforeRepeat = abandoned();
    await feed({ LapNumber: 3 });
    expect(finalized.map((lap) => lap.lap)).toEqual([2]);
    expect(abandoned()).toBe(abandonedBeforeRepeat + 1);

    await feed({ LapNumber: 2, carId: "other" });
    await feed({ LapNumber: 3, carId: "other" });
    expect(finalized.map((lap) => lap.lap)).toEqual([2, 2]);
  });

  test("marks the current lap as in-lap and the next as out-lap on a pit transition", async () => {
    const { engine, feed, fill, finalized, logs } = engineFixture({
      policy: { pitTransition: (previous, next) => (next.Fuel > previous.Fuel ? "refuelled" : null) },
    });
    await fill();
    await feed({ Fuel: 1 });
    expect(engine.state.currentPitCycleReason).toBe("inlap");
    expect(engine.state.nextPitCycleReason).toBe("outlap");
    expect(logs).toContain("[Lap] Pit transition: refuelled");

    await feed({ LapNumber: 2, Fuel: 1 });
    expect(finalized.map((lap) => lap.pit)).toEqual(["inlap"]);
    expect(engine.state.currentPitCycleReason).toBe("outlap");
    expect(engine.state.nextPitCycleReason).toBeNull();
  });
});
