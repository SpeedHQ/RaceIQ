import { describe, expect, test } from "bun:test";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { GapTrendTracker } from "@raceiq/live-engineer-core/gap-trend";
import { ProximityRadar, semanticFrameTimeMs } from "@raceiq/live-engineer-core/proximity-radar";
import { RaceEventDetector } from "@raceiq/live-engineer-core/race-events/detector";
import { policyFor } from "@raceiq/live-engineer-core/race-engineer/policy";
import { runLiveEngineerSessionReplay } from "@raceiq/live-engineer-core/live-engineer-replay";
import { LiveTelemetryProjector } from "@raceiq/telemetry-core/telemetry/live-projector";
import { initServerGameAdapters } from "@raceiq/game-servers";
import { readRecordedTelemetry } from "@raceiq/game-servers/replay-packets";

initGameAdapters();
initServerGameAdapters();

const SESSIONS = "packages/test-fixtures/artifacts/sessions/";
const IRACING = "iracing-daytona-am-vantage-gt3-pit.bin.gz";
const AMS2 = "ams2-race-pit-stop/ams2-race-pit-stop.bin.gz";
const LMU = "lmu-spa-iron-lynx-gte.bin.gz";
const LMU_UNTIMED = "lmu-2026-09-22T21-18-23-218Z/lmu-2026-09-22T21-18-23-218Z.bin.gz";
const LMU_INVALID = "../../../game-lmu/test/fixtures/laps/lmu-2026-09-19T20-09-44-686Z.bin.gz";
const AC_EVO = "session-ac-evo-mid-2026-04-21T20-24-34-810Z.bin.gz";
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

const copyTopLevel = (packet: TelemetryPacket): TelemetryPacket => ({ ...packet });

function replay(
  game: GameId,
  packets: readonly TelemetryPacket[],
  mutate?: (packet: TelemetryPacket, index: number) => void,
  copy: (packet: TelemetryPacket) => TelemetryPacket = structuredClone,
) {
  const projector = new LiveTelemetryProjector();
  const gaps = new GapTrendTracker();
  const radar = new ProximityRadar();
  const detector = new RaceEventDetector({ allowUnsupportedGame: true });
  const policy = policyFor(game);
  const spoken: Spoken[] = [];
  const events: Spoken[] = [];
  const radarFrames: { packet: TelemetryPacket; left: number; right: number; state: string; cars: string[] }[] = [];
  packets.forEach((source, index) => {
    const packet = mutate ? copy(source) : source;
    mutate?.(packet, index);
    const { radarFrame, semanticFrame } = projector.project({ packet, receivedAtMs: packet.TimestampMS });
    const frame = radarFrame ?? semanticFrame;
    if (!frame) return;
    const timeMs = semanticFrameTimeMs(frame);
    const trend = gaps.feed(frame, timeMs);
    const result = radar.feed(frame, timeMs);
    if (result.radar) radarFrames.push({ packet, left: result.radar.left, right: result.radar.right, state: result.radar.state, cars: result.radar.cars.map((car) => car.id) });
    if (!semanticFrame) return;
    const batch = detector.detect(semanticFrame, { gapTrend: trend, radar: result.radar, spotter: result.spotter });
    for (const event of batch.events) events.push({ frame: index, key: event.eventKey, payload: { ...event.payload } });
    const decision = policy.evaluate(batch, () => 0);
    for (const { event } of decision.submissions) spoken.push({ frame: index, key: event.eventKey, payload: { ...event.payload } });
    for (const { event } of decision.spotter) spoken.push({ frame: index, key: event.state, payload: { side: event.side } });
  });
  return { spoken, events, radarFrames };
}

const unmutatedReplays = new Map<string, ReturnType<typeof replay>>();
const replayRecorded = (game: GameId, file: string): ReturnType<typeof replay> => {
  const cached = unmutatedReplays.get(file);
  if (cached) return cached;
  const result = replay(game, recorded(game, file));
  unmutatedReplays.set(file, result);
  return result;
};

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

