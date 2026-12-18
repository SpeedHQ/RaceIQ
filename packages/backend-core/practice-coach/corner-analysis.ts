import type { PracticeCornerPlan } from "@raceiq/shared/racing/practice/coaching";
import type { NamedSegment } from "@raceiq/shared/racing/tracks/named-segments";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { processLap } from "@raceiq/analysis-core/racing/analysis/laps/insights/process";

type Sample = { distance: number; seconds: number; speed: number; brake: number };
type PreparedLap = { id: number; length: number; format: 2025 | 2026 | null; samples: Sample[] };
type Reading = { seconds: number; speed: number };

function validSample(packet: TelemetryPacket, length: number, format: number | undefined): boolean {
  if (packet.f1?.packetFormat !== undefined && packet.f1.packetFormat !== format) return false;
  const packetLength = packet.f1?.trackLength;
  if (packetLength !== undefined && (!Number.isFinite(packetLength) || Math.abs(packetLength - length) > length * 0.01)) return false;
  return [packet.DistanceTraveled, packet.TimestampMS, packet.Speed, packet.Brake].every(Number.isFinite)
    && packet.Speed >= 0 && packet.Brake >= 0 && packet.Brake <= 255;
}

function continuousSample(previous: Sample, current: Sample): boolean {
  const dt = current.seconds - previous.seconds;
  const dd = current.distance - previous.distance;
  return dt > 0 && dt <= 0.5 && dd >= -1 && dd <= Math.max(40, Math.max(current.speed, previous.speed) * dt * 3);
}

function collectSamples(packets: readonly TelemetryPacket[], length: number, format: number | undefined): Sample[] | null {
  const samples: Sample[] = [];
  for (const packet of packets) {
    if (!validSample(packet, length, format)) return null;
    const distance = packet.DistanceTraveled;
    if (distance < 0 || distance > length) continue;
    const sample = { distance, seconds: packet.TimestampMS / 1000, speed: packet.Speed, brake: packet.Brake / 255 };
    const previous = samples.at(-1);
    if (previous && !continuousSample(previous, sample)) return null;
    if (previous && sample.distance <= previous.distance) continue;
    samples.push(sample);
  }
  return samples;
}

/** Reject partial laps and discontinuities rather than inventing missing reference data. */
export function preparePracticeLap(id: number, raw: readonly TelemetryPacket[]): PreparedLap | null {
  const packets = processLap([...raw], "f1-2025").packets;
  const length = packets.find((p) => Number.isFinite(p.f1?.trackLength) && p.f1!.trackLength! > 100)?.f1?.trackLength;
  const format = packets.find((p) => p.f1?.packetFormat === 2025 || p.f1?.packetFormat === 2026)?.f1?.packetFormat;
  if (!length || !Number.isFinite(length) || packets.length < 2) return null;
  const samples = collectSamples(packets, length, format);
  if (!samples || samples.length < 2) return null;
  if (samples[0]!.distance > length * 0.03 || samples.at(-1)!.distance < length * 0.97) return null;
  return { id, length, format: format ?? null, samples };
}

function atDistance(lap: PreparedLap, distance: number): Reading | null {
  const points = lap.samples;
  let lo = 0;
  let hi = points.length - 1;
  if (distance < points[0]!.distance || distance > points[hi]!.distance) return null;
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1;
    if (points[mid]!.distance < distance) lo = mid;
    else hi = mid;
  }
  const a = points[lo]!;
  const b = points[hi]!;
  const fraction = (distance - a.distance) / (b.distance - a.distance);
  return { seconds: a.seconds + (b.seconds - a.seconds) * fraction, speed: a.speed + (b.speed - a.speed) * fraction };
}

function measure(lap: PreparedLap, corner: NamedSegment, previousCornerEnd: number) {
  const start = lap.length * corner.startFrac;
  const end = lap.length * corner.endFrac;
  const entry = atDistance(lap, start);
  const exit = atDistance(lap, end);
  if (!entry || !exit || exit.seconds <= entry.seconds) return null;
  const approach = Math.max(0, start - 180, previousCornerEnd * lap.length);
  let brakeDistance: number | null = null;
  for (let index = 1; index < lap.samples.length; index++) {
    const previous = lap.samples[index - 1]!;
    const current = lap.samples[index]!;
    if (current.distance < approach) continue;
    if (current.distance > end) break;
    if (previous.brake <= 0.05 && current.brake >= 0.1) { brakeDistance = current.distance; break; }
  }
  return { seconds: exit.seconds - entry.seconds, exitSpeed: exit.speed, brakeDistance };
}

