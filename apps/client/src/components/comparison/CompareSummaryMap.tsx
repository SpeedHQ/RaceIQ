import type { AlignedLapSet } from "@raceiq/analysis-core/racing/laps/alignment/types";
import type { LapLoss } from "@raceiq/analysis-core/racing/laps/corner-loss";
import { m } from "@raceiq/client-platform/messages";
import { LAP_A_WORDS, LossMap, MAP_MODE_LABELS, type MapMode, useMapView } from "@raceiq/session-analyse/ui";
import type { GameId } from "@raceiq/shared/games/ids";
import { type ComponentProps, useState } from "react";
import { CompareMapModes } from "./CompareMapModes";

/** The track colored by one difference between the laps, with the choice of that difference beside it. */
export function CompareSummaryMap({ gameId, trackId, set, lapId, refId, loss, edges, mode, onModeChange, cursor, onCursor }: {
  gameId: GameId;
  trackId: string | undefined;
  set: AlignedLapSet;
  lapId: number;
  refId: number;
  loss: LapLoss;
  edges: ComponentProps<typeof LossMap>["edges"];
  mode: MapMode;
  onModeChange: (mode: MapMode) => void;
  cursor: number | null;
  onCursor: (index: number | null) => void;
}) {
  const [corner, setCorner] = useState<number | null>(null);
  const a = set.laps.find((lap) => lap.lapId === lapId)!;
  const b = set.laps.find((lap) => lap.lapId === refId)!;
  const { shownMode, unavailable, view, gameName } = useMapView({ gameId, mode, a, b, stepMeters: set.stepMeters, loss, words: LAP_A_WORDS });
  return (
    <div className="grid min-w-0 grid-cols-1 gap-[14px] @5xl/workspace:grid-cols-[minmax(0,1fr)_10rem]">
      <LossMap gameId={gameId} trackId={trackId} set={set} lapId={lapId} loss={loss} edges={edges} overlay={view.overlay} label={m.compare_map_label({ mode: MAP_MODE_LABELS[shownMode]() })}
        corner={corner} onCorner={setCorner} cursor={cursor} onCursor={onCursor} className="@5xl/workspace:aspect-auto @5xl/workspace:h-full" />
      <CompareMapModes mode={shownMode} onModeChange={onModeChange} unavailable={unavailable} gameName={gameName} view={view} />
    </div>
  );
}
