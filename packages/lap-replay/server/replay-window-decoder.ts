import { carriedLapFrames } from "@raceiq/analysis-core/racing/laps/lap-clock";
import type { LapRange } from "@raceiq/backend-core/db/lap-range";
import { defineLapRangeJob } from "@raceiq/backend-core/db/lap-range-fan-out";
import { getLapSliceSource, type LapRangeResult } from "@raceiq/backend-core/db/lap-range-queries";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import type { ReplayWindowAxis, ReplayWindowChannels } from "@raceiq/lap-replay-contracts";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

interface ReplayWindowSpan {
  readonly axis: ReplayWindowAxis;
  readonly start: number;
  readonly end: number;
}

/** Channels of one lap back to back in `buffer`, in channel order. */
export interface ReplayWindowSamples {
  readonly lapTime: number;
  readonly count: number;
  readonly buffer: ArrayBuffer;
}

interface Sample {
  packet: TelemetryPacket;
  /** Numbers of the packets this sample stands for; more than one when they share an instant. */
  readonly firstIndex: number;
  lastIndex: number;
  readonly time: number;
  fraction: number;
}

interface LapPackets {
  readonly packets: readonly TelemetryPacket[];
  /** Number of each packet in the whole lap. */
  readonly numbers: readonly number[];
  readonly times: readonly number[];
}

const FLOAT_CHANNELS = ["timeS", "fraction", "x", "y", "z", "yaw", "speed"] as const;
const BYTE_CHANNELS = ["throttle", "brake"] as const;
const SAMPLE_INTERVAL_SECONDS = 0.05;
const CLOCK_ROUNDING_SECONDS = 1e-4;
/** A larger step between two packets is a jump, not driving. Matches the step lap slices are indexed with. */
const LONGEST_DRIVEN_STEP = 0.5;
// Some games send several packets per instant. A window's outermost instant takes its last packet, so read past it.
const TIME_MARGIN_SECONDS = 0.1;
const FRACTION_MARGIN = 0.002;
/** The first packet is usually a few frames past the line; reading a little further covers that shift in one read. */
const CLOCK_ORIGIN_ALLOWANCE_SECONDS = 0.25;
// Same limits as the replay of laps A and B in `ui/spectate-replay.ts`.
const CLOCK_ADVANCE_SECONDS = 0.001;
const AC_EVO_CLOCK_JITTER_SECONDS = 0.25;

const hasPosition = ({ PositionX, PositionZ }: TelemetryPacket) => Number.isFinite(PositionX) && Number.isFinite(PositionZ) && (PositionX !== 0 || PositionZ !== 0);

export function replayWindowRange({ axis, start, end }: ReplayWindowSpan): LapRange {
  return axis === "time"
    ? { axis, start, end: end + CLOCK_ORIGIN_ALLOWANCE_SECONDS + TIME_MARGIN_SECONDS }
    : { axis: "distance", start: start - FRACTION_MARGIN, end: end + FRACTION_MARGIN };
}

/** First clock interval of the lap. Null when a slice has no clock or the clock never advances. */
async function openingClockInterval(lapId: number): Promise<readonly [number, number] | null> {
  const slices = (await getLapSliceSource(lapId))?.index.slices ?? [];
  let opening: readonly [number, number] | undefined;
  let latest = -Infinity;
  for (const { intervals } of slices.filter(({ packetCount }) => packetCount > 0)) {
    if (!intervals.time) return null;
    for (const interval of intervals.time) {
      opening ??= interval;
      latest = Math.max(latest, interval[1]);
    }
  }
  return opening && latest > opening[0] + CLOCK_ADVANCE_SECONDS ? opening : null;
}

/** Lap clock at the replay's zero, read from the slice index. Null when only the whole lap can tell. */
async function slicedClockOrigin({ lap, facts }: LapRangeResult, read: (range: LapRange) => Promise<LapRangeResult>): Promise<number | null> {
  const { largestClockRollback } = facts;
  if (largestClockRollback === null || largestClockRollback > (lap.gameId === "ac-evo" ? AC_EVO_CLOCK_JITTER_SECONDS : 0)) return null;
  const opening = await openingClockInterval(lap.id);
  if (!opening) return null;
  if (facts.carriedFrames) return 0;
  if (largestClockRollback === 0) return opening[0] >= 0 ? opening[0] : null;
  const first = await read({ axis: "time", start: opening[0], end: opening[1] });
  const clock = first.firstPacketIndex === 0 ? first.packets[0]!.CurrentLap : -1;
  return clock >= 0 ? clock : null;
}

