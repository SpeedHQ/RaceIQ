import type { SpotterEventV1, SpotterFrameV1, SpotterOpponentPoseV1 } from "@raceiq/live-engineer-core/contracts/spotter-contracts";

export interface SpotterTrackerOptions {
  overlapDelayMs?: number;
  alongsideHoldMs?: number;
  clearDelayMs?: number;
  stillThereMs?: number;
  staleStateMs?: number;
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
type SpotterClock = Pick<SpotterFrameV1, "sourceSequence" | "sessionTimeMs">;
const MIN_SPOTTER_SPEED_MPS = 2.78;

type SideState = { ids: Set<string>; enteredMs: number; eligible: boolean; lastOverlapMs: number; lastStillThereMs: number; announced: boolean };
const emptySide = (): SideState => ({ ids: new Set(), enteredMs: -Infinity, eligible: false, lastOverlapMs: -Infinity, lastStillThereMs: -Infinity, announced: false });

export class SpotterTracker {
  private readonly options: Required<SpotterTrackerOptions>;
  private readonly sides = { left: emptySide(), right: emptySide() };
  private lastSession: string | undefined;
  private lastEpoch = -1;

  constructor(options: SpotterTrackerOptions = {}) {
    this.options = { overlapDelayMs: 0, alongsideHoldMs: 800, clearDelayMs: 500, stillThereMs: 3_000, staleStateMs: 5_000, maxClosingSpeedMps: 6, trackZoneM: 20, behindExtraLengthM: 0.4, ...options };
  }

  reset(): void {
    this.resetSides();
    this.lastSession = undefined;
    this.lastEpoch = -1;
  }

  private resetSides(): void {
    this.sides.left = emptySide();
    this.sides.right = emptySide();
  }

  update(frame: SpotterFrameV1): SpotterEventV1[] {
    if (this.lastSession !== frame.sessionId || this.lastEpoch !== frame.timelineEpoch) { this.resetSides(); this.lastSession = frame.sessionId; this.lastEpoch = frame.timelineEpoch; }
    if (frame.formationLap || frame.pitContext || frame.cautionContext || !Number.isFinite(frame.player.speedMps) || frame.player.speedMps < MIN_SPOTTER_SPEED_MPS) return this.suppress(frame);
    const current = { left: new Map<string, number>(), right: new Map<string, number>() };
    for (const opponent of frame.opponents) {
      const relative = aligned(frame, opponent);
      if (!Number.isFinite(relative.x) || !Number.isFinite(relative.z) || Math.abs(relative.x) > this.options.trackZoneM) continue;
      const inLongitudinalWindow = relative.z < 0 ? -relative.z < frame.player.lengthM : relative.z < frame.player.lengthM + this.options.behindExtraLengthM;
      if (!inLongitudinalWindow || relative.x === 0 || Math.abs(relative.x) > frame.player.widthM * 3) continue;
      if (opponent.speedMps !== undefined && Math.abs(opponent.speedMps - frame.player.speedMps) > this.options.maxClosingSpeedMps) continue;
      (relative.x >= 0 ? current.left : current.right).set(opponent.id, Math.abs(relative.x));
    }
    return [this.transition("left", current.left, frame), this.transition("right", current.right, frame)].flat();
  }

