import { useLapComparisonRange } from "@raceiq/client-platform/hooks/laps";
import type { GameId } from "@raceiq/shared/games/ids";
import type { ComparisonData, ComparisonRangeData } from "@raceiq/shared/racing/comparison/types";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChartRange } from "@/lib/chart-range";
import { cropComparisonData, cropComparisonRange, mergeComparisonRange, normalizeFidelityRange, rangeComparison, selectFidelity } from "@/lib/comparison-fidelity";
import type { CompareSelection } from "./compare-selection";

/** Where the pointer is while `active`; the page does not render for pointer moves at other times. */
function usePointerPosition(active: boolean) {
  const latestRef = useRef({ x: 0, y: 0 });
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    const onPointerMove = (event: PointerEvent) => {
      latestRef.current = { x: event.clientX, y: event.clientY };
      if (active) setPosition(latestRef.current);
    };
    window.addEventListener("pointermove", onPointerMove);
    return () => window.removeEventListener("pointermove", onPointerMove);
  }, [active]);
  useEffect(() => {
    setPosition(active ? latestRef.current : null);
  }, [active]);
  return position;
}

function shownPointCount(comparison: ComparisonData, activeRange: ComparisonRangeData | null | undefined, fullDistance: number) {
  const start = activeRange?.distanceStart ?? comparison.traces.distance[0] ?? 0;
  const end = activeRange?.distanceEnd ?? fullDistance;
  return Math.max(1, end - start + 1);
}

/** The zoom steps of the charts, and the finer data loaded for the part in view. */
export function useComparisonZoom(selection: CompareSelection, gameId: GameId | null, comparison: ComparisonData | undefined) {
  const { comparisonLapAId, comparisonLapBId, visibleLapAId, visibleLapBId, lapAId, lapBId, referenceMode, opponentLapId, opponentRevision } = selection;
  const [zoomLevels, setZoomLevels] = useState<Array<ChartRange | null>>([null]);
  const [detailRange, setDetailRange] = useState<{ start: number; end: number; stepMeters: 0.1 } | null>(null);
  const [optimisticRange, setOptimisticRange] = useState<ComparisonRangeData | null>(null);
  const fullDistance = comparison?.traces.distance.at(-1) ?? 0;
  const {
    data: comparisonRange,
    isPlaceholderData: comparisonRangeIsPlaceholder,
    isFetching: comparisonRangeIsFetching,
  } = useLapComparisonRange(comparisonLapAId, comparisonLapBId, detailRange?.stepMeters ?? null, detailRange?.start ?? null, detailRange?.end ?? null);
  const refining = detailRange != null && comparisonRangeIsFetching;
  const pointerPosition = usePointerPosition(refining);
  const visibleRange = zoomLevels.at(-1) ?? null;
  const activeRange = visibleRange == null ? null : (optimisticRange ?? comparisonRange);
  const mergedComparison = useMemo(() => (comparison && activeRange ? mergeComparisonRange(comparison, activeRange) : comparison), [comparison, activeRange]);
  const chartComparison = useMemo(() => (comparison && activeRange ? rangeComparison(comparison, activeRange) : comparison), [comparison, activeRange]);
  useEffect(() => {
    if (comparisonRange && !comparisonRangeIsPlaceholder) setOptimisticRange(null);
  }, [comparisonRange, comparisonRangeIsPlaceholder]);

  const zoomIn = useCallback(
    (start: number, end: number) => {
      if (!comparison || fullDistance <= 0) return;
      if (!selectFidelity(end - start, shownPointCount(comparison, activeRange, fullDistance))) {
        setZoomLevels([null]);
        setOptimisticRange(null);
        setDetailRange(null);
        return;
      }
      setZoomLevels((previous) => [...previous, { min: start, max: end }]);
      setOptimisticRange(activeRange ? cropComparisonRange(activeRange, start, end) : cropComparisonData(comparison, start, end));
      setDetailRange(normalizeFidelityRange(start, end, fullDistance));
    },
    [activeRange, comparison, fullDistance],
  );
  const zoomOut = useCallback(() => {
    if (zoomLevels.length <= 1) return;
    const previous = zoomLevels[zoomLevels.length - 2];
    setZoomLevels((current) => current.slice(0, -1));
    if (previous == null) {
      setOptimisticRange(null);
      setDetailRange(null);
      return;
    }
    if (!comparison) return;
    setOptimisticRange(cropComparisonData(comparison, previous.min, previous.max));
    setDetailRange(normalizeFidelityRange(previous.min, previous.max, fullDistance));
  }, [comparison, fullDistance, zoomLevels]);
  useEffect(() => {
    setZoomLevels([null]);
    setDetailRange(null);
    setOptimisticRange(null);
  }, [gameId, visibleLapAId, visibleLapBId, lapAId, lapBId, referenceMode, opponentLapId, opponentRevision]);

  return { visibleRange, mergedComparison, chartComparison, refining, pointerPosition, zoomIn, zoomOut };
}

export type ComparisonZoom = ReturnType<typeof useComparisonZoom>;
