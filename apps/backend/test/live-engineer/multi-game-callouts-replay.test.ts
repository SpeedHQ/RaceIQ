import { describe, expect, test } from "bun:test";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { GapTrendTracker } from "@raceiq/live-engineer-core/gap-trend";
import { ProximityRadar, semanticFrameTimeMs } from "@raceiq/live-engineer-core/proximity-radar";
import { RaceEventDetector } from "@raceiq/live-engineer-core/race-events/detector";
import { policyFor } from "@raceiq/live-engineer-core/race-engineer/policy";
import { LiveTelemetryProjector } from "@raceiq/telemetry-core/telemetry/live-projector";
import { initServerGameAdapters } from "../../src/games/init";
import { readRecordedTelemetry } from "../../src/session-capture/replay-packets";

initGameAdapters();
initServerGameAdapters();

const SESSIONS = "packages/test-fixtures/artifacts/sessions/";
const IRACING = "iracing-daytona-am-vantage-gt3-pit.bin.gz";
const AMS2 = "ams2-race-pit-stop/ams2-race-pit-stop.bin.gz";
const FM = "fm-2023-with-pitting.bin.gz";
const ACC = "acc-2026-04-23T16-42-16-158Z/acc-2026-04-23T16-42-16-158Z.bin.gz";
const F1 = "f1-2025-2026-04-22T11-42-43-029Z/f1-2025-2026-04-22T11-42-43-029Z.bin.gz";

interface Spoken { frame: number; key: string; payload: Record<string, unknown> }

const recordings = new Map<string, readonly TelemetryPacket[]>();
const recorded = (game: GameId, file: string): readonly TelemetryPacket[] => {
  const cached = recordings.get(file);
  if (cached) return cached;
  const { packets } = readRecordedTelemetry(game, SESSIONS + file);
  recordings.set(file, packets);
  return packets;
};

function replay(game: GameId, packets: readonly TelemetryPacket[], mutate?: (packet: TelemetryPacket, index: number) => void) {
  const projector = new LiveTelemetryProjector();
  const gaps = new GapTrendTracker();
  const radar = new ProximityRadar();
  const detector = new RaceEventDetector({ allowUnsupportedGame: true });
  const policy = policyFor(game);
  const spoken: Spoken[] = [];
  const events: Spoken[] = [];
  const radarFrames: { packet: TelemetryPacket; left: number; right: number; state: string }[] = [];
  packets.forEach((source, index) => {
    const packet = mutate ? structuredClone(source) : source;
    mutate?.(packet, index);
    const { radarFrame, semanticFrame } = projector.project({ packet, receivedAtMs: packet.TimestampMS });
    const frame = radarFrame ?? semanticFrame;
    if (!frame) return;
    const timeMs = semanticFrameTimeMs(frame);
    const trend = gaps.feed(frame, timeMs);
    const result = radar.feed(frame, timeMs);
    if (result.radar) radarFrames.push({ packet, left: result.radar.left, right: result.radar.right, state: result.radar.state });
    if (!semanticFrame) return;
    const batch = detector.detect(semanticFrame, undefined, trend, result.radar, result.spotter);
    for (const event of batch.events) events.push({ frame: index, key: event.eventKey, payload: { ...event.payload } });
    const decision = policy.evaluate(batch, () => 0);
    for (const { event } of decision.submissions) spoken.push({ frame: index, key: event.eventKey, payload: { ...event.payload } });
    for (const { event } of decision.spotter) spoken.push({ frame: index, key: event.state, payload: { side: event.side } });
  });
  return { spoken, events, radarFrames };
}

const keys = (rows: readonly Spoken[], key: string): Spoken[] => rows.filter((row) => row.key === key);

const iracing = (overrides: { state?: number; type?: string; flags?: (index: number) => number; cars?: (index: number) => number; onPitRoad?: boolean }) =>
  replay("iracing", recorded("iracing", IRACING).slice(2000, 2900), (packet, index) => {
    const native = packet.iracing!;
    native.onPitRoad = overrides.onPitRoad ?? false;
    native.sessionType = overrides.type ?? "race";
    native.sessionState = overrides.state ?? 4;
    native.sessionFlags = 0x10040000 | (overrides.flags?.(index) ?? 0);
    native.carLeftRight = overrides.cars?.(index) ?? 1;
    packet.Speed = 50;
  });
const carLeft = (index: number): number => (index > 300 && index < 600 ? 2 : 1);
const from300 = (bit: number) => (index: number): number => (index > 300 ? bit : 0);

