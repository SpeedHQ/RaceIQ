import { expect } from "bun:test";
import { isDeepStrictEqual } from "node:util";
import { eq } from "drizzle-orm";
import { lapClockSeconds } from "@raceiq/analysis-core/racing/laps/lap-clock";
import { lapEvidenceTools, lapChannelReader } from "@raceiq/assistant/mastra/tools/lap-evidence";
import { bindLapScope } from "@raceiq/assistant/mastra/tools/lap-scope";
import type { LapRange, LapRangeAxis } from "@raceiq/backend-core/db/lap-range";
import { getLapSliceSource, readLapRange, type LapRangeResult } from "@raceiq/backend-core/db/lap-range-queries";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { decodeLapSlices, finishLapSlice, type DecodedLapSlice, type LapSliceSource } from "@raceiq/backend-core/db/lap-slices";
import { cacheDelete, finishLapPackets } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { db } from "@raceiq/db";
import { lapSliceIndexes } from "@raceiq/db/schema";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

/** Fields of `lmu` that come from the opponent file, which saved-lap reads do not open. `lmuContext.competitors` comes from it too. */
export const LMU_OPPONENT_FIELDS = [
  "playerCarIndex", "competitorCarIndex", "competitorPosition", "competitorLapsComplete", "competitorDriverName",
  "competitorCarClassId", "competitorLastLapTime", "competitorBestLapTime", "competitorPositionX", "competitorPositionY",
  "competitorPositionZ", "competitorSpeed", "competitorInPits", "competitorPathLateral", "competitorTrackEdge",
  "competitorEstimatedTime", "competitorClassPosition", "competitorYaw",
] as const;

export type WholeLap = NonNullable<Awaited<ReturnType<typeof getLapById>>>;

/** A whole lap that is not left in the lap cache, where it would answer the range reads under test. */
export async function loadWholeLap(lapId: number): Promise<WholeLap> {
  cacheDelete(lapId);
  const lap = await getLapById(lapId);
  cacheDelete(lapId);
  if (!lap || lap.parseError || lap.telemetry.length === 0) throw new Error(`Lap ${lapId} did not load: ${lap?.parseError ?? "no telemetry"}`);
  return lap;
}

function withoutLmuOpponents(packet: TelemetryPacket): TelemetryPacket {
  if (!packet.lmu && !packet.lmuContext) return packet;
  const stripped: TelemetryPacket = { ...packet };
  if (packet.lmu) {
    const lmu: Record<string, unknown> = { ...packet.lmu };
    for (const field of LMU_OPPONENT_FIELDS) delete lmu[field];
    stripped.lmu = lmu as unknown as TelemetryPacket["lmu"];
  }
  if (packet.lmuContext) {
    const { competitors: _, ...context } = packet.lmuContext;
    stripped.lmuContext = context as unknown as TelemetryPacket["lmuContext"];
  }
  return stripped;
}

export function withoutOpponents(packets: readonly TelemetryPacket[]): TelemetryPacket[] {
  return packets.map(withoutLmuOpponents);
}

/** Strict packet comparison that names the first difference instead of printing thousands of packets. */
export function expectSamePackets(actual: readonly TelemetryPacket[], whole: readonly TelemetryPacket[], first: number, label: string): void {
  for (let offset = 0; offset < actual.length; offset++) {
    if (isDeepStrictEqual(actual[offset], whole[first + offset])) continue;
    expect({ label, packet: first + offset, value: actual[offset] }).toStrictEqual({ label, packet: first + offset, value: whole[first + offset]! });
    throw new Error(`${label}: packet ${first + offset} differs`);
  }
}

/** The same check on the ends of the run and on every sixteenth packet between, for packets whose values were already compared in full. */
function expectSampledPackets(actual: readonly TelemetryPacket[], whole: readonly TelemetryPacket[], first: number, label: string): void {
  for (let offset = 0; offset < actual.length; offset = offset === actual.length - 1 ? actual.length : Math.min(offset + 16, actual.length - 1)) {
    expectSamePackets(actual.slice(offset, offset + 1), whole, first + offset, label);
  }
}

/** Positions worked out from the whole lap without the code under test. */
export function wholeLapPositions(lap: WholeLap, axis: LapRangeAxis): (number | null)[] {
  if (axis === "time") return [...lapClockSeconds(lap.telemetry)].map((value) => Number.isFinite(value) ? value : null);
  if (axis === "fraction") {
    const reader = lapChannelReader(lap, []);
    return lap.telemetry.map((_, index) => reader.read(index).fraction);
  }
  const first = lap.telemetry[0]!.DistanceTraveled;
  const total = lap.telemetry.at(-1)!.DistanceTraveled - first;
  return lap.telemetry.map(({ DistanceTraveled }) => total > 0 && Number.isFinite(DistanceTraveled) ? (DistanceTraveled - first) / total : null);
}

