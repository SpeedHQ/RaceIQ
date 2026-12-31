import type { GameId } from "@raceiq/shared/games/ids";
import type { ComparisonData } from "@raceiq/shared/racing/comparison/types";
import { useCallback, useEffect, useMemo, useRef } from "react";
import type { CompareSelection } from "./compare-selection";

/** The place on track shared by map, charts and replay. It lives in refs, so moving it never renders the page. */
export function useCompareCursor({ visibleLapAId, visibleLapBId }: CompareSelection, gameId: GameId | null, comparison: ComparisonData | undefined, linkedCursor: number | undefined) {
  const hoveredDistanceRef = useRef<number | null>(null);
  const mapRedrawRef = useRef<(() => void) | null>(null);
  const hasChartCursorRef = useRef(false);
  const spectateDistanceRef = useMemo(() => ({ current: null as number | null }), [gameId, visibleLapAId, visibleLapBId]);

  const continueInSpectate = useCallback(() => {
    spectateDistanceRef.current = hoveredDistanceRef.current;
  }, [spectateDistanceRef]);
  const receiveSpectateDistance = useCallback((distance: number | null) => {
    if (distance == null) return;
    spectateDistanceRef.current = distance;
    hoveredDistanceRef.current = distance;
    mapRedrawRef.current?.();
  }, [spectateDistanceRef]);
  const moveFromChart = useCallback((d: number | null) => {
    // Chart initialization must not erase a restored URL cursor.
    if (d === null && !hasChartCursorRef.current) return;
    hasChartCursorRef.current = d !== null;
    hoveredDistanceRef.current = d;
    // Directly redraw the map canvas without React re-render
    mapRedrawRef.current?.();
  }, []);
  const jumpToFrac = useCallback(
    (frac: number) => {
      const distances = comparison?.traces.distance;
      if (!distances || distances.length === 0) return;
      const idx = Math.max(0, Math.min(distances.length - 1, Math.floor(frac * distances.length)));
      hoveredDistanceRef.current = distances[idx];
      mapRedrawRef.current?.();
    },
    [comparison],
  );
  const forget = useCallback(() => {
    hoveredDistanceRef.current = null;
    spectateDistanceRef.current = null;
    hasChartCursorRef.current = false;
  }, [spectateDistanceRef]);

  // Set cursor from URL param once comparison data loads
  const appliedLinkedCursorRef = useRef<string | null>(null);
  useEffect(() => {
    const cursorIdentity = `${gameId}:${visibleLapAId}:${visibleLapBId}:${linkedCursor}`;
    if (appliedLinkedCursorRef.current === cursorIdentity) return;
    const distances = comparison?.traces.distance;
    if (linkedCursor == null || !distances || distances.length === 0) return;
    const idx = Math.max(0, Math.min(Math.floor(linkedCursor), distances.length - 1));
    hasChartCursorRef.current = false;
    hoveredDistanceRef.current = distances[idx];
    spectateDistanceRef.current = distances[idx];
    mapRedrawRef.current?.();
    appliedLinkedCursorRef.current = cursorIdentity;
  }, [linkedCursor, comparison, gameId, visibleLapAId, visibleLapBId, spectateDistanceRef]);

  return { hoveredDistanceRef, mapRedrawRef, spectateDistanceRef, continueInSpectate, receiveSpectateDistance, moveFromChart, jumpToFrac, forget };
}

export type CompareCursor = ReturnType<typeof useCompareCursor>;