describe("iRacing recording through the live pipeline", () => {
  test("spotter calls a car on the left while racing", () => {
    expect(keys(iracing({ cars: carLeft }).spoken, "car-left")).toHaveLength(1);
  });

  for (const state of [2, 3]) {
    test(`spotter stays quiet before the start (session state ${state})`, () => {
      expect(keys(iracing({ state, cars: carLeft }).spoken, "car-left")).toHaveLength(0);
    });
  }

  for (const [name, flags, calls] of [["blue flag", 0x20, 1], ["full-course caution", 0x4000, 0], ["caution with blue", 0x4020, 0]] as const) {
    test(`${name}: ${calls ? "spotter stays live" : "spotter muted"}`, () => {
      expect(keys(iracing({ flags: () => flags, cars: carLeft }).spoken, "car-left")).toHaveLength(calls);
    });
  }

  for (const [flag, bit] of [["yellow", 0x8], ["blue", 0x20], ["black", 0x10000], ["repair", 0x100000]] as const) {
    test(`${flag} flag is spoken once`, () => {
      const calls = keys(iracing({ flags: from300(bit) }).spoken, "flag-change");
      expect(calls.map((call) => call.payload.current)).toEqual([flag]);
    });
  }

  for (const [name, overrides] of [["formation lap", { state: 2 }], ["pace laps", { state: 3 }], ["pit road", { onPitRoad: true }]] as const) {
    test(`flags stay quiet on ${name}`, () => {
      expect(keys(iracing({ ...overrides, flags: from300(0x8) }).spoken, "flag-change")).toHaveLength(0);
    });
  }

  test("green flag is called when a race goes live, not in practice", () => {
    const start = (type: string) => {
      const packets = recorded("iracing", IRACING).slice(2000, 2300);
      return replay("iracing", packets, (packet, index) => {
        packet.iracing!.sessionType = type;
        packet.iracing!.sessionState = index < 100 ? 3 : 4;
      });
    };
    expect(keys(start("race").events, "green-flag")).toHaveLength(1);
    expect(keys(start("practice").events, "green-flag")).toHaveLength(0);
  });
});

describe("ACC recording through the live pipeline", () => {
  test("a penalty and a rain change after the first reading are each detected once", () => {
    const { events } = replay("acc", recorded("acc", ACC).slice(2000, 3500), (packet, index) => {
      packet.TimestampMS = 1_000_000 + index * 16;
      packet.acc!.penalty = index > 300 ? 1 : 0;
      packet.acc!.penaltyCode = index > 300 ? 1 : 0;
      packet.acc!.rainIntensityCode = index > 300 ? 4 : 0;
    });
    expect(keys(events, "penalty-issued")).toHaveLength(1);
    expect(keys(events, "rain-changed")).toHaveLength(1);
  });
});

describe("AMS2 recording through the live pipeline", () => {
  for (const [status, calls] of [[1, 1], [2, 0], [3, 0]] as const) {
    test(`finish status ${status} announces the finish ${calls} times`, () => {
      const { events } = replay("ams2", recorded("ams2", AMS2).slice(0, 900), (packet, index) => {
        packet.ams2!.finishStatus = index > 300 ? status : 0;
      });
      expect(keys(events, "race-finished")).toHaveLength(calls);
    });
  }
});

describe("completed laps through the live pipeline", () => {
  const LAST_LAP: readonly [string, number | undefined][] = [["recorded", undefined], ["unchanged", 80], ["missing", 0]];
  for (const [game, file, offset] of [["ams2", AMS2, 0], ["fm-2023", FM, 1]] as const) {
    for (const [name, lastLap] of LAST_LAP) {
      test(`${game}: every lap is called once under its own number with a ${name} last-lap time`, () => {
        const packets = recorded(game, file);
        const completed = packets.flatMap((packet, index) => {
          const before = packets[index - 1];
          return before && packet.LapNumber > before.LapNumber ? [before.LapNumber + offset] : [];
        });
        const { events } = replay(game, packets, lastLap === undefined ? undefined : (packet) => { packet.LastLap = lastLap; });
        expect(completed.length).toBeGreaterThan(1);
        expect(keys(events, "lap-completed").map((call) => call.payload.lap)).toEqual(completed);
      }, 120_000);
    }
  }
});

describe("F1 recording through the live pipeline", () => {
  test("radar goes live and puts cars on the side the steering geometry says they are", () => {
    const packets = recorded("f1-2025", F1);
    // Steer is positive to the right, so the direction the path bends under steering reveals which
    // way "right" points in world axes without relying on yaw, which the radar itself uses.
    let handedness = 0;
    for (let index = 10; index < packets.length; index += 1) {
      const [a, b, c] = [packets[index - 10]!, packets[index - 5]!, packets[index]!];
      if (Math.abs(b.Steer) < 20 || b.Speed < 20) continue;
      const cross = (b.PositionX - a.PositionX) * (c.PositionZ - b.PositionZ) - (b.PositionZ - a.PositionZ) * (c.PositionX - b.PositionX);
      if (Math.hypot(c.PositionX - a.PositionX, c.PositionZ - a.PositionZ) < 50) handedness += Math.sign(cross * b.Steer);
    }
    const rightSign = Math.sign(handedness);
    const { radarFrames } = replay("f1-2025", packets);
    let agree = 0;
    let disagree = 0;
    radarFrames.forEach((frame, index) => {
      if (index < 5 || (frame.left > 0) === (frame.right > 0)) return;
      const { packet } = frame;
      const before = radarFrames[index - 5]!.packet;
      const dx = packet.PositionX - before.PositionX;
      const dz = packet.PositionZ - before.PositionZ;
      if (Math.hypot(dx, dz) < 1 || Math.hypot(dx, dz) > 50) return;
      const beside = packet.f1!.grid
        .filter((car) => !car.isPlayer && car.posX !== undefined && car.posZ !== undefined)
        .map((car) => ({ x: car.posX! - packet.PositionX, z: car.posZ! - packet.PositionZ }))
        .sort((p, q) => Math.hypot(p.x, p.z) - Math.hypot(q.x, q.z))[0]!;
      const onRight = Math.sign(dx * beside.z - dz * beside.x) === rightSign;
      if (onRight === frame.right > 0) agree += 1;
      else disagree += 1;
    });
    expect(radarFrames.some((frame) => frame.state === "live")).toBe(true);
    expect(agree).toBeGreaterThan(20);
    expect(disagree / (agree + disagree)).toBeLessThan(0.05);
  }, 120_000);
});
