import type { OcrText, ScreenTireCompound } from "@raceiq/shared/telemetry/live/screen-standings";

const COMPOUNDS = new Map<string, ScreenTireCompound>([["S", "soft"], ["M", "medium"], ["H", "hard"], ["W", "wet"]]);
/** A badge that is slightly off in its box gives 0.77; scenery gives no letter at all. */
const MIN_CONFIDENCE = 0.7;

export class TireTracker {
  compound: ScreenTireCompound | null = null;

  add({ text, confidence }: OcrText): void {
    const compound = COMPOUNDS.get(text);
    if (compound && confidence >= MIN_CONFIDENCE) this.compound = compound;
  }

  clear(): void {
    this.compound = null;
  }
}
