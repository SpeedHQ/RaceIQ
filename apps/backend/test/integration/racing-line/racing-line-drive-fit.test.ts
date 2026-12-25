import { beforeAll, describe, expect, test } from "bun:test";
import { fitGripEnvelope, type GripLapInput } from "@raceiq/analysis-core/racing/analysis/laps/grip-envelope";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { initServerGameAdapters } from "../../../src/games/init";
import { decodeRacingLineFixture } from "../../support/racing-line-captures";

initGameAdapters();
initServerGameAdapters();

const GAME_ID = "ac-evo";
const TARGET_SPEED = 52.5;

let fixturePackets: TelemetryPacket[];

beforeAll(async () => {
  const fixture = await decodeRacingLineFixture(GAME_ID);
  const longest = fixture.laps.reduce((best, lap) => (lap.telemetry.length > best.telemetry.length ? lap : best));
  fixturePackets = longest.telemetry;
}, 60_000);

function lapFromPatches(count: number, patch: (index: number) => Partial<TelemetryPacket>): GripLapInput {
  return { packets: fixturePackets.slice(0, count).map((packet, index) => ({ ...packet, ...patch(index) })) };
}

function constantLap(count: number, drive: number, speed = TARGET_SPEED): GripLapInput {
  return lapFromPatches(count, () => ({
    Speed: speed,
    AccelerationX: 0,
    AccelerationY: 0,
    AccelerationZ: drive,
    Accel: 255,
    Brake: 0,
  }));
}

function targetBin(laps: readonly GripLapInput[]) {
  const envelope = fitGripEnvelope(laps, GAME_ID);
  const bin = envelope.bins.find((candidate) => candidate.speed === TARGET_SPEED);
  if (!bin) throw new Error("missing target speed bin");
  return bin;
}

describe("grip envelope drive limit fit", () => {
  test("two high laps and two low laps use the lower of the two high lap limits", () => {
    const bin = targetBin([
      constantLap(20, 2.42),
      constantLap(20, 1.87),
      constantLap(20, 0.35),
      constantLap(20, 0.07),
    ]);
    expect(bin.drive).toBeCloseTo(1.87, 6);
    expect(bin.drive).toBeGreaterThan(1.0);
  });

  test("one fast lap and three slow laps use the best of the slow laps", () => {
    const bin = targetBin([
      constantLap(20, 2.42),
      constantLap(20, 1.0),
      constantLap(20, 0.8),
      constantLap(20, 0.6),
    ]);
    expect(bin.drive).toBeCloseTo(1.0, 6);
  });

  test("a single lap uses its own median drive", () => {
    const values = [
      ...Array.from({ length: 10 }, () => 0.5),
      ...Array.from({ length: 10 }, () => 1.2),
      ...Array.from({ length: 10 }, () => 4.0),
    ];
    const lap = lapFromPatches(values.length, (index) => ({
      Speed: TARGET_SPEED,
      AccelerationX: 0,
      AccelerationY: 0,
      AccelerationZ: values[index]!,
      Accel: 255,
      Brake: 0,
    }));
    const bin = targetBin([lap]);
    expect(bin.drive).toBeCloseTo(1.2, 6);
  });

  test("a lap with too few samples in the bin does not count as an agreeing lap", () => {
    const shortLap = lapFromPatches(25, (index) => ({
      Speed: index < 5 ? TARGET_SPEED : 150,
      AccelerationX: 0,
      AccelerationY: 0,
      AccelerationZ: 5.0,
      Accel: 255,
      Brake: 0,
    }));
    const bin = targetBin([constantLap(20, 1.0), constantLap(20, 2.0), shortLap]);
    expect(bin.drive).toBeCloseTo(1.0, 6);
  });

  test("thinly sampled bins fall back to the pooled median", () => {
    const bin = targetBin([
      constantLap(5, 0.5),
      constantLap(5, 1.0),
      constantLap(5, 1.5),
      constantLap(5, 2.0),
    ]);
    expect(bin.drive).toBeCloseTo(1.0, 6);
  });

  test("lateral and braking bins do not depend on drive-relevant samples", () => {
    const cornering = (accel: number) => lapFromPatches(30, () => ({
      Speed: TARGET_SPEED,
      AccelerationX: 3.5,
      AccelerationY: 0,
      AccelerationZ: 0.5,
      Accel: accel,
      Brake: 0,
    }));
    const braking = lapFromPatches(30, () => ({
      Speed: TARGET_SPEED,
      AccelerationX: 1.0,
      AccelerationY: 0,
      AccelerationZ: -4.0,
      Accel: 0,
      Brake: 200,
    }));
    const baseline = targetBin([cornering(0), braking]);
    const driveChanged = targetBin([cornering(255), braking]);
    expect(baseline.braking).toBeDefined();
    expect(baseline.drive).toBeUndefined();
    expect(driveChanged.drive).toBeCloseTo(0.5, 6);
    expect(driveChanged.lateral).toBe(baseline.lateral);
    expect(driveChanged.lateralSource).toBe(baseline.lateralSource);
    expect(driveChanged.braking).toBe(baseline.braking);
    expect(driveChanged.brakingSource).toBe(baseline.brakingSource);
    expect(driveChanged.combined).toBe(baseline.combined);
    expect(driveChanged.samples).toBe(baseline.samples);
  });
});
