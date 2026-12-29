import { formatLapTime } from "@raceiq/client-platform/format/format";
import type { LapReplayParts } from "@raceiq/client-platform/hooks/replay-parts";
import type { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { m } from "@raceiq/client-platform/messages";
import type { GameId } from "@raceiq/shared/games/ids";
import type { ComparisonData } from "@raceiq/shared/racing/comparison/types";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { type CSSProperties, useRef } from "react";
import { COMPARE_MAP_MIN_WIDTH } from "@/lib/comparison-layout";
import type { CompareAiPanelHandle } from "./CompareAiPanel";
import { CompareAiSidebar } from "./CompareAiSidebar";
import { CompareTrackMap } from "./CompareTrackMap";
import { ComparisonCharts } from "./ComparisonCharts";
import type { CompareCursor } from "./compare-cursor";
import type { CompareSelection } from "./compare-selection";
import type { SelectionChoices } from "./compare-track-groups";
import type { CompareTrackShape } from "./compare-track-shape";
import type { CompareMapLayout } from "./compare-view-state";
import type { ComparisonZoom } from "./comparison-zoom";

function MapWidthSeparator({ layout: { dragRef, mapWidth, maxMapWidth, resizeMap } }: { layout: CompareMapLayout }) {
  return (
    <div
      role="separator"
      aria-label={m.compare_resize_track_map()}
      aria-orientation="vertical"
      aria-valuemin={COMPARE_MAP_MIN_WIDTH}
      aria-valuemax={maxMapWidth}
      aria-valuenow={Math.round(mapWidth)}
      tabIndex={0}
      className="-mx-2 hidden h-full w-2 shrink-0 cursor-col-resize touch-none border-x border-app-border bg-app-surface-alt/80 transition-colors hover:bg-app-accent/30 focus-visible:bg-app-accent/30 focus-visible:outline-2 focus-visible:outline-app-accent @5xl/workspace:block"
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        resizeMap(mapWidth + (event.key === "ArrowLeft" ? -16 : 16));
      }}
      onPointerDown={(event) => {
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        dragRef.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: mapWidth };
      }}
      onPointerMove={(event) => {
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        resizeMap(drag.startWidth + event.clientX - drag.startX);
      }}
      onPointerUp={(event) => {
        if (dragRef.current?.pointerId !== event.pointerId) return;
        event.currentTarget.releasePointerCapture(event.pointerId);
        dragRef.current = null;
      }}
      onPointerCancel={() => { dragRef.current = null; }}
    />
  );
}

function chatLap(id: number, lap: LapMeta, carName: string) {
  return { id, label: `${carName} — ${m.compare_lap_label()} ${lap.lapNumber} (${formatLapTime(lap.lapTime)})`, lapTime: lap.lapTime };
}

/** The track map and the charts of both laps side by side, with the AI panel when it is open. */
export function CompareFocusView({ active, gameId, selection, choices, comparison, track, cursor, zoom, layout, replays, units, aiPanelOpen, aiControls }: {
  active: boolean;
  gameId: GameId | null;
  selection: CompareSelection;
  choices: SelectionChoices;
  comparison: ComparisonData;
  track: CompareTrackShape;
  cursor: CompareCursor;
  zoom: ComparisonZoom;
  layout: CompareMapLayout;
  replays: { a: LapReplayParts; b: LapReplayParts };
  units: ReturnType<typeof useUnits>;
  aiPanelOpen: boolean;
  aiControls: HTMLDivElement | null;
}) {
  const aiPanelRef = useRef<CompareAiPanelHandle | null>(null);
  const { lapA, lapB } = comparison;
  return (
    <div
      id="compare-body-compare"
      role="tabpanel"
      aria-labelledby="compare-tab-compare"
      hidden={!active}
      ref={layout.containerRef}
      className={!active ? "hidden" : "relative flex flex-none flex-col gap-4 overflow-visible @5xl/workspace:min-h-0 @5xl/workspace:flex-1 @5xl/workspace:flex-row @5xl/workspace:overflow-hidden"}
    >
      <div
        className="h-[42rem] w-full shrink-0 @5xl/workspace:h-full @5xl/workspace:min-h-0 @5xl/workspace:w-(--compare-map-width)"
        style={{ "--compare-map-width": `${layout.mapWidth}px` } as CSSProperties}
      >
        <CompareTrackMap
          outline={track.outline ?? track.syntheticOutline}
          outlineBounds={track.outlineBounds}
          traces={(zoom.mergedComparison ?? comparison).traces}
          lapAId={lapA.id}
          lapBId={lapB.id}
          segments={track.segmentTimings}
          hoveredDistanceRef={cursor.hoveredDistanceRef}
          redrawRef={cursor.mapRedrawRef}
          trackId={selection.selectedTrack}
          gameId={gameId}
          trackProjection={track.projection}
        />
      </div>
      <MapWidthSeparator layout={layout} />
      <ComparisonCharts
        replays={replays}
        comparison={zoom.chartComparison ?? comparison}
        units={units}
        onCursorMove={cursor.moveFromChart}
        onRangeSelect={zoom.zoomIn}
        visibleRange={zoom.visibleRange}
        refining={zoom.refining}
        onZoomOut={zoom.zoomOut}
      />
      {aiPanelOpen && (
        <CompareAiSidebar
          lapA={chatLap(selection.lapAId!, lapA, choices.carNames.get(lapA.carId!) || m.compare_car_a_fallback())}
          lapB={chatLap(selection.lapBId!, lapB, choices.carNames.get(lapB.carId!) || m.compare_car_b_fallback())}
          panelRef={aiPanelRef}
          headerTarget={aiControls}
          width={layout.aiPanelWidth}
          segments={track.segmentTimings}
          keyTerms={choices.chatKeyTerms}
          onJumpToFrac={cursor.jumpToFrac}
        />
      )}
    </div>
  );
}