/** Packet numbers a range must return: positions inside it or unknown, a step across it, and one neighbour on each side. */
function expectedPacketNumbers(positions: readonly (number | null)[], { axis, start, end }: LapRange): number[] {
  const inside = (value: number) => start <= end ? value >= start && value <= end : value >= start || value <= end;
  const wanted = new Set<number>();
  positions.forEach((position, index) => {
    if (position === null || inside(position)) {
      for (const near of [index - 1, index, index + 1]) if (near >= 0 && near < positions.length) wanted.add(near);
      return;
    }
    const previous = positions[index - 1] ?? null;
    if (previous === null || start > end || (axis !== "time" && Math.abs(position - previous) > 0.5)) return;
    if (Math.max(previous, position) >= start && Math.min(previous, position) <= end) wanted.add(index - 1).add(index);
  });
  return [...wanted].sort((a, b) => a - b);
}

export function packetNumbers({ runs }: Pick<LapRangeResult, "runs">): number[] {
  return runs.flatMap(({ firstPacketIndex, packetCount }) => Array.from({ length: packetCount }, (_, offset) => firstPacketIndex + offset));
}

export async function readRange(lapId: number, range: LapRange): Promise<LapRangeResult> {
  const result = await readLapRange(lapId, range);
  if (!result) throw new Error(`Lap ${lapId} was not found`);
  return result;
}

export async function expectRange(
  lapId: number, wholePackets: readonly TelemetryPacket[], positions: readonly (number | null)[], range: LapRange, source: LapRangeResult["source"] = "slices",
  comparePackets = expectSamePackets,
): Promise<LapRangeResult> {
  const label = `lap ${lapId} ${range.axis} ${range.start}..${range.end}`;
  const result = await readRange(lapId, range);
  expect({ label, source: result.source, axisAvailable: result.axisAvailable }).toEqual({ label, source, axisAvailable: true });
  const numbers = packetNumbers(result);
  if (!isDeepStrictEqual(numbers, expectedPacketNumbers(positions, range))) expect({ label, numbers }).toEqual({ label, numbers: expectedPacketNumbers(positions, range) });
  expect(result.packets.length).toBe(numbers.length);
  expect(result.firstPacketIndex).toBe(numbers[0] ?? null);
  let offset = 0;
  for (const { firstPacketIndex, packetCount } of result.runs) {
    comparePackets(result.packets.slice(offset, offset + packetCount), wholePackets, firstPacketIndex, label);
    offset += packetCount;
  }
  return result;
}

/** `expectRange` for many windows over packets that another check of the same test file compares in full. */
export const expectRangeSampled = (lapId: number, wholePackets: readonly TelemetryPacket[], positions: readonly (number | null)[], range: LapRange, source?: LapRangeResult["source"]) =>
  expectRange(lapId, wholePackets, positions, range, source, expectSampledPackets);

export async function requireSlices(lapId: number): Promise<LapSliceSource> {
  const source = await getLapSliceSource(lapId);
  if (!source) {
    const row = await db.select({ failure: lapSliceIndexes.failure }).from(lapSliceIndexes).where(eq(lapSliceIndexes.lapId, lapId)).get();
    throw new Error(`Lap ${lapId} has no usable slice index: ${row ? row.failure ?? "stale" : "never sliced"}`);
  }
  return source;
}

/** Joins every slice of a lap, in order, and applies the running-start trim and delayed finish once. */
function joinLapSlices(index: LapSliceSource["index"], slices: readonly DecodedLapSlice[]): TelemetryPacket[] {
  if (slices.length !== index.slices.length || slices.some(({ slice }, position) => slice !== position)) {
    throw new Error("Joining a lap needs every slice in order");
  }
  const packets = slices.flatMap((slice) => slice.packets);
  finishLapPackets(packets, slices.at(-1)?.trailing ?? null, getServerGame(index.gameId));
  return packets;
}

/** Decodes every slice by itself, then joined, and compares each with its packets of the whole lap. */
export async function expectEverySlice(source: LapSliceSource, wholePackets: readonly TelemetryPacket[]): Promise<void> {
  const { index, lapId } = source;
  let nextPacket = 0;
  const decoded = [];
  const compared = new Set<TelemetryPacket>();
  for (let slice = 0; slice < index.slices.length; slice++) {
    const { firstPacketIndex, packetCount } = index.slices[slice]!;
    expect({ lapId, slice, firstPacketIndex }).toEqual({ lapId, slice, firstPacketIndex: nextPacket });
    const [alone] = await decodeLapSlices(source, [slice]);
    const packets = finishLapSlice(index, alone!);
    expect({ lapId, slice, packetCount: packets.length }).toEqual({ lapId, slice, packetCount });
    expectSamePackets(packets, wholePackets, firstPacketIndex, `lap ${lapId} slice ${slice}`);
    for (const packet of packets) compared.add(packet);
    decoded.push(alone!);
    nextPacket += packetCount;
  }
  expect(nextPacket).toBe(wholePackets.length);
  const joined = joinLapSlices(index, decoded);
  expect(joined.length).toBe(wholePackets.length);
  for (const [packet, value] of joined.entries()) {
    if (!compared.has(value) || value.CurrentLap !== wholePackets[packet]!.CurrentLap) expectSamePackets([value], wholePackets, packet, `lap ${lapId} joined`);
  }
}

