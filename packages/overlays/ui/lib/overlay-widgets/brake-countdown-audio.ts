export type BrakeCountdownCue = "boop" | "bleep";

/** Seconds before the brake point at which each lead-in boop sounds. */
const BOOP_LEAD_S = [3, 2, 1] as const;
/** Bleep once the brake point is closer than one telemetry frame at speed. */
const BLEEP_LEAD_S = 0.1;
/** Below this speed a time-to-brake estimate is meaningless (pit lane, spins). */
const MIN_CUE_SPEED_MPS = 10;

/**
 * Turns successive time-to-brake readings into cues. Each cue fires only when a reading crosses its
 * threshold, so joining mid-countdown stays silent until the next crossing.
 */
export class BrakeCountdownCues {
  private markerKey: number | null = null;
  private previousS: number | null = null;
  private bleeped = false;

  update(markerKey: number, distanceM: number, speedMps: number): BrakeCountdownCue | null {
    if (markerKey !== this.markerKey) return this.switchMarker(markerKey, distanceM, speedMps);
    if (speedMps < MIN_CUE_SPEED_MPS) {
      this.previousS = null;
      return null;
    }
    const seconds = distanceM / speedMps;
    const previous = this.previousS;
    this.previousS = seconds;
    if (previous === null) return null;
    if (!this.bleeped && previous > BLEEP_LEAD_S && seconds <= BLEEP_LEAD_S) {
      this.bleeped = true;
      return "bleep";
    }
    return BOOP_LEAD_S.some((lead) => previous > lead && seconds <= lead) ? "boop" : null;
  }

  reset(): void {
    this.markerKey = null;
    this.previousS = null;
    this.bleeped = false;
  }

  /** The reference moves on to the next marker once the car passes one; bleep if that pass skipped it. */
  private switchMarker(markerKey: number, distanceM: number, speedMps: number): BrakeCountdownCue | null {
    const passedUnannounced = this.markerKey !== null && !this.bleeped && this.previousS !== null && this.previousS <= BOOP_LEAD_S[BOOP_LEAD_S.length - 1];
    this.markerKey = markerKey;
    this.bleeped = false;
    this.previousS = speedMps < MIN_CUE_SPEED_MPS ? null : distanceM / speedMps;
    return passedUnannounced ? "bleep" : null;
  }
}
