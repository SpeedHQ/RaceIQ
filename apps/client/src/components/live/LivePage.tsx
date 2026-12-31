import { useEffect } from "react";
import { useFeatureFlag } from "@raceiq/client-platform/hooks/feature-flags";
import { liveDashboardForGame } from "@raceiq/client-platform/routes/game-routes";
import { gameStore } from "@raceiq/client-platform/stores/game";
import { telemetryStore, useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { RadioDock } from "@raceiq/live-engineer/ui";
import { PitCallCard, RacePlanControls, RaceTimelineCard, StrategyDetails } from "@raceiq/race-strategy/ui";
import type { GameId } from "@raceiq/shared/games/ids";
import { tryGetGame } from "@raceiq/shared/games/registry";
import { IRacingLiveWaiting } from "../iracing/IRacingLiveWaiting";
import { LmuLiveOpponents } from "../lmu/LmuPlayerData";
import { NoDataView } from "../NoDataView";
import { LivePracticeReferences } from "../LivePracticeReferences";
import { DeltaCard } from "./DeltaCard";
import { DemoToggle } from "./DemoToggle";
import { InputsCard } from "./InputsCard";
import { LapsCard } from "./LapsCard";
import { liveGameCards } from "./live-game-cards";
import { LiveHeading } from "./LiveHeader";
import { PaceCard } from "./PaceCard";
import { SectorsCard } from "./SectorsCard";
import { useLiveView } from "./useLiveView";
import "./live-page.css";

function useLiveGame(routeGameId: GameId | undefined): GameId | undefined {
  const detectedId = useTelemetryStore((state) => state.serverStatus?.detectedGame?.id);
  // A replay has a simulator on its telemetry even when no running game is detected.
  const streamedId = useTelemetryStore((state) => state.telemetryView?.simulator);
  const candidate = routeGameId ?? detectedId ?? streamedId;
  const gameId = candidate ? tryGetGame(candidate)?.id : undefined;
  useEffect(() => {
    if (routeGameId) return;
    gameStore.actions.setGameId(gameId ?? null);
    return () => gameStore.actions.setGameId(null);
  }, [gameId, routeGameId]);
  useEffect(() => gameId === "lmu" ? telemetryStore.actions.acquireLmuLiveContext() : undefined, [gameId]);
  return gameId;
}

function Waiting({ gameId }: { gameId: GameId | undefined }) {
  const lmuLiveContext = useTelemetryStore((state) => state.lmuLiveContext);
  if (gameId === "iracing") return <IRacingLiveWaiting />;
  return <>
    <NoDataView />
    {gameId === "lmu" && <LmuLiveOpponents context={lmuLiveContext} />}
  </>;
}

function FirstScreen({ view }: { view: LiveTelemetryView }) {
  const sectors = useTelemetryStore((state) => state.sectors);
  const pit = useTelemetryStore((state) => state.pit);
  return (
    <div data-live-dashboard-layout className="live-grid">
      <DeltaCard view={view} sectors={sectors} />
      <div data-area="pit"><PitCallCard view={view} pit={pit} /></div>
      <SectorsCard sectors={sectors} />
      <InputsCard view={view} />
      <div data-area="timeline"><RaceTimelineCard view={view} pit={pit} /></div>
      <LapsCard />
    </div>
  );
}

function MoreCards({ view }: { view: LiveTelemetryView }) {
  const sectors = useTelemetryStore((state) => state.sectors);
  const pit = useTelemetryStore((state) => state.pit);
  const game = liveGameCards(view);
  const pace = <PaceCard view={view} sectors={sectors} />;
  // Without cards of its own in the right column, the game's lap times balance the two columns.
  return (
    <div data-testid="live-more" className="grid grid-cols-1 gap-3.5">
      <StrategyDetails view={view} pit={pit} left={game.right ? <>{pace}{game.left}</> : game.left} right={game.right ?? pace} />
      {game.wide}
    </div>
  );
}

/** `gameId` pins the page to one game; without it the page follows the game that sends data. */
export function LivePage({ gameId: routeGameId }: { gameId?: GameId }) {
  const gameId = useLiveGame(routeGameId);
  const view = useLiveView(gameId);
  const pit = useTelemetryStore((state) => state.pit);
  const hasRadio = useFeatureFlag("liveSpotterEngineer");
  return (
    <div className="live-page">
      <div className={view ? "live-first" : "contents"}>
        <header className="flex min-h-[38px] shrink-0 flex-wrap items-center gap-x-6 gap-y-2">
          {view && <LiveHeading view={view} />}
          <div className="flex max-w-full flex-wrap items-center gap-2 @min-[768px]/workspace:ml-auto">
            {view && <RacePlanControls view={view} pit={pit} />}
            {import.meta.env.DEV && view && liveDashboardForGame(view.simulator) === "forza" && <DemoToggle />}
            {hasRadio && <RadioDock inline />}
          </div>
        </header>
        {view ? <FirstScreen view={view} /> : <Waiting gameId={gameId} />}
      </div>
      {view && <LivePracticeReferences gameId={view.simulator} />}
      {view && <MoreCards view={view} />}
    </div>
  );
}
