import { cornerInputSummary } from "./driver-inputs";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

export interface CornerDef {
  index: number;
  label: string;
  distanceStart: number;
  distanceEnd: number;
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

/** Detect actual pedal runs, merging short low-pedal gaps and rejecting small taps. */
function significantBrakeOnsets(packets: TelemetryPacket[], distanceOrigin: number): number[] {
  const onsets: number[] = [];
  let elapsedMs = 0;
  let zone: { onset: number | null; peak: number; releaseMs: number | null } | null = null;
  for (let i = 0; i < packets.length; i++) {
    const packet = packets[i]!;
    if (i > 0) {
      const delta = packet.TimestampMS - packets[i - 1]!.TimestampMS;
      // Older recordings without an advancing clock use the nominal 60Hz rate.
      elapsedMs += Number.isFinite(delta) && delta > 0 ? delta : 1000 / 60;
    }
    if (zone?.releaseMs != null && elapsedMs - zone.releaseMs >= BRAKE_ZONE_END_MS) {
      if (zone.onset != null && zone.peak > BRAKE_SIGNIFICANT_THRESHOLD) onsets.push(zone.onset);
      zone = null;
    }
    if (packet.Brake <= BRAKE_ONSET_THRESHOLD) {
      if (zone && zone.releaseMs == null) zone.releaseMs = elapsedMs;
    } else if (zone) {
      zone.peak = Math.max(zone.peak, packet.Brake);
      zone.releaseMs = null;
    } else {
      // If the capture starts on the brake, there is no observed pedal onset.
      zone = { onset: i > 0 ? packet.DistanceTraveled - distanceOrigin : null, peak: packet.Brake, releaseMs: null };
    }
  }
  if (zone?.onset != null && zone.peak > BRAKE_SIGNIFICANT_THRESHOLD) onsets.push(zone.onset);
  return onsets;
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
  includeCorner: (corner: CornerDef) => boolean = () => true,
): CornerMetrics[] {
  if (corners.length === 0 || packets.length === 0) return [];

  const speedFactor = speedUnit === "kmh" ? 3.6 : 2.237;
  // Corner definitions use metres from lap start; telemetry may retain a
  // nonzero absolute distance origin on later laps.
  const distanceOrigin = packets[0].DistanceTraveled;
  const metrics: CornerMetrics[] = [];
  const brakeOnsets = significantBrakeOnsets(packets, distanceOrigin);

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

    const gearCounts = new Map<number, number>();
    for (const p of cornerPackets) {
      gearCounts.set(p.Gear, (gearCounts.get(p.Gear) ?? 0) + 1);
    }
    let gear = 1;
    let maxCount = 0;
    for (const [g, c] of gearCounts) {
      if (g > 0 && c > maxCount) { gear = g; maxCount = c; }
    }

    // Only consider approach after the prior corner, including when the caller
    // asks for a single corner. A flat-out corner must not inherit earlier braking.
    const precedingEnd = corners.reduce((end, candidate) => candidate.distanceStart < corner.distanceStart
      ? Math.max(end, candidate.distanceEnd) : end, -Infinity);
    const approachStart = Math.max(corner.distanceStart - 300, precedingEnd);
    let brakeOnsetDistanceM: number | null = null;
    for (const onset of brakeOnsets) {
      if (onset < approachStart || onset > corner.distanceEnd) continue;
      const offset = corner.distanceStart - onset;
      if (brakeOnsetDistanceM == null || Math.abs(offset) < Math.abs(brakeOnsetDistanceM)) brakeOnsetDistanceM = offset;
    }

    const timeInCorner = cornerPackets.length / 60;
    const avgThrottle = cornerPackets.reduce((s, p) => s + p.Accel / 255, 0) / cornerPackets.length * 100;
    const avgBrake = cornerPackets.reduce((s, p) => s + p.Brake / 255, 0) / cornerPackets.length * 100;

    let throttleOnDist = 0;
    for (const p of cornerPackets) {
      if (p.Accel / 255 > 0.5) {
        throttleOnDist = p.DistanceTraveled - distanceOrigin - corner.distanceStart;
        break;
      }
    }

    const avgFrontSlip = cornerPackets.reduce((s, p) =>
      s + (Math.abs(p.TireSlipAngleFL) + Math.abs(p.TireSlipAngleFR)) / 2, 0) / cornerPackets.length;
    const avgRearSlip = cornerPackets.reduce((s, p) =>
      s + (Math.abs(p.TireSlipAngleRL) + Math.abs(p.TireSlipAngleRR)) / 2, 0) / cornerPackets.length;
    const balance = avgRearSlip > avgFrontSlip * 1.3 ? "oversteer"
      : avgFrontSlip > avgRearSlip * 1.3 ? "understeer" : "neutral";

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
  out += "* Brake onset offset from corner entry; positive = before entry, negative = after entry. Unknown = no significant pedal onset observed in the approach (up to 300 m, after the previous corner) or corner.\n";

  const ranked = metrics.filter(m => Number.isFinite(m.minSpeed)).sort((a, b) => a.minSpeed - b.minSpeed);
  if (ranked.length) {
    const lowest = ranked.slice(0, 3).map(m => `${m.label}: ${m.minSpeed.toFixed(1)} ${speedLabel}`);
    out += `\nLowest measured corner minima, ascending: ${lowest.join("; ")}. This ranks speed, not time lost. A near-stop is a measurement, not a normal cornering target. Without a comparable lap, time loss is unknown.\n`;
  }

  return out + cornerInputSummary(packets, corners);
}
