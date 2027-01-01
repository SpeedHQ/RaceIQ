import { cornerInputSummary } from "./driver-inputs";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

export interface CornerDef {
  index: number;
  label: string;
  distanceStart: number;
  distanceEnd: number;
  /** Preceding corner end when only a single definition is available. */
  previousEnd?: number;
  previousStart?: number;
  touchesNext?: boolean;
}

export interface CornerMetrics {
  label: string;
  entrySpeed: number;
  minSpeed: number;
  exitSpeed: number;
  gear: number;
  /** Signed metres from corner entry to nearest observed brake onset: positive before, negative after. */
  brakeOnsetDistanceM: number | null;
  timeInCorner: number;
  avgThrottle: number;
  avgBrake: number;
  throttleOnDist: number;
  balance: "oversteer" | "understeer" | "neutral";
}

function packetSpeed(p: TelemetryPacket, factor: number): number {
  return Math.sqrt(p.VelocityX ** 2 + p.VelocityY ** 2 + p.VelocityZ ** 2) * factor;
}

const BRAKE_ONSET_THRESHOLD = 13; // ~5% of normalized 0..255 pedal travel
const BRAKE_SIGNIFICANT_THRESHOLD = 50; // retain the historical meaningful-braking threshold
const BRAKE_ZONE_END_MS = 300; // same gap as live-strategy braking zones

interface BrakeZone {
  onset: number | null;
  peak: number;
  releaseMs: number | null;
  releaseDistance: number;
}

function elapsedBetweenPackets(previous: TelemetryPacket, current: TelemetryPacket): number {
  const delta = current.TimestampMS - previous.TimestampMS;
  // Older recordings without an advancing clock use the nominal 60Hz rate.
  return Number.isFinite(delta) && delta > 0 ? delta : 1000 / 60;
}

interface SignificantBrakeZone {
  readonly onset: number | null;
  readonly releaseDistance: number;
}

function recordSignificantZone(zone: BrakeZone | null, zones: SignificantBrakeZone[]): void {
  if (zone && zone.peak > BRAKE_SIGNIFICANT_THRESHOLD) zones.push({ onset: zone.onset, releaseDistance: zone.releaseDistance });
}

function brakeZoneEnded(zone: BrakeZone | null, elapsedMs: number): boolean {
  return zone?.releaseMs != null && elapsedMs - zone.releaseMs >= BRAKE_ZONE_END_MS;
}

function updateBrakeZone(zone: BrakeZone | null, brake: number, elapsedMs: number, distance: number, onset: number | null): BrakeZone | null {
  if (brake <= BRAKE_ONSET_THRESHOLD) {
    if (zone && zone.releaseMs == null) {
      zone.releaseMs = elapsedMs;
      zone.releaseDistance = distance;
    }
    return zone;
  }
  if (!zone) return { onset, peak: brake, releaseMs: null, releaseDistance: distance };
  zone.peak = Math.max(zone.peak, brake);
  zone.releaseMs = null;
  zone.releaseDistance = distance;
  return zone;
}

/** Detect actual pedal runs, merging short low-pedal gaps and rejecting small taps. */
export function significantBrakeZones(packets: TelemetryPacket[], distanceOrigin: number): SignificantBrakeZone[] {
  const zones: SignificantBrakeZone[] = [];
  let elapsedMs = 0;
  let zone: BrakeZone | null = null;
  for (let i = 0; i < packets.length; i++) {
    const packet = packets[i]!;
    if (i > 0) elapsedMs += elapsedBetweenPackets(packets[i - 1]!, packet);
    if (brakeZoneEnded(zone, elapsedMs)) {
      recordSignificantZone(zone, zones);
      zone = null;
    }
    // If the capture starts on the brake, there is no observed pedal onset.
    const distance = packet.DistanceTraveled - distanceOrigin;
    zone = updateBrakeZone(zone, packet.Brake, elapsedMs, distance, i > 0 ? distance : null);
  }
  recordSignificantZone(zone, zones);
  return zones;
}

