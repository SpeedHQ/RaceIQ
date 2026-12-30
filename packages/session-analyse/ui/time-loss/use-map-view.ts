import { useMemo } from "react";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import type { GameId } from "@raceiq/shared/games/ids";
import { getGame } from "@raceiq/shared/games/registry";
import { buildMapView, isMapModeRecorded, MAP_MODES, type MapLapPair, type MapMode, type MapWords } from "./map-modes";

/** The map in one mode, or by time when the laps have no readings for it. */
export function useMapView({ gameId, mode, a, b, stepMeters, loss, words }: MapLapPair & { gameId: GameId; mode: MapMode; words: MapWords }) {
  const { speed, speedLabel } = useUnits(gameId);
  const { shortName, telemetry } = getGame(gameId);
  const fuel = telemetry.fuel.packetUnit;
  const unavailable = useMemo(() => new Set(MAP_MODES.filter((option) => !isMapModeRecorded(option, a, b))), [a, b]);
  const shownMode = unavailable.has(mode) ? "time" : mode;
  const view = useMemo(
    () => buildMapView(shownMode, { a, b, stepMeters, loss }, { speed, speedLabel, fuel }, words)!,
    [shownMode, a, b, stepMeters, loss, speed, speedLabel, fuel, words],
  );
  return { shownMode, unavailable, view, gameName: shortName };
}
