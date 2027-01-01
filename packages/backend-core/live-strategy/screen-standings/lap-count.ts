import type { OcrText } from "@raceiq/shared/telemetry/live/screen-standings";

const LAP_COUNT = /^(\d{1,3})\/(\d{1,3})$/;
const MIN_CONFIDENCE = 0.8;

/** The race length from the lap counter on screen. Two reads in a row must agree, and its current lap must be the one telemetry reports. */
export class LapCountTracker {
  private candidate: number | null = null;
  totalLaps: number | null = null;

  add({ text, confidence }: OcrText, lap: number): void {
    const [, current, total] = LAP_COUNT.exec(text) ?? [];
    if (confidence < MIN_CONFIDENCE || Number(current) !== lap || Number(total) < lap) return;
    if (Number(total) === this.candidate) this.totalLaps = this.candidate;
    this.candidate = Number(total);
  }

  clear(): void {
    this.candidate = null;
    this.totalLaps = null;
  }
}
