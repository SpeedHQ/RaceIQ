import type { OcrText } from "@raceiq/shared/telemetry/live/screen-standings";

const RACE_LAPS = /^(\d{1,3})\/(\d{1,3})$/;
const PRACTICE = /^(?:(?:(\d{1,2}):)?(\d{1,2}):([0-5]\d) )?(\d{1,3})$/;
const MIN_CONFIDENCE = 0.8;
const EXPIRES_MS = 12_000;

/** A race shows `4/13`. Practice shows the time left and the lap alone, which reads as `12:20 4`. */
export class LapCountTracker {
  private endsAtMs: number | null = null;
  private practiceAtMs = -Infinity;
  totalLaps: number | null = null;

  /** The current lap must be the one that telemetry reports. */
  add({ text, confidence }: OcrText, lap: number, capturedAtMs: number): void {
    if (confidence < MIN_CONFIDENCE) return;
    this.addRace(text, lap);
    this.addPractice(text, lap, capturedAtMs);
  }

  private addRace(text: string, lap: number): void {
    const [, current, total] = RACE_LAPS.exec(text) ?? [];
    if (Number(current) !== lap || Number(total) < lap) return;
    this.clearPractice();
    this.totalLaps = Number(total);
  }

  private addPractice(text: string, lap: number, capturedAtMs: number): void {
    const [, hours = 0, minutes, seconds, current] = PRACTICE.exec(text) ?? [];
    if (Number(current) !== lap) return;
    this.totalLaps = null;
    this.practiceAtMs = capturedAtMs;
    if (minutes === undefined) return;
    this.endsAtMs = capturedAtMs + (Number(hours) * 3_600 + Number(minutes) * 60 + Number(seconds)) * 1_000;
  }

  isPractice(nowMs: number): boolean {
    return nowMs - this.practiceAtMs < EXPIRES_MS;
  }

  practiceTimeLeftS(nowMs: number): number | null {
    return this.isPractice(nowMs) && this.endsAtMs !== null ? Math.max(0, Math.round((this.endsAtMs - nowMs) / 1_000)) : null;
  }

  private clearPractice(): void {
    this.endsAtMs = null;
    this.practiceAtMs = -Infinity;
  }

  clear(): void {
    this.clearPractice();
    this.totalLaps = null;
  }
}
