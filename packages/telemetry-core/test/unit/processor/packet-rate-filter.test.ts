import { expect, test } from "bun:test";
import { packet } from "../../support/resolver";
import { OrdinalDetectorEngine } from "../../../src/processor/ordinal-engine";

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

const PACKETS_PER_LAP = 240;

async function recordedLapSizes(source: "live" | "rebuilt", arrivalGapMs: (index: number) => number, serverBusyMs: (index: number) => number) {
  let arrivedAt = 10_000;
  let handledAt = arrivedAt;
  const lapSizes: number[] = [];
  const engine = new OrdinalDetectorEngine({
    now: () => handledAt,
    createSession: async (first) => ({ carId: "car", trackId: "track", gameId: first.gameId, sessionUID: first.sessionUID }),
    finalizeLap: async (_next, state) => { lapSizes.push(state.lapBuffer.length); return true; },
    finalizeIncompleteLap: async () => undefined,
    finalizeStaleLap: async () => undefined,
    finalizeSession: async () => undefined,
  }, { bypassPacketRateFilter: source === "rebuilt" });
  for (let index = 0; index <= PACKETS_PER_LAP * 4; index++) {
    arrivedAt += arrivalGapMs(index);
    handledAt = Math.max(handledAt, arrivedAt) + serverBusyMs(index);
    const lap = Math.floor(index / PACKETS_PER_LAP);
    const progress = (index % PACKETS_PER_LAP) / PACKETS_PER_LAP;
    await engine.feed(packet("fm-2023", {
      carId: "car", trackId: "track", LapNumber: lap + 1, CurrentLap: progress * 60, LastLap: lap === 0 ? 0 : 60,
      DistanceTraveled: (lap + progress) * 3_000, TimestampMS: 1_000 + index * 250,
      extendedRaceIQ: { frameTimeMs: arrivedAt },
    }));
  }
  return lapSizes;
}

test.each([
  { condition: "the game sends slightly under 30 packets per second for a while", arrivalGapMs: (index: number) => index >= 500 && index < 620 ? 35 : 16, serverBusyMs: () => 0 },
  { condition: "the server is busy several times in quick succession", arrivalGapMs: () => 25, serverBusyMs: (index: number) => index === 500 || index === 505 || index === 510 ? 1_050 : 0 },
])("records the same laps live as a rebuild when $condition", async ({ arrivalGapMs, serverBusyMs }) => {
  const rebuilt = await recordedLapSizes("rebuilt", arrivalGapMs, serverBusyMs);
  expect(rebuilt).toEqual(Array(4).fill(PACKETS_PER_LAP));
  expect(await recordedLapSizes("live", arrivalGapMs, serverBusyMs)).toEqual(rebuilt);
});
