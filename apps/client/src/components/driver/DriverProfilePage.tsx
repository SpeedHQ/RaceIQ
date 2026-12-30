import { useState } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import type { GameId } from "@raceiq/shared/games/ids";
import { getGame } from "@raceiq/shared/games/registry";
import type { DriverProfileOverview, DriverTraitId } from "@raceiq/shared/racing/driver-profile/overview";
import { useDriverCorners } from "../../hooks/driver-corners";
import { useDriverProfile, useDriverProfileBackfill, useDriverProfileOverview } from "../../hooks/driver-profile";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { getGameRoute, useRequiredGameId } from "@raceiq/client-platform/stores/game";
import { DriverProfileView } from "./DriverProfileView";
import { validateDriverSearch } from "./driver-search";
import { formatNumber } from "./format";
import { useDriverProfileAi } from "./useDriverProfileAi";

const FIRST_WITHOUT_NEXT: DriverTraitId = "braking";

/**
 * Driver profile data is deliberately global within selected game. The server
 * owns lap selection and returns deterministic overview data before any AI run.
 */
export function DriverProfilePage() {
  const gameId = useRequiredGameId();
  return <GameDriverProfile key={gameId} gameId={gameId} />;
}

function useChosenTrait(overview: DriverProfileOverview | null, addressed: DriverTraitId | undefined): DriverTraitId | null {
  const [openedOn, setOpenedOn] = useState<DriverTraitId | null>(null);
  // Newly analysed laps can change Next; the page being read stays open.
  if (overview && openedOn === null) setOpenedOn(overview.next ?? FIRST_WITHOUT_NEXT);
  return overview && (addressed ?? openedOn);
}

function GameDriverProfile({ gameId }: { gameId: GameId }) {
  const gameRoute = getGameRoute(gameId);
  const navigate = useNavigate();
  const { trait: addressed } = validateDriverSearch(useSearch({ strict: false }) as Record<string, unknown>);
  const units = useUnits(gameId);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const overviewQuery = useDriverProfileOverview({ gameId });
  const profileQuery = useDriverProfile({ gameId, enabled: detailsOpen });
  const corners = useDriverCorners(gameId, detailsOpen);
  const backfill = useDriverProfileBackfill(gameId);

  const overview = overviewQuery.data ?? null;
  const chosen = useChosenTrait(overview, addressed);
  const { runs, ai } = useDriverProfileAi(gameId, Boolean(overview && overview.pace.current.paceLaps > 0));

  return (
    <DriverProfileView
      gameName={getGame(gameId).displayName}
      gameRoute={gameRoute}
      overview={overview}
      overviewFailed={overviewQuery.isError}
      onRetryOverview={() => void overviewQuery.refetch()}
      chosen={chosen}
      onChoose={(trait) => void navigate({ to: "/$gameid/driver", params: { gameid: gameRoute.slice(1) }, search: { trait }, replace: true, resetScroll: false })}
      onOpenLaps={() => void navigate({ to: `${gameRoute}/sessions` })}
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
  );
}