/** The first slice that decodes wrongly, or not at all, when its saved parser state is taken away. */
export async function firstSliceWrongWithoutState(source: LapSliceSource, wholePackets: readonly TelemetryPacket[]): Promise<number | null> {
  const index = { ...source.index, slices: source.index.slices.map((slice) => ({ ...slice, parserState: null })) };
  for (let slice = 1; slice < index.slices.length; slice++) {
    const { firstPacketIndex, packetCount } = index.slices[slice]!;
    if (source.index.slices[slice]!.parserState === null) continue;
    try {
      const [decoded] = await decodeLapSlices({ ...source, index }, [slice]);
      const packets = finishLapSlice(index, decoded!);
      if (!isDeepStrictEqual(packets, wholePackets.slice(firstPacketIndex, firstPacketIndex + packetCount))) return slice;
    } catch {
      return slice;
    }
  }
  return null;
}

type WindowSelection = { range: { start: number; end: number } } | { metres: { start: number; end: number } };

/** Every page of the `get-lap-window` tool. */
export async function readWindowPages(lapId: number, selection: WindowSelection): Promise<unknown[]> {
  const requestContext = bindLapScope(undefined, [lapId]);
  const pages: { nextPacket: number | null }[] = [];
  let fromPacket = 0;
  for (;;) {
    const input = { lapId, ...selection, channels: ["motion.speed", "inputs.brake"] as ("motion.speed" | "inputs.brake")[], fromPacket };
    const page = await lapEvidenceTools.get_lap_window.execute!(input, { requestContext } as never) as { nextPacket: number | null };
    if (page.nextPacket === undefined) throw new Error(`get-lap-window failed: ${JSON.stringify(page)}`);
    pages.push(page);
    if (page.nextPacket === null) return pages;
    if (page.nextPacket <= fromPacket) throw new Error(`Page after packet ${fromPacket} of lap ${lapId} does not advance: ${JSON.stringify({ ...selection, nextPacket: page.nextPacket })}`);
    fromPacket = page.nextPacket;
  }
}

export async function dropSliceIndex(lapId: number): Promise<typeof lapSliceIndexes.$inferSelect | undefined> {
  const row = await db.select().from(lapSliceIndexes).where(eq(lapSliceIndexes.lapId, lapId)).get();
  await db.delete(lapSliceIndexes).where(eq(lapSliceIndexes.lapId, lapId)).run();
  return row;
}

/** Deterministic pseudo-random numbers in [0, 1). */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

export function availableAxes({ index }: LapSliceSource): LapRangeAxis[] {
  return (["fraction", "distance", "time"] as const).filter((axis) => index.facts.axes[axis]);
}

/** Every twentieth of a lap, both sides of every slice boundary, and a window across the line. */
function windowsAround(axis: LapRangeAxis, positions: readonly (number | null)[], { index }: LapSliceSource): LapRange[] {
  const [low, high] = axis === "time" ? bounds(positions) : [0, 1];
  const span = high - low;
  const windows: LapRange[] = Array.from({ length: 20 }, (_, part) => ({ axis, start: low + (part * span) / 20, end: low + ((part + 1) * span) / 20 }));
  for (const { firstPacketIndex } of index.slices.slice(1)) {
    const boundary = positions[firstPacketIndex];
    if (boundary !== null && boundary !== undefined) windows.push({ axis, start: boundary - span * 0.002, end: boundary + span * 0.002 });
  }
  if (axis !== "time") windows.push({ axis, start: 0.97, end: 0.03 });
  return windows;
}

export function bounds(positions: readonly (number | null)[]): [low: number, high: number] {
  let low = Infinity;
  let high = -Infinity;
  for (const position of positions) {
    if (position === null) continue;
    low = Math.min(low, position);
    high = Math.max(high, position);
  }
  return [low, high];
}

/** Checks every slice and a set of ranges of one lap on each axis its index supports. */
export async function expectLapParity(lapId: number, before: WholeLap, packets: readonly TelemetryPacket[] = before.telemetry): Promise<LapSliceSource> {
  const source = await requireSlices(lapId);
  await expectEverySlice(source, packets);
  await expectRanges(source, before, packets);
  return source;
}

export async function expectRanges(source: LapSliceSource, before: WholeLap, packets: readonly TelemetryPacket[]): Promise<void> {
  cacheDelete(source.lapId);
  for (const [order, axis] of availableAxes(source).entries()) {
    const positions = wholeLapPositions(before, axis);
    const check = order === 0 ? expectRange : expectRangeSampled;
    for (const window of windowsAround(axis, positions, source)) await check(source.lapId, packets, positions, window);
  }
  cacheDelete(source.lapId);
}
