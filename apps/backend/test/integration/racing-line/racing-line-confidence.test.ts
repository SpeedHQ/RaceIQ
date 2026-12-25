import { beforeAll, describe, expect, test } from "bun:test";
import { frameDt } from "@raceiq/analysis-core/racing/analysis/laps/frame-time";
import { chooseBasisLaps, racingLineBuildInputFromLaps } from "@raceiq/backend-core/racing-line/build";
import { projectOntoLine, type ReadyRacingLine } from "@raceiq/backend-core/racing-line/compare";
import {
  CONFIDENCE_ABSOLUTE_TOLERANCE_SECONDS,
  CONFIDENCE_RELATIVE_TOLERANCE,
  cornerConfidence,
  measureZonePass,
  solveRacingLine,
  zoneProfileTime,
  type RacingLineBuildInput,
  type ZonePassFrame,
} from "@raceiq/backend-core/racing-line/solve";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { PersonalRacingLineSchema, type CornerTarget } from "@raceiq/shared/racing/tracks/racing-line-contract";
import type { KunosExtendedData } from "@raceiq/shared/telemetry/kunos";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { initServerGameAdapters } from "../../../src/games/init";
import { decodeRacingLineFixture } from "../../support/racing-line-captures";

initGameAdapters();
initServerGameAdapters();

const FAST_FACTOR = 0.25;
const SLOW_FACTOR = 2;

interface ZoneCorner {
  index: number;
  corner: CornerTarget;
  framesByLap: number[][];
}

function solveReady(buildInput: RacingLineBuildInput): ReadyRacingLine {
  const result = solveRacingLine(buildInput);
  if (result.status !== "ready") throw new Error(`expected ready line, got ${result.status}`);
  return result;
}

function framesInZone(ready: ReadyRacingLine, packets: readonly TelemetryPacket[], corner: CornerTarget): number[] {
  const projection = projectOntoLine(packets, ready.line.points);
  const start = corner.brakeAt;
  const end = corner.fullThrottleAt;
  const frames: number[] = [];
  for (let i = 0; i < packets.length; i++) {
    const distance = ready.line.distance[projection.station[i]!]!;
    const inside = end > start ? distance >= start && distance <= end : distance >= start || distance <= end;
    if (inside) frames.push(i);
  }
  return frames;
}

function pickCorner(ready: ReadyRacingLine, telemetry: readonly TelemetryPacket[][]): ZoneCorner {
  for (let index = 0; index < ready.corners.length; index++) {
    const corner = ready.corners[index]!;
    if (corner.confidence !== "high") continue;
    const framesByLap = telemetry.map((packets) => framesInZone(ready, packets, corner));
    if (framesByLap.some((frames) => frames.length < 8 || frames[frames.length - 1]! - frames[0]! + 1 !== frames.length)) continue;
    return { index, corner, framesByLap };
  }
  throw new Error("no high-confidence corner with contiguous zone frames");
}

function markPit(packets: TelemetryPacket[], indices: readonly number[]): TelemetryPacket[] {
  const marked = new Set(indices);
  return packets.map((packet, index) => {
    if (!marked.has(index)) return packet;
    return {
      ...packet,
      acc: { ...packet.acc, pitStatus: "pit_lane" } as KunosExtendedData,
    };
  });
}

function scaleZoneTimestamps(packets: TelemetryPacket[], frames: readonly number[], factor: number): TelemetryPacket[] {
  const from = frames[0]!;
  const to = frames[frames.length - 1]!;
  if (to <= from) return [...packets];
  const dt = frameDt(packets);
  const original = packets.map((packet) => packet.TimestampMS);
  const timestamps = original.slice();
  const base = original[from]!;
  let cumulative = 0;
  let previous = base;
  for (let i = from; i < to; i++) {
    cumulative += dt[i]! * 1000 * factor;
    let next = base + Math.round(cumulative);
    if (next <= previous) next = previous + 1;
    else if (next - previous > 100) next = previous + 100;
    timestamps[i + 1] = next;
    previous = next;
  }
  const shift = timestamps[to]! - original[to]!;
  for (let i = to + 1; i < packets.length; i++) timestamps[i] = original[i]! + shift;
  return packets.map((packet, index) => (timestamps[index] === original[index] ? packet : { ...packet, TimestampMS: timestamps[index]! }));
}

function fasterLapIndex(packetsByLap: readonly TelemetryPacket[][], framesByLap: readonly (readonly number[])[]): number {
  let fastest = 0;
  let shortest = Infinity;
  for (let lapIndex = 0; lapIndex < packetsByLap.length; lapIndex++) {
    const packets = packetsByLap[lapIndex]!;
    const frames = framesByLap[lapIndex]!;
    const elapsed = (packets[frames[frames.length - 1]!]!.TimestampMS - packets[frames[0]!]!.TimestampMS) / 1000;
    if (elapsed < shortest) {
      shortest = elapsed;
      fastest = lapIndex;
    }
  }
  return fastest;
}

