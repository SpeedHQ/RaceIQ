import { m } from "@raceiq/client-platform/messages";
import type { Against } from "./gap-model";

/** `+0.44`, `−0.18` or `0.00`; a rounded zero carries no sign. */
export function gapText(seconds: number): string {
  const magnitude = Math.abs(seconds).toFixed(2);
  return Number(magnitude) === 0 ? magnitude : `${seconds > 0 ? "+" : "−"}${magnitude}`;
}

export function gapColor(seconds: number): string {
  if (Number(seconds.toFixed(2)) === 0) return "var(--app-text)";
  return seconds > 0 ? "var(--status-warning)" : "var(--status-success)";
}

export const referenceName = (against: Against) => (against === "best" ? m.recap_best_lap() : m.recap_theoretical_best());

const VARIES_S = 0.3;
const LOSES_S = 0.1;
const NOTHING_S = 0.005;

function oneLapVerdict(against: Against, gapS: number): string {
  const best = against === "best";
  const seconds = Math.abs(gapS).toFixed(2);
  if (Number(seconds) === 0) return best ? m.consistency_same_as_best() : m.consistency_same_as_theoretical();
  if (gapS > 0) return best ? m.consistency_slower_than_best({ seconds }) : m.consistency_slower_than_theoretical({ seconds });
  return best ? m.consistency_faster_than_best({ seconds }) : m.consistency_faster_than_theoretical({ seconds });
}

/** One sentence about a corner. `gapsS` holds the gap of every lap it speaks about, without the lap that set the reference. */
export function cornerVerdict(against: Against, corner: string, gapsS: readonly number[]): string {
  if (gapsS.length === 1) return oneLapVerdict(against, gapsS[0]!);
  const least = Math.min(...gapsS), most = Math.max(...gapsS);
  const average = gapsS.reduce((sum, gap) => sum + gap, 0) / gapsS.length;
  if (most < -NOTHING_S || (average <= -LOSES_S && most - least < VARIES_S)) return m.consistency_best_beaten({ corner });
  if (most - least >= VARIES_S || (average >= LOSES_S && least <= NOTHING_S)) return m.consistency_varies();
  return average >= LOSES_S ? m.consistency_every_lap() : m.consistency_steady();
}