function packetsOf({ packets, runs, facts }: LapRangeResult, origin: number): LapPackets {
  const numbers = runs.flatMap(({ firstPacketIndex, packetCount }) => Array.from({ length: packetCount }, (_, offset) => firstPacketIndex + offset));
  const carried = facts.carriedFrames;
  return { packets, numbers, times: packets.map(({ CurrentLap }, index) => (carried && numbers[index]! < carried.count ? CurrentLap - carried.lineClock : CurrentLap) - origin) };
}

const observedMilliseconds = (packet: TelemetryPacket) => packet.extendedRaceIQ?.frameTimeMs ?? packet.TimestampMS;

/** The replay clock of laps A and B, computed from every packet. */
function wholeLapPackets(gameId: GameId, telemetry: TelemetryPacket[]): LapPackets {
  const packets = getServerGame(gameId).lapPolicy?.replayPackets?.(telemetry) ?? telemetry;
  const carried = carriedLapFrames(packets);
  const clock = packets.map(({ CurrentLap }, index) => (carried && index < carried.count ? CurrentLap - carried.lineClock : CurrentLap));
  const observed = packets.map((packet) => (observedMilliseconds(packet) - observedMilliseconds(packets[0]!)) / 1000);
  let origin: number | null = null;
  if (clock.some((value, index) => index > 0 && value > clock[index - 1]! + CLOCK_ADVANCE_SECONDS)) {
    const first = clock.findIndex((value) => value >= 0);
    if (carried) origin = 0;
    else if (first >= 0) origin = clock[first]! - Math.max(0, observed[first]!);
  }
  return { packets, numbers: packets.map((_, index) => index), times: clock.map((value, index) => (origin !== null && value >= 0 ? value - origin : observed[index]!)) };
}

function drivenDistance({ firstDistance, lastDistance }: LapRangeResult["facts"]): number {
  return firstDistance !== null && lastDistance !== null && lastDistance > firstDistance ? lastDistance - firstDistance : Number.NaN;
}

/** Packets sharing an instant become one sample with the latest reading, as in the replay of laps A and B. */
function toSamples({ packets, numbers, times }: LapPackets, facts: LapRangeResult["facts"], gameId: GameId): Sample[] {
  const lapDistance = drivenDistance(facts);
  const toleratedRollback = gameId === "ac-evo" ? AC_EVO_CLOCK_JITTER_SECONDS : CLOCK_ADVANCE_SECONDS;
  const samples: Sample[] = [];
  for (const [index, packet] of packets.entries()) {
    const previous = samples.at(-1);
    const recorded = times[index]!;
    if (!Number.isFinite(recorded) || recorded < 0) continue;
    if (previous && previous.time - recorded > toleratedRollback) break;
    const time = previous && recorded < previous.time ? previous.time : recorded;
    const fraction = (packet.DistanceTraveled - facts.firstDistance!) / lapDistance;
    const number = numbers[index]!;
    if (previous?.time === time && previous.lastIndex === number - 1) Object.assign(previous, { packet, fraction, lastIndex: number });
    else samples.push({ packet, firstIndex: number, lastIndex: number, time, fraction });
  }
  return samples;
}

function areConsecutive(a: Sample | undefined, b: Sample | undefined): boolean {
  return a !== undefined && b !== undefined && a.lastIndex + 1 === b.firstIndex;
}

function drivesAcross({ axis, start, end }: ReplayWindowSpan, from: number, to: number): boolean {
  return Math.min(from, to) < start && Math.max(from, to) > end && (axis === "time" || Math.abs(to - from) <= LONGEST_DRIVEN_STEP);
}

/** Flags every sample inside the span and the one before and after it, or both around a span that falls between two. */
function flagSelected(samples: readonly Sample[], span: ReplayWindowSpan): Uint8Array {
  const position = (sample: Sample) => (span.axis === "time" ? sample.time : sample.fraction);
  const selected = new Uint8Array(samples.length);
  for (const [index, sample] of samples.entries()) {
    const at = position(sample), before = samples[index - 1];
    const followsBefore = areConsecutive(before, sample);
    if (at >= span.start && at <= span.end) {
      selected[index] = 1;
      if (followsBefore) selected[index - 1] = 1;
      if (areConsecutive(sample, samples[index + 1])) selected[index + 1] = 1;
    } else if (followsBefore && drivesAcross(span, position(before!), at)) selected[index - 1] = selected[index] = 1;
  }
  return selected;
}