function mostCommonGear(packets: TelemetryPacket[]): number {
  const counts = new Map<number, number>();
  for (const packet of packets) counts.set(packet.Gear, (counts.get(packet.Gear) ?? 0) + 1);
  let gear = 1;
  let maxCount = 0;
  for (const [candidate, count] of counts) {
    if (candidate > 0 && count > maxCount) { gear = candidate; maxCount = count; }
  }
  return gear;
}

function brakeZoneFilter(corner: CornerDef, corners: CornerDef[], approachMetres: number) {
  const previous = corners.filter((candidate) => candidate.distanceStart < corner.distanceStart)
    .sort((a, b) => b.distanceEnd - a.distanceEnd)[0];
  const previousEnd = Math.max(previous?.distanceEnd ?? -Infinity, corner.previousEnd ?? -Infinity);
  const previousStart = previous?.distanceStart ?? corner.previousStart;
  const approachStart = Math.max(corner.distanceStart - approachMetres, previousEnd);
  const touchesPrevious = previousEnd === corner.distanceStart && previousStart != null;
  const touchesNext = corner.touchesNext ?? corners.some((candidate) => candidate.distanceStart === corner.distanceEnd);

  // A continuous zone belongs to the first entry it crosses. Releasing at the boundary keeps it with the earlier turn.
  return function belongsToCorner(onset: number, releaseDistance: number): boolean {
    if (onset > corner.distanceEnd || (onset < approachStart && releaseDistance <= approachStart)) return false;
    if (touchesPrevious && onset <= previousStart) return false;
    if (!touchesNext || onset <= corner.distanceStart) return true;
    return onset < corner.distanceEnd && releaseDistance <= corner.distanceEnd;
  };
}

function brakeOnsetOffset(brakeZones: readonly SignificantBrakeZone[], corner: CornerDef, corners: CornerDef[], approachMetres: number): number | null {
  const belongsToCorner = brakeZoneFilter(corner, corners, approachMetres);
  let nearest: number | null = null;
  for (const { onset, releaseDistance } of brakeZones) {
    if (onset == null || !belongsToCorner(onset, releaseDistance)) continue;
    const offset = corner.distanceStart - onset;
    if (nearest == null || Math.abs(offset) < Math.abs(nearest)) nearest = offset;
  }
  return nearest;
}

function firstHardThrottleDistance(packets: TelemetryPacket[], distanceOrigin: number, corner: CornerDef): number {
  const packet = packets.find((p) => p.Accel / 255 > 0.5);
  return packet ? packet.DistanceTraveled - distanceOrigin - corner.distanceStart : 0;
}

function balanceVerdict(packets: TelemetryPacket[]): CornerMetrics["balance"] {
  const avgFrontSlip = packets.reduce((s, p) =>
    s + (Math.abs(p.TireSlipAngleFL) + Math.abs(p.TireSlipAngleFR)) / 2, 0) / packets.length;
  const avgRearSlip = packets.reduce((s, p) =>
    s + (Math.abs(p.TireSlipAngleRL) + Math.abs(p.TireSlipAngleRR)) / 2, 0) / packets.length;
  if (avgRearSlip > avgFrontSlip * 1.3) return "oversteer";
  return avgFrontSlip > avgRearSlip * 1.3 ? "understeer" : "neutral";
}

/**
 * Pure per-corner telemetry math. Single source of truth for corner metrics —
 * `buildCornerData` (prompt string) and `getCornerMetricsTool` (structured tool
 * output) both consume this. Corners with no packets in range are skipped, so
 * the returned array may be shorter than `corners`.
 */
