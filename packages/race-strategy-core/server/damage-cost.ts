import { isPaceLap, type LapClassification } from "@raceiq/shared/racing/lap-classification";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { DamageState } from "@raceiq/shared/racing/strategy/race-time-strategy";

export type DamageChannels = Record<string, number>;

const MEASURED_LAPS_REQUIRED = 2;

export interface DamageTrack {
  channels: DamageChannels;
  damaged: boolean;
  sinceLap: number | null;
  samples: number[];
}

export function damageChannelsFromPacket(packet: TelemetryPacket, gameId: GameId): DamageChannels | null {
  if (gameId === "f1-2025") {
    const f1 = packet.f1;
    if (!f1) return null;
    return {
      frontLeftWingDamage: f1.frontLeftWingDamage,
      frontRightWingDamage: f1.frontRightWingDamage,
      rearWingDamage: f1.rearWingDamage,
      floorDamage: f1.floorDamage,
      diffuserDamage: f1.diffuserDamage,
      sidepodDamage: f1.sidepodDamage,
    };
  }
  if (gameId === "acc" || gameId === "ac-evo") {
    const damage = packet.acc?.carDamage;
    if (!damage) return null;
    return { "carDamage.front": damage.front, "carDamage.rear": damage.rear, "carDamage.left": damage.left, "carDamage.right": damage.right, "carDamage.centre": damage.centre };
  }
  if (gameId === "ams2") {
    const ams2 = packet.ams2;
    if (!ams2 || ams2.aeroDamage === undefined || ams2.engineDamage === undefined || !ams2.suspensionDamage || !ams2.brakeDamage) return null;
    const channels: DamageChannels = { aeroDamage: ams2.aeroDamage, engineDamage: ams2.engineDamage };
    ams2.suspensionDamage.forEach((value, i) => { channels[`suspensionDamage.${i}`] = value; });
    ams2.brakeDamage.forEach((value, i) => { channels[`brakeDamage.${i}`] = value; });
    return channels;
  }
  if (gameId === "lmu") {
    const lmu = packet.lmu;
    if (!lmu?.dentSeverity || !lmu.wheelDetached) return null;
    const channels: DamageChannels = {};
    lmu.dentSeverity.forEach((value, i) => { channels[`dentSeverity.${i}`] = value; });
    lmu.wheelDetached.forEach((value, i) => { channels[`detached.${i}`] = value; });
    return channels;
  }
  return null;
}

export function hasDamage(channels: DamageChannels): boolean {
  return Object.values(channels).some((value) => Number.isFinite(value) && value > 0);
}

export function lapDamage(packets: readonly TelemetryPacket[], gameId: GameId): { end: DamageChannels | null; anyDamage: boolean } {
  let end: DamageChannels | null = null;
  let anyDamage = false;
  for (const packet of packets) {
    const channels = damageChannelsFromPacket(packet, gameId);
    if (!channels) continue;
    end = channels;
    if (hasDamage(channels)) anyDamage = true;
  }
  return { end, anyDamage };
}

function sameChannels(left: DamageChannels, right: DamageChannels): boolean {
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) if ((left[key] ?? 0) !== (right[key] ?? 0)) return false;
  return true;
}

export interface DamageLap {
  lapNumber: number;
  channels: DamageChannels | null;
  lapSeconds: number;
  expectedLapSeconds: number | null;
  valid: boolean;
  classification: LapClassification | null;
}

export function advanceDamageTrack(previous: DamageTrack | null, lap: DamageLap): DamageTrack | null {
  if (!lap.channels) return null;
  if (!hasDamage(lap.channels)) return { channels: lap.channels, damaged: false, sinceLap: null, samples: [] };
  if (!previous?.damaged || !sameChannels(previous.channels, lap.channels)) {
    return { channels: lap.channels, damaged: true, sinceLap: lap.lapNumber, samples: [] };
  }
  const clean = lap.valid && isPaceLap(lap.classification) && lap.expectedLapSeconds != null && lap.lapSeconds > 0;
  if (!clean) return previous;
  return { ...previous, samples: [...previous.samples, lap.lapSeconds - lap.expectedLapSeconds!] };
}

export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

export function standardError(values: readonly number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance / values.length);
}

export interface DamageStateContext {
  remainingLaps: number | null;
  repairSeconds: number | null;
  advice: DamageState["advice"];
}

export function toDamageState(track: DamageTrack | null, context: DamageStateContext): DamageState | null {
  if (!track) return null;
  if (!track.damaged) {
    return { damaged: false, sinceLap: null, channels: track.channels, status: "none", costSecondsPerLap: null, costStandardError: null, lapsMeasured: 0, costToFlagSeconds: null, repairSeconds: null, repairSource: null, advice: null };
  }
  const measured = track.samples.length >= MEASURED_LAPS_REQUIRED;
  const cost = measured ? median(track.samples) : null;
  return {
    damaged: true,
    sinceLap: track.sinceLap,
    channels: track.channels,
    status: measured ? "measured" : "measuring",
    costSecondsPerLap: cost,
    costStandardError: measured ? standardError(track.samples) : null,
    lapsMeasured: track.samples.length,
    costToFlagSeconds: cost != null && context.remainingLaps != null ? cost * Math.max(0, context.remainingLaps) : null,
    repairSeconds: context.repairSeconds,
    repairSource: context.repairSeconds == null ? null : "settings",
    advice: measured ? context.advice : null,
  };
}

export function repairAdvice(input: {
  damage: DamageState | null;
  totalLaps: number | null;
  nextStopLap: number | null;
  boxToRepair: boolean;
}): DamageState["advice"] {
  const { damage } = input;
  if (!damage || damage.status !== "measured" || damage.repairSeconds == null || damage.costSecondsPerLap == null) return null;
  if (input.boxToRepair) return "box-to-repair";
  if (input.totalLaps != null && input.nextStopLap != null) {
    const lapsAfterStop = input.totalLaps - input.nextStopLap;
    if (lapsAfterStop * damage.costSecondsPerLap > damage.repairSeconds) return "repair-at-next-stop";
  }
  return "carry";
}
