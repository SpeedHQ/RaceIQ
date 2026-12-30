import { createFileRoute } from "@tanstack/react-router";
import { CarsLogbook } from "@/components/logbook/CarsLogbook";
import { useRequiredGameId } from "@raceiq/client-platform/stores/game";

function CarsRoute() {
  const gameId = useRequiredGameId();
  return (
    <div className="px-7 pt-6 pb-[14px] @max-[585px]/workspace:px-4">
      <CarsLogbook key={gameId} gameId={gameId} />
    </div>
  );
}

export const Route = createFileRoute("/$gameid/cars")({
  component: CarsRoute,
});