export function computeCornerMetrics(
  packets: TelemetryPacket[],
  corners: CornerDef[],
  speedUnit: "mph" | "kmh" = "mph",
  distanceOrigin = packets[0]?.DistanceTraveled,
  includeCorner: (corner: CornerDef) => boolean = () => true,
  approachMetres = 300,
): CornerMetrics[] {
  if (corners.length === 0 || packets.length === 0) return [];

  const speedFactor = speedUnit === "kmh" ? 3.6 : 2.237;
  // Corner definitions use metres from lap start; telemetry may retain a
  // nonzero absolute distance origin on later laps.
  const metrics: CornerMetrics[] = [];
  const brakeZones = significantBrakeZones(packets, distanceOrigin);

  for (const corner of corners) {
    if (!includeCorner(corner)) continue;
    const cornerPackets = packets.filter((p) => {
      const distance = p.DistanceTraveled - distanceOrigin;
      return distance >= corner.distanceStart && distance <= corner.distanceEnd;
    });
    if (cornerPackets.length === 0) continue;

    const speeds = cornerPackets.map(p => packetSpeed(p, speedFactor));
    const entrySpeed = speeds[0];
    const minSpeed = Math.min(...speeds);
    const exitSpeed = speeds[speeds.length - 1];

    const gear = mostCommonGear(cornerPackets);
    const brakeOnsetDistanceM = brakeOnsetOffset(brakeZones, corner, corners, approachMetres);
    const timeInCorner = cornerPackets.length / 60;
    const avgThrottle = cornerPackets.reduce((s, p) => s + p.Accel / 255, 0) / cornerPackets.length * 100;
    const avgBrake = cornerPackets.reduce((s, p) => s + p.Brake / 255, 0) / cornerPackets.length * 100;
    const throttleOnDist = firstHardThrottleDistance(cornerPackets, distanceOrigin, corner);
    const balance = balanceVerdict(cornerPackets);

    metrics.push({
      label: corner.label, entrySpeed, minSpeed, exitSpeed, gear,
      brakeOnsetDistanceM, timeInCorner, avgThrottle, avgBrake, throttleOnDist, balance,
    });
  }

  return metrics;
}

export function buildCornerData(
  packets: TelemetryPacket[],
  corners: CornerDef[],
  speedUnit: "mph" | "kmh" = "mph"
): string {
  const speedLabel = speedUnit === "kmh" ? "km/h" : "mph";
  const metrics = computeCornerMetrics(packets, corners, speedUnit);

  if (metrics.length === 0) return cornerInputSummary(packets, corners);

  let out = "\n--- Corner-by-Corner Data ---\n";
  out += `Corner | Entry ${speedLabel} | Min ${speedLabel} | Exit ${speedLabel} | Gear | Brake onset Δm* | Time s | Throttle% | Brake% | Throttle-on m | Balance\n`;
  out += "-------|-----------|---------|----------|------|---------------|--------|-----------|--------|--------------|--------\n";
  for (const m of metrics) {
    const brakeOnset = m.brakeOnsetDistanceM == null ? "unknown" : `${m.brakeOnsetDistanceM >= 0 ? "+" : ""}${m.brakeOnsetDistanceM.toFixed(0)}`;
    out += `${m.label.padEnd(6)} | ${m.entrySpeed.toFixed(0).padStart(9)} | ${m.minSpeed.toFixed(0).padStart(7)} | ${m.exitSpeed.toFixed(0).padStart(8)} | ${m.gear.toString().padStart(4)} | ${brakeOnset.padStart(13)} | ${m.timeInCorner.toFixed(1).padStart(6)} | ${m.avgThrottle.toFixed(0).padStart(9)} | ${m.avgBrake.toFixed(0).padStart(5)} | ${m.throttleOnDist.toFixed(0).padStart(12)} | ${m.balance}\n`;
  }
  out += "* Brake onset offset from corner entry; positive = before entry, negative = after entry. A zone spanning touching corners counts only at the first entry it crosses. Unknown = no significant onset attributed to this approach (up to 300 m, after the previous corner) or corner.\n";

  const ranked = metrics.filter(m => Number.isFinite(m.minSpeed)).sort((a, b) => a.minSpeed - b.minSpeed);
  if (ranked.length) {
    const lowest = ranked.slice(0, 3).map(m => `${m.label}: ${m.minSpeed.toFixed(1)} ${speedLabel}`);
    out += `\nLowest measured corner minima, ascending: ${lowest.join("; ")}. This ranks speed, not time lost. A near-stop is a measurement, not a normal cornering target. Without a comparable lap, time loss is unknown.\n`;
  }

  return out + cornerInputSummary(packets, corners);
}
