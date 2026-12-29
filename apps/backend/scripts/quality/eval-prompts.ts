import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { LapFixture } from "@raceiq/assistant/mastra/evals/fixtures";

/**
 * Derive minimal CornerDef[] for the analyst prompt from the fixture's
 * trackCorners list. Distances are synthetic (evenly spaced) — good enough
 * for labeling; the real distances come from the per-track corner index
 * which is out of scope for Phase 1 evals.
 */
export function deriveCornerDefs(fx: LapFixture) {
  const corners = fx.expected.trackCorners;
  return corners.map((label, i) => ({
    index: i,
    label,
    distanceStart: (i / corners.length) * 1000,
    distanceEnd: ((i + 1) / corners.length) * 1000,
  }));
}

function summariseInputs(packets: TelemetryPacket[], label: string): string {
  const avgThrottle = packets.reduce((s, p) => s + (p.Accel ?? 0), 0) / packets.length;
  const avgBrake = packets.reduce((s, p) => s + (p.Brake ?? 0), 0) / packets.length;
  const topSpeed = Math.max(...packets.map((p) => p.Speed ?? 0));
  return `${label}: avg throttle ${avgThrottle.toFixed(1)}, avg brake ${avgBrake.toFixed(1)}, top speed ${topSpeed.toFixed(1)}`;
}

export function comparePromptWithSummaries(header: string, packetsA: TelemetryPacket[], packetsB: TelemetryPacket[]): string {
  return `${header}

--- LAP SUMMARY ---
${summariseInputs(packetsA, "Lap A")}
${summariseInputs(packetsB, "Lap B")}

Which lap is faster, and where is time being gained? Coach the slower lap.`;
}