/** Whole recordings take minutes, so only CI replays them. */
const fullRecording = test.skipIf(!process.env.CI);

describe("completed laps through the live pipeline", () => {
  fullRecording("lmu: an invalid lap gets its measured time while pit laps stay silent", () => {
    const { events } = replayRecorded("lmu", LMU_INVALID);
    const laps = keys(events, "lap-completed").map(({ payload }) => [payload.lap, Number((payload.time as number).toFixed(1)), payload.invalid]);
    expect(laps).toEqual([[5, 95.5, true], [6, 85.2, undefined]]);
  }, 120_000);

  const LAST_LAP: readonly [string, number | undefined][] = [["recorded", undefined], ["unchanged", 80], ["missing", 0]];
  for (const [game, file, offset] of [["ams2", AMS2, 0], ["fm-2023", FM, 1], ["lmu", LMU, 0], ["lmu", LMU_UNTIMED, 0]] as const) {
    for (const [name, lastLap] of LAST_LAP) {
      fullRecording(`${game} ${file.split("/")[0]}: laps are called at most once, with a time, under their own number with a ${name} last-lap time`, () => {
        const packets = recorded(game, file);
        const completed = packets.flatMap((packet, index) => {
          const before = packets[index - 1];
          return before && packet.LapNumber > before.LapNumber ? [before.LapNumber + offset] : [];
        });
        const { events } = lastLap === undefined
          ? replayRecorded(game, file)
          : replay(game, packets, (packet) => { packet.LastLap = lastLap; }, copyTopLevel);
        expect(completed.length).toBeGreaterThan(1);
        const called = keys(events, "lap-completed");
        const laps = called.map((call) => call.payload.lap as number);
        expect(laps).toEqual(completed.filter((lap) => laps.includes(lap)));
        expect(called.every((call) => (call.payload.time as number) > 0)).toBe(true);
        if (lastLap === undefined) expect(laps.length).toBeGreaterThan(1);
      }, 120_000);
    }
  }
});

describe("mid-lap callouts through the live pipeline", () => {
  for (const [game, file] of [["ac-evo", AC_EVO], ["lmu", LMU], ["f1-2025", F1], ["iracing", IRACING]] as const) {
    fullRecording(`${game}: pace is compared with the previous clean lap at most once per lap`, () => {
      const { events } = game === "ac-evo"
        ? replay(game, recorded(game, file), (packet) => { packet.acc!.isValidLap = true; })
        : replayRecorded(game, file);
      const calls = keys(events, "pace-update");
      const laps = calls.map((call) => call.payload.lap);
      expect(laps.length).toBeGreaterThan(0);
      expect(new Set(laps).size).toBe(laps.length);
      for (const call of calls) expect(Math.abs(call.payload.deltaMs as number)).toBeLessThan(5_000);
    }, 120_000);
  }

  fullRecording("ac-evo: laps with track-limit invalidations still get a pace call", () => {
    const laps = keys(replayRecorded("ac-evo", AC_EVO).events, "pace-update").map((call) => call.payload.lap);
    expect(laps.length).toBeGreaterThan(0);
    expect(new Set(laps).size).toBe(laps.length);
  }, 120_000);

  fullRecording("ac-evo: overheated tyres are called", () => {
    const { events } = replay("ac-evo", recorded("ac-evo", AC_EVO), (packet) => {
      packet.TireTempFL = packet.TireTempFR = packet.TireTempRL = packet.TireTempRR = 120;
      for (const wheel of ["FL", "FR", "RL", "RR"] as const) packet[`TireCarcassTemp${wheel}`] = 120;
    }, copyTopLevel);
    expect(keys(events, "tyres-hot")).toHaveLength(1);
  }, 120_000);

  for (const [type, formation, green] of [["race", 1, 1], ["practice", 0, 0]] as const) {
    test(`lmu: ${type} start calls formation ${formation} and green ${green} times`, () => {
      const { events } = replay("lmu", recorded("lmu", LMU).slice(0, 900), (packet, index) => {
        packet.lmu!.sessionType = type;
        packet.lmu!.gamePhase = index < 300 ? 0 : index < 600 ? 3 : 5;
      });
      expect(keys(events, "pre-lights")).toHaveLength(formation);
      expect(keys(events, "green-flag")).toHaveLength(green);
    });
  }
});

