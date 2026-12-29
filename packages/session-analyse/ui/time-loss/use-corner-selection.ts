import { useState } from "react";
import { cornerIndexAt, type CornerLoss, type LapLoss } from "@raceiq/analysis-core/racing/laps/corner-loss";

/** The chosen corner and the point under the pointer, with the corner to describe: the chosen one, the pointed one or the costliest. */
export function useCornerSelection(loss: LapLoss | null) {
  const [corner, setCorner] = useState<number | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const cursorCorner = cursor == null || !loss ? null : cornerIndexAt(loss, cursor);
  const worst = loss?.corners.reduce<CornerLoss | undefined>((max, candidate) => (!max || candidate.lossS > max.lossS ? candidate : max), undefined);
  return {
    corner, setCorner, cursor, setCursor, cursorCorner,
    toggleCorner: (index: number) => setCorner(corner === index ? null : index),
    shown: loss?.corners[corner ?? cursorCorner ?? -1] ?? worst,
  };
}