type PracticeLapInput = { id: number; sessionId?: number; packets: readonly TelemetryPacket[]; decodedFormat?: 2025 | 2026 };

function comparableLaps(reference: PracticeLapInput, baseline: PreparedLap, recent: readonly PracticeLapInput[]): PreparedLap[] {
  const seen = new Set([reference.id]);
  const format = reference.decodedFormat ?? baseline.format;
  const result: PreparedLap[] = [];
  for (const lap of recent) {
    if (seen.has(lap.id)) continue;
    seen.add(lap.id);
    const prepared = preparePracticeLap(lap.id, lap.packets);
    if (!prepared || Math.abs(prepared.length - baseline.length) > baseline.length * 0.01) continue;
    const otherFormat = lap.decodedFormat ?? prepared.format;
    const compatible = format !== null && otherFormat !== null
      ? format === otherFormat : reference.sessionId !== undefined && lap.sessionId === reference.sessionId;
    if (compatible) result.push(prepared);
  }
  return result;
}

function validCorner(segment: NamedSegment): boolean {
  return segment.type === "corner" && Number.isFinite(segment.startFrac) && Number.isFinite(segment.endFrac)
    && segment.startFrac >= 0 && segment.endFrac <= 1 && segment.startFrac < segment.endFrac;
}

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

function scoreCorner(baseline: PreparedLap, comparisons: PreparedLap[], segment: NamedSegment, previousCornerEnd: number): PracticeCornerPlan | null {
  const reference = measure(baseline, segment, previousCornerEnd);
  if (!reference) return null;
  const readings = comparisons.map((lap) => measure(lap, segment, previousCornerEnd));
  if (readings.some((reading) => !reading)) return null;
  const valid = readings.filter((reading): reading is NonNullable<typeof reading> => reading !== null);
  const losses = valid.map((reading) => reading.seconds - reference.seconds);
  if (losses.filter((loss) => loss >= 0.1).length < 2) return null;
  const braking = valid.map((reading) => reading.brakeDistance).filter((value): value is number => value !== null);
  return {
    referenceLapId: baseline.id,
    comparisonLapIds: comparisons.map((lap) => lap.id),
    trackLengthM: baseline.length,
    corner: {
      name: segment.name,
      ...(segment.number === undefined ? {} : { number: segment.number }),
      startFrac: segment.startFrac,
      endFrac: segment.endFrac,
      referenceTimeS: reference.seconds,
      recentMeanTimeS: mean(valid.map((reading) => reading.seconds)),
      meanLossS: mean(losses),
      referenceBrakeFrac: reference.brakeDistance === null ? null : reference.brakeDistance / baseline.length,
      recentMeanBrakeDeltaM: reference.brakeDistance === null || braking.length < 2 ? null : mean(braking) - reference.brakeDistance,
      referenceExitSpeedMps: reference.exitSpeed,
      recentMeanExitSpeedMps: mean(valid.map((reading) => reading.exitSpeed)),
    },
  };
}

/** Pick a repeated measured loss. No claim that the reference inputs caused it. */
export function buildPracticeCornerPlan(reference: PracticeLapInput, recent: readonly PracticeLapInput[], segments: readonly NamedSegment[]): PracticeCornerPlan | null {
  const baseline = preparePracticeLap(reference.id, reference.packets);
  if (!baseline) return null;
  const comparisons = comparableLaps(reference, baseline, recent);
  if (comparisons.length < 2) return null;
  const plans: PracticeCornerPlan[] = [];
  for (const segment of segments.filter(validCorner)) {
    const previousEnd = segments.reduce((end, previous) => previous.type === "corner" && previous.endFrac <= segment.startFrac ? Math.max(end, previous.endFrac) : end, 0);
    const plan = scoreCorner(baseline, comparisons, segment, previousEnd);
    if (plan) plans.push(plan);
  }
  return plans.sort((a, b) => b.corner.meanLossS - a.corner.meanLossS || a.corner.startFrac - b.corner.startFrac)[0] ?? null;
}
