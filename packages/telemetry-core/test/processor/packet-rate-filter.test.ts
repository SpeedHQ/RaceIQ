import { expect, test } from "bun:test";
import { packet } from "../support-resolver";
import { OrdinalDetectorEngine } from "../../src/processor/ordinal-engine";

function liveEngine() {
  let now = 10_000;
  let clock = 0;
  const engine = new OrdinalDetectorEngine({
    now: () => now,
    createSession: async (first) => ({ carId: "car", trackId: "track", gameId: first.gameId, sessionUID: first.sessionUID }),
    finalizeLap: async () => true,
    finalizeIncompleteLap: async () => undefined,
    finalizeStaleLap: async () => undefined,
    finalizeSession: async () => undefined,
  });
  const send = async (count: number, handledEveryMs: number, sentEveryMs = 1_000 / 60) => {
    for (let index = 0; index < count; index++) {
      now += handledEveryMs;
      clock += sentEveryMs;
      await engine.feed(packet("fm-2023", {
        carId: "car", trackId: "track", LapNumber: 1, CurrentLap: clock / 1_000, LastLap: 0,
        DistanceTraveled: 100 + clock, TimestampMS: clock,
      }));
    }
  };
  return { engine, send, stall: (ms: number) => { now += ms; } };
}

test("keeps the first second of a live session", async () => {
  const { engine, send } = liveEngine();
  await send(120, 1_000 / 60);
  expect(engine.state.lapBuffer).toHaveLength(120);
});

test("keeps packets that queued while the server was busy", async () => {
  const { engine, send, stall } = liveEngine();
  await send(125, 1_000 / 60);
  stall(2_000);
  await send(120, 1);
  await send(60, 1_000 / 60);
  expect(engine.state.lapBuffer).toHaveLength(305);
});

test("ignores a sustained low-rate trickle, then resumes", async () => {
  const { engine, send } = liveEngine();
  await send(180, 1_000 / 60);
  await send(20, 200, 200);
  const afterTrickle = engine.state.lapBuffer.length;
  await send(20, 200, 200);
  expect(engine.state.lapBuffer).toHaveLength(afterTrickle);
  await send(180, 1_000 / 60);
  expect(engine.state.lapBuffer.length).toBeGreaterThanOrEqual(afterTrickle + 60);
});