describe("personal racing line corner confidence (AC Evo capture)", () => {
  let input: RacingLineBuildInput;
  let ready: ReadyRacingLine;

  beforeAll(async () => {
    const fixture = await decodeRacingLineFixture("ac-evo");
    const chosen = chooseBasisLaps(fixture.laps, null);
    const built = racingLineBuildInputFromLaps(fixture.gameId, fixture.trackId, chosen.laps, "fixture", chosen.scope);
    if (!("lapIds" in built)) throw new Error(`no build input: ${JSON.stringify(built)}`);
    input = built;
    ready = solveReady(input);
  }, 120_000);

  test("every corner has a confidence value and the ready line parses", () => {
    expect(PersonalRacingLineSchema.safeParse(ready).success).toBe(true);
    expect(ready.corners.length).toBeGreaterThan(0);
    for (const corner of ready.corners) {
      expect(corner.confidence === "high" || corner.confidence === "low").toBe(true);
    }
  });

  test("a corner with only one clean basis pass is low", () => {
    const chosen = pickCorner(ready, input.telemetry);
    const frames = chosen.framesByLap[0]!;
    const center = Math.floor(frames.length / 2);
    const masked = [frames[center - 1]!, frames[center]!, frames[center + 1]!];
    const telemetry = input.telemetry.map((packets, lapIndex) => (lapIndex === 0 ? markPit(packets, masked) : packets));
    const variant = solveReady({ ...input, telemetry });
    expect(variant.corners[chosen.index]?.confidence).toBe("low");
  }, 120_000);

  test("slowing one lap through a corner does not change its confidence", () => {
    const chosen = pickCorner(ready, input.telemetry);
    const telemetry = input.telemetry.map((packets, lapIndex) => (lapIndex === 0 ? scaleZoneTimestamps(packets, chosen.framesByLap[0]!, SLOW_FACTOR) : packets));
    const variant = solveReady({ ...input, telemetry });
    expect(chosen.corner.confidence).toBe("high");
    expect(variant.corners[chosen.index]?.confidence).toBe(chosen.corner.confidence);
  }, 120_000);

  test("one faster clean pass does not flip a corner low, two do", () => {
    const chosen = pickCorner(ready, input.telemetry);
    const faster = fasterLapIndex(input.telemetry, chosen.framesByLap);
    const oneFast = input.telemetry.map((packets, lapIndex) => (lapIndex === faster ? scaleZoneTimestamps(packets, chosen.framesByLap[lapIndex]!, FAST_FACTOR) : packets));
    expect(solveReady({ ...input, telemetry: oneFast }).corners[chosen.index]?.confidence).toBe("high");
    const twoFast = input.telemetry.map((packets, lapIndex) => scaleZoneTimestamps(packets, chosen.framesByLap[lapIndex]!, FAST_FACTOR));
    expect(solveReady({ ...input, telemetry: twoFast }).corners[chosen.index]?.confidence).toBe("low");
  }, 120_000);

  test("confidence needs two repeated passes beyond the larger of the absolute and relative tolerance", () => {
    const modelTime = 3;
    const tolerance = Math.max(CONFIDENCE_ABSOLUTE_TOLERANCE_SECONDS, CONFIDENCE_RELATIVE_TOLERANCE * modelTime);
    expect(cornerConfidence([], modelTime)).toBe("low");
    expect(cornerConfidence([modelTime - tolerance * 2], modelTime)).toBe("low");
    expect(cornerConfidence([modelTime - tolerance * 2, modelTime - tolerance * 0.5], modelTime)).toBe("high");
    expect(cornerConfidence([modelTime - tolerance * 2, modelTime - tolerance * 2], modelTime)).toBe("low");
  });

  test("a corner zone that wraps the start/finish line is measured correctly", () => {
    const lineLength = 100;
    const lapPeriod = 20;
    const framesFrom = (startDistance: number): ZonePassFrame[] => {
      const frames: ZonePassFrame[] = [];
      for (let i = 0; i < 20; i++) frames.push({ distance: (startDistance + i * 5) % lineLength, elapsed: i, masked: false });
      return frames;
    };
    for (const startDistance of [0, 5, 70]) {
      const pass = measureZonePass(framesFrom(startDistance), lineLength, lapPeriod, 90, 10);
      expect(pass?.clean).toBe(true);
      expect(pass?.time).toBeCloseTo(4, 6);
    }
    const masked = framesFrom(0).map((frame, index) => (index === 0 ? { ...frame, masked: true } : frame));
    expect(measureZonePass(masked, lineLength, lapPeriod, 90, 10)?.clean).toBe(false);
    const modelTime = zoneProfileTime({
      distance: Float64Array.from([0, 25, 50, 75]),
      speed: Float64Array.from([10, 10, 10, 10]),
      length: lineLength,
    }, 90, 10);
    expect(modelTime).toBeCloseTo(2, 6);
  });
});
