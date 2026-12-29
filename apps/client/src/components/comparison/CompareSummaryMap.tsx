import type { AlignedLapSet } from "@raceiq/analysis-core/racing/laps/alignment/types";
import type { LapLoss } from "@raceiq/analysis-core/racing/laps/corner-loss";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { m } from "@raceiq/client-platform/messages";
import { LossMap } from "@raceiq/session-analyse/ui";
import type { GameId } from "@raceiq/shared/games/ids";
import { getGame } from "@raceiq/shared/games/registry";
import { type ComponentProps, useMemo, useState } from "react";
import { CompareMapModes } from "./CompareMapModes";
import { compareMapView, isMapModeRecorded, MAP_MODE_LABELS, MAP_MODES, type MapMode } from "./compare-map-modes";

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
  const { speed, speedLabel } = useUnits(gameId);
  const [corner, setCorner] = useState<number | null>(null);
  const { shortName, telemetry } = getGame(gameId);
  const fuel = telemetry.fuel.packetUnit;
  const laps = useMemo(() => {
    const a = set.laps.find((lap) => lap.lapId === lapId)!;
    const b = set.laps.find((lap) => lap.lapId === refId)!;
    return { a, b, unavailable: new Set(MAP_MODES.filter((option) => !isMapModeRecorded(option, a, b))) };
  }, [set, lapId, refId]);
  const shownMode = laps.unavailable.has(mode) ? "time" : mode;
  const view = useMemo(
    () => compareMapView(shownMode, { a: laps.a, b: laps.b, stepMeters: set.stepMeters, loss }, { speed, speedLabel, fuel })!,
    [shownMode, laps, set.stepMeters, loss, speed, speedLabel, fuel],
  );
  return (
    <div className="grid min-w-0 grid-cols-1 gap-[14px] @5xl/workspace:grid-cols-[minmax(0,1fr)_10rem]">
      <LossMap gameId={gameId} trackId={trackId} set={set} lapId={lapId} loss={loss} edges={edges} overlay={view.overlay} label={m.compare_map_label({ mode: MAP_MODE_LABELS[shownMode]() })}
        corner={corner} onCorner={setCorner} cursor={cursor} onCursor={onCursor} className="@5xl/workspace:aspect-auto @5xl/workspace:h-full" />
      <CompareMapModes mode={shownMode} onModeChange={onModeChange} unavailable={laps.unavailable} gameName={shortName} view={view} />
    </div>
  );
}
