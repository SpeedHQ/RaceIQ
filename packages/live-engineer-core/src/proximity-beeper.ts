import { BEEP_MAX_FREQUENCY_HZ_MAX, BEEP_MAX_FREQUENCY_HZ_MIN, BEEP_NEAR_M, DEFAULT_BEEP_MAX_FREQUENCY_HZ, beepGapM, type LiveRadarData } from "@raceiq/shared/telemetry/live/radar";

export const BEEP_SLOWEST_MS = 700;
export const BEEP_NATIVE_SIDE_MS = 120;

export function beepFastestMs(maxFrequencyHz = DEFAULT_BEEP_MAX_FREQUENCY_HZ): number {
  const hz = Math.min(BEEP_MAX_FREQUENCY_HZ_MAX, Math.max(BEEP_MAX_FREQUENCY_HZ_MIN, maxFrequencyHz));
  return 1000 / hz;
}

type BeepRadar = Pick<LiveRadarData, "source" | "state" | "cars" | "left" | "right" | "player" | "beepFarM">;

export const BEEP_FULL_PAN_M = 2;

export interface ProximityBeep {
  intervalMs: number;
  /** Stereo position of the nearest car: -1 hard left, 1 hard right. */
  pan: number;
}

/** Beep cadence and direction for the nearest car, or null when no car is within range. */
export function proximityBeep(radar: BeepRadar | null, maxFrequencyHz = DEFAULT_BEEP_MAX_FREQUENCY_HZ): ProximityBeep | null {
  if (!radar || radar.state !== "live") return null;
  const fastestMs = beepFastestMs(maxFrequencyHz);
  if (radar.source === "native-side") {
    if (radar.left + radar.right === 0) return null;
    return { intervalMs: Math.max(BEEP_NATIVE_SIDE_MS, fastestMs), pan: radar.left > 0 && radar.right > 0 ? 0 : radar.left > 0 ? -1 : 1 };
  }
  let nearest: BeepRadar["cars"][number] | null = null;
  let nearestM = Infinity;
  for (const car of radar.cars) {
    const distance = beepGapM(car, radar.player);
    if (distance < nearestM) { nearest = car; nearestM = distance; }
  }
  const farM = radar.beepFarM;
  if (!nearest || nearestM > farM) return null;
  const t = Math.min(1, Math.max(0, (nearestM - BEEP_NEAR_M) / (farM - BEEP_NEAR_M)));
  return {
    intervalMs: fastestMs + t * (BEEP_SLOWEST_MS - fastestMs),
    pan: Math.min(1, Math.max(-1, nearest.rightM / BEEP_FULL_PAN_M)),
  };
}

const RADAR_STALE_MS = 750;

/**
 * Server-clocked beep cadence. Each radar frame re-targets the next beep at once,
 * so closing in speeds the cadence up without waiting out a slower interval.
 */
export class ProximityBeeper {
  private target: ProximityBeep | null = null;
  private lastBeepAt = -Infinity;
  private updatedAt = -Infinity;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly emit: (pan: number) => void;
  private readonly now: () => number;

  constructor(emit: (pan: number) => void, now: () => number = () => performance.now()) {
    this.emit = emit;
    this.now = now;
  }

  update(radar: BeepRadar | null, maxFrequencyHz = DEFAULT_BEEP_MAX_FREQUENCY_HZ): void {
    this.target = proximityBeep(radar, maxFrequencyHz);
    this.updatedAt = this.now();
    this.schedule();
  }

  reset(): void {
    this.target = null;
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private schedule(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.target) return;
    const wait = this.lastBeepAt + this.target.intervalMs - this.now();
    if (wait <= 0) this.fire();
    else this.arm(wait);
  }

  private fire(): void {
    if (!this.target || this.now() - this.updatedAt > RADAR_STALE_MS) { this.reset(); return; }
    this.lastBeepAt = this.now();
    this.emit(this.target.pan);
    this.arm(this.target.intervalMs);
  }

  private arm(ms: number): void {
    this.timer = setTimeout(() => this.fire(), ms);
    this.timer.unref?.();
  }
}
