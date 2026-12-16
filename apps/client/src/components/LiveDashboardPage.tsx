import { useEffect } from "react";
import { useTelemetryStore } from "../stores/telemetry";
import { gameStore } from "../stores/game";
import { tryGetGame } from "@raceiq/shared/games/registry"
import { NoDataView } from "./NoDataView";
import { liveDashboardForGame } from "../lib/game-routes";
import { ForzaLiveDashboard } from "./ForzaLiveDashboard";
import { F1LiveDashboard } from "./f1/F1LiveDashboard";
import { AccLiveDashboard } from "./acc/AccLiveDashboard";
import { LMULiveDashboard } from "./lmu/LMULiveDashboard";
import { RadioDock } from "@raceiq/live-engineer/ui";
import { useFeatureFlag } from "@raceiq/runtime-config/feature-flags-react";
import { IRacingLiveDashboard } from "./iracing/IRacingLiveDashboard";
import type { DashboardMode } from "./LiveTelemetry";

export function LiveDashboardPage({ mode }: { mode: DashboardMode }) {
  const liveSpotterEngineer = useFeatureFlag("liveSpotterEngineer");
  const detectedId = useTelemetryStore((s) => s.serverStatus?.detectedGame?.id);
  const view = useTelemetryStore((s) => s.telemetryView);
  // Replays provide a simulator on the telemetry view even when periodic
  // source status reports no detected game.
  const gameId = detectedId ?? view?.simulator;
  const game = gameId ? tryGetGame(gameId) : undefined;
  const setGameId = gameStore.actions.setGameId;
  useEffect(() => {
    setGameId(game?.id ?? null);
    return () => setGameId(null);
  }, [game?.id, setGameId]);
  const dashboard = !game || (game.id !== "iracing" && (!view || view.simulator !== game.id)) ? <NoDataView /> : (() => {
    switch (liveDashboardForGame(game.id)) {
      case "forza": return <ForzaLiveDashboard mode={mode} />;
      case "f1": return <F1LiveDashboard />;
      case "acc": return <AccLiveDashboard gameId={game.id} />;
      case "iracing": return <IRacingLiveDashboard />;
      case "lmu": return <LMULiveDashboard />;
    }
  })();
  return <div className="relative h-full">{liveSpotterEngineer && <RadioDock />}{dashboard}</div>;
}
