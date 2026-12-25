import { useEffect, useState } from "react";
import { loadCarModelConfigs } from "@raceiq/client-platform/models/car-models";
import { resolveCarModelSelection } from "@raceiq/client-platform/models/resolve-car-model";
import { estimateWheelSlipAngles, resolveWheelSlipGeometry, type WheelSlipGeometry } from "./spectate-replay";
import type { ReplaySession } from "@raceiq/lap-replay-contracts";

export type EstimatedSlipAngles = readonly [number | null, number | null, number | null, number | null];

/**
 * Estimates per-wheel slip angles for replays whose game publishes none (AMS2), from the car's
 * model geometry. Every spectate view shares this so tire status never disagrees between panels.
 * Returns no angles for other games or while `sampleTime` is undefined.
 */
export function useEstimatedSlipAngles(
  pair: ReplaySession,
  lap: ReplaySession["a"],
  carId: string | undefined,
  sampleTime: number | undefined,
): { slipAngles: EstimatedSlipAngles | undefined; geometry: WheelSlipGeometry | undefined } {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (pair.gameId !== "ams2") return;
    let active = true;
    setReady(false);
    void loadCarModelConfigs().then(() => { if (active) setReady(true); });
    return () => { active = false; };
  }, [pair.gameId]);
  const selection = pair.gameId === "ams2" && ready ? resolveCarModelSelection(pair.gameId, carId) : undefined;
  const geometry = resolveWheelSlipGeometry(pair.gameId, carId, selection?.label === "exact" && selection.model.hasModel ? selection.model : undefined);
  const slipAngles = sampleTime !== undefined && geometry ? estimateWheelSlipAngles(lap, sampleTime, geometry.model) : undefined;
  return { slipAngles, geometry };
}