/** Stretches of consecutive samples inside the span, each with the sample before and after it. */
function selectRuns(samples: readonly Sample[], span: ReplayWindowSpan): Sample[][] {
  const selected = flagSelected(samples, span);
  const runs: Sample[][] = [];
  for (const [index, sample] of samples.entries()) {
    if (!selected[index]) continue;
    if (selected[index - 1] && areConsecutive(samples[index - 1], sample)) runs.at(-1)!.push(sample);
    else runs.push([sample]);
  }
  return runs;
}

function thin(run: readonly Sample[]): Sample[] {
  let kept = -Infinity;
  return run.filter(({ time }, index) => {
    if (index !== 0 && index !== run.length - 1 && time - kept < SAMPLE_INTERVAL_SECONDS - CLOCK_ROUNDING_SECONDS) return false;
    kept = time;
    return true;
  });
}

function encodeSamples(lapTime: number, samples: readonly Sample[]): ReplayWindowSamples {
  const count = samples.length;
  const buffer = new ArrayBuffer(count * (FLOAT_CHANNELS.length * Float32Array.BYTES_PER_ELEMENT + BYTE_CHANNELS.length));
  const floats = new Float32Array(buffer, 0, count * FLOAT_CHANNELS.length);
  const bytes = new Uint8Array(buffer, floats.byteLength);
  for (const [index, { packet, time, fraction }] of samples.entries()) {
    const placed = hasPosition(packet);
    const values: Record<(typeof FLOAT_CHANNELS)[number], number> = {
      timeS: time, fraction,
      x: placed ? packet.PositionX : Number.NaN, y: placed ? packet.PositionY : Number.NaN, z: placed ? packet.PositionZ : Number.NaN,
      yaw: packet.Yaw, speed: packet.Speed,
    };
    for (const [channel, name] of FLOAT_CHANNELS.entries()) floats[channel * count + index] = values[name];
    bytes[index] = packet.Accel;
    bytes[count + index] = packet.Brake;
  }
  return { lapTime, count, buffer };
}

export function encodeReplayWindowChannels({ buffer, count }: ReplayWindowSamples): ReplayWindowChannels {
  const base64 = (offset: number, length: number) => Buffer.from(buffer, offset, length).toString("base64");
  const floatBytes = count * Float32Array.BYTES_PER_ELEMENT;
  const channels = Object.fromEntries([
    ...FLOAT_CHANNELS.map((name, index) => [name, base64(index * floatBytes, floatBytes)]),
    ...BYTE_CHANNELS.map((name, index) => [name, base64(FLOAT_CHANNELS.length * floatBytes + index * count, count)]),
  ]);
  return channels as Record<(typeof FLOAT_CHANNELS)[number] | (typeof BYTE_CHANNELS)[number], string>;
}

/** Null for a lap that has no world position, or no track position when the window is one. */
async function readReplayWindow(first: LapRangeResult, span: ReplayWindowSpan, read: (range: LapRange) => Promise<LapRangeResult>): Promise<ReplayWindowSamples | null> {
  const { id, gameId, lapTime } = first.lap;
  // The iRacing SDK reports no world position.
  if (gameId === "iracing" || (span.axis === "position" && !first.axisAvailable)) return null;

  let source: LapPackets;
  const origin = await slicedClockOrigin(first, read);
  if (origin === null) {
    const whole = await getLapById(id);
    if (!whole?.telemetry.length) throw new Error("Lap changed while it was read");
    source = wholeLapPackets(gameId, whole.telemetry);
  } else {
    const shifted = span.axis === "time" && origin > CLOCK_ORIGIN_ALLOWANCE_SECONDS;
    source = packetsOf(shifted ? await read({ axis: "time", start: span.start + origin, end: span.end + origin + TIME_MARGIN_SECONDS }) : first, origin);
  }

  const samples = selectRuns(toSamples(source, first.facts, gameId), span).flatMap(thin);
  // A window can fall into a short stretch without positions, so only the whole lap proves there are none.
  if (samples.length > 0 && !samples.some(({ packet }) => hasPosition(packet)) && !(await getLapById(id))?.telemetry.some(hasPosition)) return null;
  return encodeSamples(lapTime, samples);
}

export const replayWindowJob = defineLapRangeJob("replay-window", readReplayWindow, { type: "replay-window", transferValue: (samples) => (samples ? [samples.buffer] : []) });
