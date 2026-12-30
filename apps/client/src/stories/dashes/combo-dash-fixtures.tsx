import { useEffect } from "react";
import type { GameId } from "@raceiq/shared/games/ids";
import { gameStore } from "@raceiq/client-platform/stores/game";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { fakeF1SemanticFixture } from "@raceiq/overlays/sample-telemetry";
import { fakeAcEvoSemanticFixture, fakeAccSemanticFixture, fakeAllDataTelemetryView, fakeForzaSemanticFixture, fakeIRacingSemanticFixture, fakeLastPitTires } from "../fakeData";

export type Game = "fm-2023" | "f1-2025" | "acc" | "ac-evo" | "iracing";
export type Fixture = Game | "all-data";

export const VIEWS: Record<Fixture, LiveTelemetryView> = {
  "all-data": fakeAllDataTelemetryView,
  "fm-2023": fakeForzaSemanticFixture.view,
  "f1-2025": fakeF1SemanticFixture.view,
  acc: fakeAccSemanticFixture.view,
  "ac-evo": fakeAcEvoSemanticFixture.view,
  iracing: { ...fakeIRacingSemanticFixture.view, lastPitTires: fakeLastPitTires },
};

export function GameIdSync({ game }: { game: Game }) {
  const setGameId = gameStore.actions.setGameId;
  useEffect(() => {
    setGameId(game as GameId);
    return () => setGameId(null);
  }, [game, setGameId]);
  return null;
}
