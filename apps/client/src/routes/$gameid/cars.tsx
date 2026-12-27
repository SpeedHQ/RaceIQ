import { createFileRoute } from "@tanstack/react-router";
import { CarsLogbook } from "@/components/logbook/CarsLogbook";
import { useRequiredGameId } from "@raceiq/client-platform/stores/game";

function CarsRoute() {
  const gameId = useRequiredGameId();
  return (
    <div className="px-5 pt-[18px] pb-[60px]">
      <CarsLogbook key={gameId} gameId={gameId} />
    </div>
  );
}

export const Route = createFileRoute("/$gameid/cars")({
  component: CarsRoute,
});
