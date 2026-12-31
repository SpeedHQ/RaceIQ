import { createFileRoute, Navigate } from "@tanstack/react-router";
import { Leaderboard } from "@raceiq/tracks-catalogue/ui";
import { gameIdForRoutePrefix, supportsGameFeature } from "@raceiq/client-platform/routes/game-routes";

function LeaderboardRoute() {
  const { gameid } = Route.useParams();
  const gameId = gameIdForRoutePrefix(gameid);
  if (!gameId || !supportsGameFeature(gameid, "leaderboard")) return <Navigate to="/$gameid" params={{ gameid }} />;
  return (
    <div className="px-7 pt-6 pb-[14px] @max-[585px]/workspace:px-4">
      <Leaderboard key={gameId} gameId={gameId} />
    </div>
  );
}

export const Route = createFileRoute("/$gameid/leaderboard")({
  component: LeaderboardRoute,
});
