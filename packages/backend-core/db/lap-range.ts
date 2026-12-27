import { carriedLapFrames, type CarriedLapFrames } from "@raceiq/analysis-core/racing/laps/lap-clock";
import { MAX_DRIVEN_STEP } from "@raceiq/capture-formats/session/slice-plan";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryFrameView } from "@raceiq/shared/telemetry/resolver/contracts";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { compileTelemetryResolver } from "@raceiq/telemetry-core/telemetry/resolver/compile";

/** The game's own lap fraction, distance driven as a fraction of the lap's total, or seconds since the lap started. */
export type LapRangeAxis = "fraction" | "distance" | "time";
export const LAP_RANGE_AXES: readonly LapRangeAxis[] = ["fraction", "distance", "time"];

/** Inclusive. On the fraction and distance axes `start > end` wraps past the finish line. */
export interface LapRange {
  readonly axis: LapRangeAxis;
  readonly start: number;
  readonly end: number;
}

export type PositionInterval = readonly [min: number, max: number];

/** Properties of the whole lap that a part of it cannot know. */
export interface LapRangeFacts {
  readonly packetCount: number;
  readonly firstDistance: number | null;
  readonly lastDistance: number | null;
  readonly distanceMovesForward: boolean;
  /** Largest step back of the lap clock from the latest value before it, 0 when it never goes back, null when a packet has no clock. */
  readonly largestClockRollback: number | null;
  readonly carriedFrames: CarriedLapFrames | null;
  /** Axes on which the lap has positions. */
  readonly axes: Readonly<Record<LapRangeAxis, boolean>>;
}

export interface LapPacketRun {
  readonly firstPacketIndex: number;
  readonly packets: TelemetryPacket[];
}

type PositionReader = (packet: TelemetryPacket, index: number) => number | null;

const MAX_INTERVALS = 8;
const compileFractionResolver = (gameId: GameId) => compileTelemetryResolver({ simulator: gameId, requested: [{ semanticId: "timing.lap-fraction" }] });
const fractionResolvers = new Map<GameId, ReturnType<typeof compileFractionResolver>>();

function fractionReader(gameId: GameId): PositionReader {
  let resolver = fractionResolvers.get(gameId);
  if (!resolver) fractionResolvers.set(gameId, resolver = compileFractionResolver(gameId));
  const compiled = resolver;
  const slot = compiled.slot("timing.lap-fraction");
  let view: TelemetryFrameView | undefined;
  return (packet, index) => {
    view = compiled.createFrameView(packet, { timestamp: { domain: "session", milliseconds: packet.TimestampMS }, updateSequence: BigInt(index) }, view);
    const value = view.readNumber(slot);
    return value !== undefined && Number.isFinite(value) && value >= 0 && value <= 1 ? value : null;
  };
}

type PositionFacts = Pick<LapRangeFacts, "firstDistance" | "lastDistance" | "carriedFrames">;

function positionReader(gameId: GameId, facts: PositionFacts, axis: LapRangeAxis): PositionReader {
  if (axis === "fraction") return fractionReader(gameId);
  if (axis === "time") {
    const { carriedFrames } = facts;
    return ({ CurrentLap }, index) => {
      if (!Number.isFinite(CurrentLap)) return null;
      return carriedFrames && index < carriedFrames.count ? CurrentLap - carriedFrames.lineClock : CurrentLap;
    };
  }
  const { firstDistance, lastDistance } = facts;
  if (firstDistance === null || lastDistance === null || lastDistance <= firstDistance) return () => null;
  const total = lastDistance - firstDistance;
  return ({ DistanceTraveled }) => Number.isFinite(DistanceTraveled) ? (DistanceTraveled - firstDistance) / total : null;
}

function finiteOrNull(value: number | undefined): number | null {
  // JSON drops the sign of -0, so it must not reach a stored fact.
  return value !== undefined && Number.isFinite(value) ? value + 0 : null;
}

function movesForward(packets: readonly TelemetryPacket[], read: PositionReader): boolean {
  let previous = -Infinity;
  for (let index = 0; index < packets.length; index++) {
    const position = read(packets[index]!, index);
    if (position === null || position < previous) return false;
    previous = position;
  }
  return true;
}

function largestRollback(packets: readonly TelemetryPacket[], read: PositionReader): number | null {
  let latest = -Infinity;
  let largest = 0;
  for (let index = 0; index < packets.length; index++) {
    const position = read(packets[index]!, index);
    if (position === null) return null;
    largest = Math.max(largest, latest - position);
    latest = Math.max(latest, position);
  }
  return largest;
}

export function lapPositions(gameId: GameId, facts: PositionFacts, axis: LapRangeAxis, packets: readonly TelemetryPacket[]): (number | null)[] {
  return packets.map(positionReader(gameId, facts, axis));
}

