import type { OcrText, ScreenPenalty } from "@raceiq/shared/telemetry/live/screen-standings";
import { CELL_CONFIDENCE, type PenaltyCell } from "./validate";

/** Names compare without spaces and punctuation. */
const nameKey = (name: string): string => name.replace(/[\s\p{P}\p{S}]/gu, "");

const confidentKey = (cell: OcrText | null): string | null =>
  cell && cell.confidence >= CELL_CONFIDENCE ? nameKey(cell.text) || null : null;

function editDistance(from: string, to: string): number {
  let previous = Array.from({ length: to.length + 1 }, (_, index) => index);
  for (let row = 1; row <= from.length; row++) {
    const current = [row];
    for (let column = 1; column <= to.length; column++) {
      const replaced = previous[column - 1]! + (from[row - 1] === to[column - 1] ? 0 : 1);
      current.push(Math.min(replaced, previous[column]! + 1, current[column - 1]! + 1));
    }
    previous = current;
  }
  return previous[to.length]!;
}

/** The screen text of one name differs by a few letters between reads. */
const isRespelled = (known: string, read: string): boolean =>
  known === read || editDistance(known, read) <= Math.max(1, Math.floor(Math.max(known.length, read.length) / 4));

export class LatestName {
  name: string | null = null;
  key: string | null = null;

  add(cell: OcrText | null): void {
    const key = confidentKey(cell);
    if (!cell || key === null) return;
    this.name = cell.text;
    this.key = key;
  }
}

export function isAnotherDriver(known: LatestName, cell: OcrText | null): boolean {
  const key = confidentKey(cell);
  return key !== null && known.key !== null && !isRespelled(known.key, key);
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
  /** False while the newest read does not show the penalty, which is then an older value. */
  isShown = false;
  private wasMissing = false;

  /**
   * Only two empty reads in a row mean no penalty, also before anything was read: one missed text would make the
   * engineer call the same penalty again.
   */
  add(cell: PenaltyCell): void {
    const isMissing = cell.state === "empty";
    this.isShown = cell.state === "read";
    if (cell.state === "read") this.penalty = cell.penalty;
    this.isEmpty = isMissing && this.wasMissing;
    if (this.isEmpty) this.penalty = null;
    this.wasMissing = isMissing;
  }
}
