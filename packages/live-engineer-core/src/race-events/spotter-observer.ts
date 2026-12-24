import type { SpotterFrameV1, SpotterOpponentPoseV1 } from "@raceiq/live-engineer-core/contracts/spotter-contracts";
import type { SpotterObservationV1 } from "./contracts";

export interface SpotterObserverOptions {
  maxClosingSpeedMps?: number;
  trackZoneM?: number;
  behindExtraLengthM?: number;
}
export interface NativeSpotterFrame {
  sessionId: string;
  timelineEpoch: number;
  sourceSequence: number;
  sessionTimeMs: number;
  carLeftRight: number;
  playerSpeedMps?: number;
  formationLap?: boolean;
  pitContext?: boolean;
  cautionContext?: boolean;
}
const MIN_SPOTTER_SPEED_MPS = 2.78;

export const SPOTTER_RESET: SpotterObservationV1 = { kind: "none", left: [], right: [], reset: true };
export const SPOTTER_IDLE: SpotterObservationV1 = { kind: "none", left: [], right: [], reset: false };
const SPOTTER_SUPPRESSED: SpotterObservationV1 = { kind: "suppressed", left: [], right: [], reset: false };

const sides = (left: Map<string, number>, right: Map<string, number>): SpotterObservationV1 => ({ kind: "sides", left: [...left.keys()].sort(), right: [...right.keys()].sort(), reset: false });

type NativeSide = readonly (readonly [string, number])[];
const NATIVE_SIDES: Readonly<Record<number, { left: NativeSide; right: NativeSide }>> = {
  2: { left: [["native-left", 1]], right: [] },
  3: { left: [], right: [["native-right", 1]] },
  4: { left: [["native-left", 1]], right: [["native-right", 1]] },
  5: { left: [["native-left-1", 1], ["native-left-2", 2]], right: [] },
  6: { left: [], right: [["native-right-1", 1], ["native-right-2", 2]] },
};

export class SpotterObserver {
  private readonly options: Required<SpotterObserverOptions>;

  constructor(options: SpotterObserverOptions = {}) {
    this.options = { maxClosingSpeedMps: 6, trackZoneM: 20, behindExtraLengthM: 0.4, ...options };
  }

  observe(frame: SpotterFrameV1): SpotterObservationV1 {
    if (frame.formationLap || frame.pitContext || frame.cautionContext || !Number.isFinite(frame.player.speedMps) || frame.player.speedMps < MIN_SPOTTER_SPEED_MPS) return SPOTTER_SUPPRESSED;
    const current = { left: new Map<string, number>(), right: new Map<string, number>() };
    for (const opponent of frame.opponents) {
      const relative = aligned(frame, opponent);
      if (!this.isBeside(frame, opponent, relative)) continue;
      (relative.x >= 0 ? current.left : current.right).set(opponent.id, Math.abs(relative.x));
    }
    return sides(current.left, current.right);
  }

  private isBeside(frame: SpotterFrameV1, opponent: SpotterOpponentPoseV1, relative: { x: number; z: number }): boolean {
    if (!Number.isFinite(relative.x) || !Number.isFinite(relative.z) || Math.abs(relative.x) > this.options.trackZoneM) return false;
    const inLongitudinalWindow = relative.z < 0 ? -relative.z < frame.player.lengthM : relative.z < frame.player.lengthM + this.options.behindExtraLengthM;
    if (!inLongitudinalWindow || relative.x === 0 || Math.abs(relative.x) > frame.player.widthM * 3) return false;
    return opponent.speedMps === undefined || Math.abs(opponent.speedMps - frame.player.speedMps) <= this.options.maxClosingSpeedMps;
  }

  observeNative(frame: NativeSpotterFrame): SpotterObservationV1 {
    if (frame.formationLap || frame.pitContext || frame.cautionContext || (frame.playerSpeedMps !== undefined && !(frame.playerSpeedMps >= MIN_SPOTTER_SPEED_MPS))) return SPOTTER_SUPPRESSED;
    const reading = NATIVE_SIDES[frame.carLeftRight];
    if (!reading) return frame.carLeftRight === 1 ? sides(new Map(), new Map()) : SPOTTER_RESET;
    return sides(new Map(reading.left), new Map(reading.right));
  }
}

function aligned(frame: SpotterFrameV1, opponent: SpotterOpponentPoseV1): { x: number; z: number } {
  const dx = opponent.x - frame.player.x; const dz = opponent.z - frame.player.z;
  return { x: Math.cos(frame.player.rotationRad) * dx + Math.sin(frame.player.rotationRad) * dz, z: Math.cos(frame.player.rotationRad) * dz - Math.sin(frame.player.rotationRad) * dx };
}