describe("optional fuel estimate replay delivery", () => {
  test("iRacing replay projects the late fuel-per-lap estimate and warns during active driving", () => {
    const replay = runLiveEngineerSessionReplay({
      session: { id: 1, gameId: "iracing" },
      laps: [],
      packets: recorded("iracing", IRACING),
      sourceProfile: {
        gameId: "iracing", captureKind: "recording", limitations: [], sourceClockCaptured: true,
        opponentSourceCapture: null, segmentCount: 1, skippedMalformedFrames: 0,
        nativeSessionInfo: false, retainedPrefix: true,
      },
    });
    const first = replay.frames[0]!;
    expect(first.states["fuel.remaining-volume"]).toBe("ok");
    expect(first.states["fuel.fuel-per-lap"]).toBe("missing");
    const firstEstimate = replay.frames.find((frame) => frame.states["fuel.fuel-per-lap"] === "ok");
    expect(firstEstimate).toBeDefined();
    const perLap = firstEstimate?.values["fuel.fuel-per-lap"];
    expect(typeof perLap).toBe("number");
    expect(perLap).toBeGreaterThan(0);
    const warnings = replay.annotations
      .filter((annotation) => annotation.stage === "trigger" && annotation.family === "Fuel")
      .map((annotation) => ({ frameIndex: annotation.frameIndex, action: annotation.action, payload: annotation.payload as Record<string, unknown> }));
    expect(warnings.slice(0, 2).map(({ frameIndex, action }) => ({ frameIndex, action }))).toEqual([
      { frameIndex: firstEstimate!.frameIndex, action: "fuel-low" },
      { frameIndex: expect.any(Number), action: "fuel-critical" },
    ]);
    expect(warnings[0]?.payload.fuelPerLap).toBe(perLap);
    expect(warnings.every((warning) => warning.frameIndex >= firstEstimate!.frameIndex)).toBe(true);
  });
});

describe("F1 opponents through the live pipeline", () => {
  const window = () => recorded("f1-2025", F1).slice(1000, 3000);
  let unmutatedWindow: ReturnType<typeof replay> | undefined;
  const carsSeen = (mutate?: (packet: TelemetryPacket) => void) => {
    const { radarFrames } = mutate
      ? replay("f1-2025", window(), mutate)
      : (unmutatedWindow ??= replay("f1-2025", window()));
    return { live: radarFrames.filter((frame) => frame.state === "live").length, ids: new Set(radarFrames.flatMap((frame) => frame.cars)) };
  };

  test("cars on another level are left out", () => {
    const flat = carsSeen();
    const above = carsSeen((packet) => {
      for (const car of packet.f1!.grid) if (!car.isPlayer && car.posY !== undefined) car.posY = packet.PositionY + 6;
    });
    expect(flat.ids.size).toBeGreaterThan(0);
    expect(above.live).toBe(flat.live);
    expect(above.ids.size).toBe(0);
  }, 120_000);

  test("one car without a position does not hide the others", () => {
    const all = carsSeen();
    const [hidden] = all.ids;
    const partial = carsSeen((packet) => {
      const car = packet.f1!.grid.find((entry) => String(entry.carIndex) === hidden);
      if (car) car.posX = car.posZ = undefined;
    });
    expect(partial.live).toBe(all.live);
    expect([...partial.ids].sort()).toEqual([...all.ids].filter((id) => id !== hidden).sort());
  }, 120_000);
});

describe("F1 recording through the live pipeline", () => {
  fullRecording("radar goes live and puts cars on the side the steering geometry says they are", () => {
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
    const { radarFrames } = replayRecorded("f1-2025", F1);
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