export function describeLapPackets(gameId: GameId, packets: readonly TelemetryPacket[]): LapRangeFacts {
  const positions: PositionFacts = {
    firstDistance: finiteOrNull(packets[0]?.DistanceTraveled),
    lastDistance: finiteOrNull(packets.at(-1)?.DistanceTraveled),
    carriedFrames: carriedLapFrames(packets),
  };
  const hasPosition = (axis: LapRangeAxis) => {
    const read = positionReader(gameId, positions, axis);
    return packets.some((packet, index) => read(packet, index) !== null);
  };
  return {
    ...positions,
    packetCount: packets.length,
    distanceMovesForward: movesForward(packets, ({ DistanceTraveled }) => Number.isFinite(DistanceTraveled) ? DistanceTraveled : null),
    largestClockRollback: largestRollback(packets, positionReader(gameId, positions, "time")),
    axes: { fraction: hasPosition("fraction"), distance: hasPosition("distance"), time: hasPosition("time") },
  };
}

/** Whether the car can have driven between two neighbouring positions, so everything between them was covered too. */
function areJoined(axis: LapRangeAxis, a: number, b: number): boolean {
  return axis === "time" || Math.abs(a - b) <= MAX_DRIVEN_STEP;
}

function overlaps({ start, end }: LapRange, min: number, max: number): boolean {
  return start <= end ? max >= start && min <= end : max >= start || min <= end;
}

/**
 * Positions covered by packets `first` to `first + count`, including the step to the packet on either side so that a
 * range between two slices finds both. Null when a packet has no position.
 */
export function coveredIntervals(axis: LapRangeAxis, positions: readonly (number | null)[], first: number, count: number): PositionInterval[] | null {
  const intervals: [number, number][] = [];
  let previous: number | null = null;
  const last = Math.min(positions.length - 1, first + count);
  for (let index = Math.max(0, first - 1); index <= last; index++) {
    const position = positions[index] ?? null;
    if (position === null) return null;
    const open = intervals.at(-1);
    if (open && previous !== null && areJoined(axis, previous, position)) {
      open[0] = Math.min(open[0], position);
      open[1] = Math.max(open[1], position);
    } else if (intervals.push([position, position]) > MAX_INTERVALS) {
      return null;
    }
    previous = position;
  }
  return intervals;
}

export function intervalsMatch(intervals: readonly PositionInterval[] | null, range: LapRange): boolean {
  return intervals === null || intervals.some(([min, max]) => overlaps(range, min, max));
}

export function assertLapRange({ axis, start, end }: LapRange): void {
  if (!Number.isFinite(start) || !Number.isFinite(end)) throw new RangeError("Lap range bounds must be finite numbers");
  if (axis === "time" && start > end) throw new RangeError("A lap time range cannot wrap");
}

function flagSelected(gameId: GameId, facts: LapRangeFacts, range: LapRange, parts: readonly LapPacketRun[]): Uint8Array {
  const read = positionReader(gameId, facts, range.axis);
  const selected = new Uint8Array(facts.packetCount);
  let previous: number | null = null;
  let previousIndex = -1;
  for (const { firstPacketIndex, packets } of parts) {
    for (let offset = 0; offset < packets.length; offset++) {
      const index = firstPacketIndex + offset;
      const position = read(packets[offset]!, index);
      if (position === null || overlaps(range, position, position)) {
        selected.fill(1, Math.max(0, index - 1), index + 2);
      } else if (previous !== null && previousIndex === index - 1 && areJoined(range.axis, previous, position) &&
          overlaps(range, Math.min(previous, position), Math.max(previous, position))) {
        selected.fill(1, index - 1, index + 1);
      }
      previous = position;
      previousIndex = index;
    }
  }
  return selected;
}

/**
 * Packets inside the range, packets without a position, both packets around a range that falls between them, and one
 * packet on each side. `parts` are the loaded pieces of the lap in order; pieces that were not needed may be missing.
 */
export function selectLapRange(gameId: GameId, facts: LapRangeFacts, range: LapRange, parts: readonly LapPacketRun[]): LapPacketRun[] {
  const selected = flagSelected(gameId, facts, range, parts);
  const runs: LapPacketRun[] = [];
  let found = 0;
  for (const { firstPacketIndex, packets } of parts) {
    for (let offset = 0; offset < packets.length; offset++) {
      const index = firstPacketIndex + offset;
      if (selected[index] === 0) continue;
      const run = runs.at(-1);
      if (run && run.firstPacketIndex + run.packets.length === index) run.packets.push(packets[offset]!);
      else runs.push({ firstPacketIndex: index, packets: [packets[offset]!] });
      found++;
    }
  }
  if (found !== selected.reduce((sum, value) => sum + value, 0)) throw new Error("Lap slice index left out a packet the range needs");
  return runs;
}
