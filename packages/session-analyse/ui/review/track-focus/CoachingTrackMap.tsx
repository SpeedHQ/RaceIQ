import { useMemo, useState } from "react";
import type { GameId } from "@raceiq/shared/games/ids";
import type { AlignedLapSet } from "@raceiq/analysis-core/racing/laps/alignment/types";
import { semanticTuneSamplesFromAlignedTrace, type SemanticTuneSample } from "@raceiq/analysis-core/racing/laps/semantic-tune";
import type { RacingLineMapOverlay } from "@raceiq/shared/racing/tracks/racing-line-overlay";
import { extractEdges } from "../track-map-geometry";
import { TrackFocusMap } from "./TrackFocusMap";
import { Coaching3DScene } from "./Coaching3DScene";
import { RacingLineLegend } from "./racing-line-map";
import { useTrackBoundaries } from "@raceiq/client-platform/hooks/track-queries";
import { ToggleGroup03 } from "@raceiq/client-ui/toggle-group-03";

const ignoreCursor = () => {};

type CoachingMapMode = "2d" | "3d";

function pointAtFrac(samples: SemanticTuneSample[] | null, frac: number): { x: number; z: number } | null {
  if (!samples || samples.length === 0) return null;
  const withPosition = samples.filter((sample) => sample.positionM && Number.isFinite(sample.distanceM));
  if (withPosition.length === 0) return null;
  const first = withPosition[0]!.distanceM!;
  const last = withPosition[withPosition.length - 1]!.distanceM!;
  const span = last - first;
  const target = span > 0 ? first + Math.max(0, Math.min(1, frac)) * span : first;
  let low = 0;
  let high = withPosition.length - 1;
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    if (withPosition[mid]!.distanceM! <= target) low = mid;
    else high = mid;
  }
  const near = target - withPosition[low]!.distanceM! <= withPosition[high]!.distanceM! - target ? withPosition[low]! : withPosition[high]!;
  return near.positionM ?? null;
}

/** Track map dedicated to the suggested racing line and its key input points, toggleable between 2D and zoomable 3D. */
export function CoachingTrackMap({ gameId, alignedSet, trackId, primaryLapId, overlay, cursorFrac = null, onCursorFrac }: {
  gameId: GameId;
  alignedSet: AlignedLapSet | undefined;
  trackId?: string;
  primaryLapId: number;
  overlay: RacingLineMapOverlay;
  cursorFrac?: number | null;
  onCursorFrac?: (frac: number | null) => void;
}) {
  const [mode, setMode] = useState<CoachingMapMode>("2d");
  const telemetry = useMemo(() => {
    const lap = alignedSet?.laps.find((candidate) => candidate.lapId === primaryLapId);
    return lap ? semanticTuneSamplesFromAlignedTrace(lap, gameId, trackId, alignedSet?.nominalSpanMeters ?? 0) : null;
  }, [alignedSet, gameId, primaryLapId, trackId]);
  const { data: bounds } = useTrackBoundaries(trackId, gameId);
  const edges = useMemo(() => extractEdges(bounds), [bounds]);
  const primaryPath = useMemo(
    () => (telemetry ?? []).flatMap((sample) => (sample.positionM ? [{ x: sample.positionM.x, z: sample.positionM.z }] : [])),
    [telemetry],
  );
  const cursorPoint = useMemo(() => (cursorFrac == null ? null : pointAtFrac(telemetry, cursorFrac)), [cursorFrac, telemetry]);
  return (
    <div data-testid="coaching-track-map" className="relative w-full pt-4">
      {mode === "2d" && <RacingLineLegend labels={overlay.labels} />}
      <div className="absolute top-5 right-2 z-10">
        <ToggleGroup03
          ariaLabel={overlay.labels.suggestedLine}
          value={mode}
          onValueChange={(value) => { if (value === "2d" || value === "3d") setMode(value); }}
          options={[
            { value: "2d", label: overlay.labels.map2d },
            { value: "3d", label: overlay.labels.map3d },
          ]}
        />
      </div>
      {mode === "3d" ? (
        <Coaching3DScene edges={edges} line={overlay.line} primaryPath={primaryPath} corners={overlay.targets} cursorPoint={cursorPoint} />
      ) : (
        <TrackFocusMap telemetry={telemetry} sectorTimes={null} edges={edges} corners={[]} issues={[]} cursorFrac={cursorFrac} onCursorFrac={onCursorFrac ?? ignoreCursor} racingLineOverlay={overlay} />
      )}
    </div>
  );
}
