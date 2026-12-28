import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import type { GameId } from "@raceiq/shared/games/ids";
import { getGame } from "@raceiq/shared/games/registry";
import * as m from "@raceiq/client-platform/messages";
import { useDriverCorners } from "../../hooks/driver-corners";
import { useDriverProfile, useDriverProfileBackfill, useDriverProfileOverview } from "../../hooks/driver-profile";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { getGameRoute, useRequiredGameId } from "@raceiq/client-platform/stores/game";
import { Button } from "@raceiq/client-ui/button";
import { DriverProfileView } from "./DriverProfileView";
import { formatNumber } from "./format";
import { useDriverProfileAi } from "./useDriverProfileAi";

/**
 * Driver profile data is deliberately global within selected game. The server
 * owns lap selection and returns deterministic overview data before any AI run.
 */
export function DriverProfilePage() {
  const gameId = useRequiredGameId();
  return <GameDriverProfile key={gameId} gameId={gameId} />;
}

function GameDriverProfile({ gameId }: { gameId: GameId }) {
  const gameRoute = getGameRoute(gameId);
  const navigate = useNavigate();
  const units = useUnits(gameId);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const overviewQuery = useDriverProfileOverview({ gameId });
  const profileQuery = useDriverProfile({ gameId, enabled: detailsOpen });
  const corners = useDriverCorners(gameId, detailsOpen);
  const backfill = useDriverProfileBackfill(gameId);

  const overview = overviewQuery.data ?? null;
  const { runs, runPending, canRefresh, refresh, ai } = useDriverProfileAi(gameId, Boolean(overview && overview.pace.current.paceLaps > 0));

  return (
    <div className="mx-auto max-w-6xl px-4 py-6">
      <header className="mb-5 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-app-title font-semibold text-app-text">{m.driver_profile_title()}</h1>
          <p className="text-app-subtext text-app-text-muted">{m.driver_profile_subtitle()}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" onClick={() => void navigate({ to: `${gameRoute}/sessions` })}>
            {m.driver_all_game_laps({ gameName: getGame(gameId).displayName })}
          </Button>
          <Button
            type="button"
            className="rounded-md bg-app-accent px-3 py-2 text-app-label font-medium text-app-on-filled hover:bg-app-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
            onClick={refresh}
            disabled={!canRefresh}
          >
            {runPending ? m.driver_refreshing_ellipsis() : m.driver_refresh_ai_summary()}
          </Button>
        </div>
      </header>
      <DriverProfileView
        overview={overview}
        overviewFailed={overviewQuery.isError}
        onRetryOverview={() => void overviewQuery.refetch()}
        formatDistance={(meters) => `${formatNumber(units.distance(meters))} ${units.distanceLabel}`}
        backfill={{
          running: backfill.isPending,
          processed: backfill.processed,
          failed: backfill.isError,
          onStart: () => overview && backfill.mutate({ since: overview.windows.previous.from }),
        }}
        ai={ai}
        details={{
          open: detailsOpen,
          onOpenChange: setDetailsOpen,
          fingerprint: profileQuery.data?.fingerprint ?? null,
          failed: profileQuery.isError,
          onRetry: () => void profileQuery.refetch(),
          corners,
          runHistory: runs,
        }}
      />
    </div>
  );
}
