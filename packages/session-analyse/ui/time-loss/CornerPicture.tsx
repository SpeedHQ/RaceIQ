import { useEffect, useMemo, useState } from "react";
import type { GameId } from "@raceiq/shared/games/ids";
import type { AlignedLapSet } from "@raceiq/analysis-core/racing/laps/alignment/types";
import type { CornerLoss } from "@raceiq/analysis-core/racing/laps/corner-loss";
import { m } from "@raceiq/client-platform/messages";
import { authenticatedFetch } from "@raceiq/client-platform/rpc/client";
import { TrackViewpoint } from "./TrackViewpoint";

const HEADING_M = 10;
const HOLD_MS = 250;

/** The track ahead from where the reference lap brakes for the corner, or from the corner's start when it does not brake. */
export function CornerPicture({ gameId, trackId, set, refId, corner }: {
  gameId: GameId;
  trackId: string | undefined;
  set: AlignedLapSet;
  refId: number;
  corner: CornerLoss;
}) {
  // Sweeping the pointer along the track must not load every corner on the way.
  const [held, setHeld] = useState(corner);
  useEffect(() => {
    const timer = setTimeout(() => setHeld(corner), HOLD_MS);
    return () => clearTimeout(timer);
  }, [corner]);

  const brakeM = held.ref.brakeBeforeApexM;
  const pose = useMemo(() => {
    const ref = set.laps.find((lap) => lap.lapId === refId);
    if (!ref) return null;
    const index = brakeM == null ? held.startIdx : Math.max(0, held.refApexIdx - Math.round(brakeM / set.stepMeters));
    const ahead = Math.min(ref.positionX.length - 1, index + Math.round(HEADING_M / set.stepMeters));
    const x = ref.positionX[index], y = ref.positionY[index], z = ref.positionZ[index];
    const dx = ref.positionX[ahead] - x, dz = ref.positionZ[ahead] - z;
    const length = Math.hypot(dx, dz);
    return Number.isFinite(y) && length > 0 ? { x, y, z, dirX: dx / length, dirZ: dz / length } : null;
  }, [set, refId, held, brakeM]);

  if (!pose) return null;
  return (
    <TrackViewpoint gameId={gameId} trackId={trackId} pose={pose} request={authenticatedFetch} className="relative aspect-[5/2] w-full overflow-hidden bg-app-surface">
      {brakeM != null && <span className="absolute bottom-2 left-3 text-app-text drop-shadow-[0_1px_2px_black]">{m.time_loss_row_brake()} {Math.round(brakeM)} m</span>}
    </TrackViewpoint>
  );
}