  private suppress(frame: SpotterClock): SpotterEventV1[] {
    for (const side of ["left", "right"] as const) {
      const state = this.sides[side];
      if (state.ids.size) state.lastOverlapMs = frame.sessionTimeMs;
      state.ids.clear();
      state.announced = false;
    }
    return [];
  }
  updateNative(frame: NativeSpotterFrame): SpotterEventV1[] {
    if (this.lastSession !== frame.sessionId || this.lastEpoch !== frame.timelineEpoch) {
      this.resetSides();
      this.lastSession = frame.sessionId;
      this.lastEpoch = frame.timelineEpoch;
    }
    if (frame.formationLap || frame.pitContext || frame.cautionContext || (frame.playerSpeedMps !== undefined && !(frame.playerSpeedMps >= MIN_SPOTTER_SPEED_MPS))) return this.suppress(frame);
    const left = new Map<string, number>();
    const right = new Map<string, number>();
    if (frame.carLeftRight === 2) left.set("native-left", 1);
    else if (frame.carLeftRight === 3) right.set("native-right", 1);
    else if (frame.carLeftRight === 4) { left.set("native-left", 1); right.set("native-right", 1); }
    else if (frame.carLeftRight === 5) { left.set("native-left-1", 1); left.set("native-left-2", 2); }
    else if (frame.carLeftRight === 6) { right.set("native-right-1", 1); right.set("native-right-2", 2); }
    else if (frame.carLeftRight !== 1) { this.resetSides(); return []; }
    return [this.transition("left", left, frame), this.transition("right", right, frame)].flat();
  }

  private transition(side: "left" | "right", current: Map<string, number>, frame: SpotterClock): SpotterEventV1[] {
    const state = this.sides[side]; const events: SpotterEventV1[] = []; const wasOverlapping = state.ids.size > 0; const nowOverlapping = current.size > 0;
    if (nowOverlapping) {
      if (!wasOverlapping) {
        state.enteredMs = frame.sessionTimeMs;
        state.eligible = frame.sessionTimeMs >= state.lastOverlapMs + this.options.overlapDelayMs;
        state.announced = false;
      }
      // A car only counts as racing alongside once the overlap survives the hold; a quick pass never gets a call or a clear.
      if (!state.announced) {
        if (state.eligible && frame.sessionTimeMs - state.enteredMs >= this.options.alongsideHoldMs) {
          state.announced = true;
          state.lastStillThereMs = frame.sessionTimeMs;
          const state3 = current.size >= 2;
          events.push(this.event(state3 ? (side === "left" ? "three-wide-left" : "three-wide-right") : (side === "left" ? "car-left" : "car-right"), side, current, frame));
        }
      } else if (wasOverlapping && state.ids.size < 2 && current.size >= 2) {
        state.lastStillThereMs = frame.sessionTimeMs;
        events.push(this.event(side === "left" ? "three-wide-left" : "three-wide-right", side, current, frame));
      } else if (state.announced && frame.sessionTimeMs - state.lastStillThereMs >= this.options.stillThereMs) {
        state.lastStillThereMs = frame.sessionTimeMs;
        if (current.size >= 2) events.push(this.event(side === "left" ? "three-wide-left" : "three-wide-right", side, current, frame));
        else events.push(this.event("still-there", side, current, frame));
      }
      state.lastOverlapMs = frame.sessionTimeMs;
      state.ids = new Set(current.keys());
    } else if (wasOverlapping) {
      if (!state.announced) state.ids.clear();
      else if (frame.sessionTimeMs - state.lastOverlapMs >= this.options.clearDelayMs) {
        events.push(this.event(side === "left" ? "clear-left" : "clear-right", side, new Map(), frame));
        state.announced = false;
        state.ids.clear();
      }
    } else if (state.announced && frame.sessionTimeMs - state.lastOverlapMs >= this.options.staleStateMs) {
      state.announced = false;
    }
    return events;
  }

  private event(state: SpotterEventV1["state"], side: "left" | "right", ids: Map<string, number>, frame: SpotterClock): SpotterEventV1 {
    return { state, side, overlapCount: ids.size, sourceSequence: frame.sourceSequence, sessionTimeMs: frame.sessionTimeMs, opponentIds: [...ids.keys()].sort() };
  }
}

function aligned(frame: SpotterFrameV1, opponent: SpotterOpponentPoseV1): { x: number; z: number } {
  const dx = opponent.x - frame.player.x; const dz = opponent.z - frame.player.z;
  return { x: Math.cos(frame.player.rotationRad) * dx + Math.sin(frame.player.rotationRad) * dz, z: Math.cos(frame.player.rotationRad) * dz - Math.sin(frame.player.rotationRad) * dx };
}
