import type { OcrText, ScreenTireCompound } from "@raceiq/shared/telemetry/live/screen-standings";

const COMPOUNDS = new Map<string, ScreenTireCompound>([["S", "soft"], ["M", "medium"], ["H", "hard"], ["W", "wet"]]);
/** A badge that is slightly off in its box gives 0.77; scenery gives no letter at all. */
const MIN_CONFIDENCE = 0.7;

/** The fitted tires. Two reads in a row must agree, so that one misread letter never looks like a tire change. */
export class TireTracker {
  private candidate: ScreenTireCompound | null = null;
  compound: ScreenTireCompound | null = null;

  add({ text, confidence }: OcrText): void {
    const compound = COMPOUNDS.get(text);
    if (!compound || confidence < MIN_CONFIDENCE) return;
    if (compound === this.candidate) this.compound = compound;
    this.candidate = compound;
  }

  clear(): void {
    this.candidate = null;
    this.compound = null;
  }
}
