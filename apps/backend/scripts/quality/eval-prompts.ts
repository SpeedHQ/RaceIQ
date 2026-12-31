import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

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
