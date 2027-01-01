import type { OcrText, ScreenPenalty } from "@raceiq/shared/telemetry/live/screen-standings";
import { CELL_CONFIDENCE, type PenaltyCell } from "./validate";

/** Names compare without spaces and punctuation. */
const nameKey = (name: string): string => name.replace(/[\s\p{P}\p{S}]/gu, "");

export class LatestName {
  name: string | null = null;
  key: string | null = null;

  add(cell: OcrText | null): void {
    if (!cell || cell.confidence < CELL_CONFIDENCE) return;
    const key = nameKey(cell.text);
    if (key === "") return;
    this.name = cell.text;
    this.key = key;
  }
}

const PIT_STOPS = /^\d{1,2}$/;

/** Confidence does not matter: the model gives a correct 0 a low one, because it also looks like the letter O. */
export class LatestPitStops {
  pitStops: number | null = null;

  add(cell: OcrText | null): void {
    if (cell && PIT_STOPS.test(cell.text)) this.pitStops = Number(cell.text);
  }
}

export class LatestPenalty {
  penalty: ScreenPenalty | null = null;
  isEmpty = false;
  private wasMissing = false;

  /** A shown penalty goes only after two empty reads: one missed text would make the engineer call the same penalty again. */
  add(cell: PenaltyCell): void {
    const isMissing = cell.state === "empty";
    if (cell.state === "read") this.penalty = cell.penalty;
    else if (isMissing && this.wasMissing) this.penalty = null;
    this.wasMissing = isMissing;
    this.isEmpty = isMissing && this.penalty === null;
  }
}
