import type { LapLoss } from "@raceiq/analysis-core/racing/laps/corner-loss";
import { m } from "@raceiq/client-platform/messages";
import type { GameId } from "@raceiq/shared/games/ids";
import { type ComponentProps, useMemo } from "react";
import { CARD_CLASS } from "../debrief/shared";
import { cornerColor, costliestCorners, LossMap, type LossMapOverlay } from "../time-loss/loss-parts";
import { MAP_MODE_LABELS, MAP_MODES, type MapMode, type MapWords } from "../time-loss/map-modes";
import { MapLegend, MapModeButton } from "../time-loss/MapModeParts";
import { useMapView } from "../time-loss/use-map-view";
import type { LapGap } from "./gap-model";
import { gapText } from "./gap-text";
import type { SessionTrace } from "./session-traces";

const DRIVER_WORDS: MapWords = {
  faster: () => m.trackdetail_faster(),
  slightlySlower: () => m.compare_map_a_slightly_slower(),
  slower: () => m.trackdetail_slower(),
  brakesLess: () => m.consistency_map_brakes_less(),
  brakesMore: () => m.consistency_map_brakes_more(),
  throttleMore: () => m.consistency_map_throttle_more(),
  throttleLess: () => m.consistency_map_throttle_less(),
  gripMore: () => m.consistency_map_grip_more(),
  gripLess: () => m.consistency_map_grip_less(),
  understeersMore: () => m.consistency_map_understeers_more(),
  oversteersMore: () => m.consistency_map_oversteers_more(),
  usedLess: () => m.consistency_map_used_less(),
  usedMore: () => m.consistency_map_used_more(),
  woreLess: () => m.consistency_map_wore_less(),
  woreMore: () => m.consistency_map_wore_more(),
  noteBrake: () => m.consistency_map_note_brake(),
};

/** One color per corner section; without corners the map colors the lap by where time builds up. */
function cornerOverlay({ corners, deltaS }: LapLoss): LossMapOverlay | undefined {
  if (!corners.length) return undefined;
  const colors = Array.from<string>({ length: deltaS.length });
  for (const corner of corners) colors.fill(cornerColor(corner), corner.startIdx, corner.endIdx + 1);
  return { colors, labels: new Map([...costliestCorners(corners)].map((corner) => [corner.index, { text: gapText(corner.lossS), color: cornerColor(corner) }])) };
}

export function ConsistencyMap({ gameId, trackId, lap: { trace, loss }, reference, stepMeters, edges, mode, onModeChange, cursor, onCursor, onCorner }: {
  gameId: GameId;
  trackId: string | undefined;
  lap: LapGap;
  reference: SessionTrace;
  stepMeters: number;
  edges: ComponentProps<typeof LossMap>["edges"];
  mode: MapMode;
  onModeChange: (mode: MapMode) => void;
  cursor: number | null;
  onCursor: (index: number | null) => void;
  onCorner: (corner: number) => void;
}) {
  const set = useMemo(() => ({ stepMeters, laps: [trace] }), [stepMeters, trace]);
  const { shownMode, unavailable, view, gameName } = useMapView({ gameId, mode, a: trace, b: reference, stepMeters, loss, words: DRIVER_WORDS });
  const overlay = useMemo(() => (shownMode === "time" ? cornerOverlay(loss) : view.overlay), [shownMode, loss, view]);
  return (
    <section aria-label={m.compare_map_label({ mode: MAP_MODE_LABELS[shownMode]() })} className={`${CARD_CLASS} flex min-h-0 flex-col p-3.5`}>
      <div className="flex flex-wrap items-start gap-x-1">
        {MAP_MODES.map((option) => <MapModeButton key={option} option={option} mode={shownMode} missing={unavailable.has(option)} gameName={gameName} onModeChange={onModeChange} />)}
      </div>
      <LossMap gameId={gameId} trackId={trackId} set={set} lapId={trace.lapId} loss={loss} edges={edges} overlay={overlay} label={m.compare_map_label({ mode: MAP_MODE_LABELS[shownMode]() })}
        cursor={cursor} onCursor={onCursor} onCorner={(corner) => { if (corner != null) onCorner(corner); }} className="@5xl/workspace:aspect-auto @5xl/workspace:min-h-0 @5xl/workspace:flex-1" />
      <MapLegend view={view} className="mt-2 grid gap-1.5 px-2 text-app-detail text-app-text-secondary" listClassName="flex flex-wrap gap-x-4 gap-y-1" />
    </section>
  );
}
