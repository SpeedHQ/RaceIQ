import { ModelLibraryPage } from "@raceiq/car-models/page";
import { tryGetGame } from "@raceiq/shared/games/registry";
import { createFileRoute } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { loadCarModelConfigs } from "@/data/car-models";
import { useCarsForGame } from "@/hooks/catalog-queries";
import { m } from "@/paraglide/messages";

export const Route = createFileRoute("/car-models")({ component: CarModelsRoute });
function AppliedCar({ game, car }: { game: string; car: string }) {
  const adapter = tryGetGame(game),
    cars = useCarsForGame(adapter?.id ?? null);
  return (
    <>
      {adapter?.displayName ?? game}: {cars.data?.find((c) => String(c.id) === car)?.name ?? car}
    </>
  );
}
function CarModelsRoute() {
  const navigate = Route.useNavigate();
  return (
    <ModelLibraryPage
      m={m}
      loadConfigs={loadCarModelConfigs}
      carName={(game, car) => <AppliedCar game={game} car={car} />}
      alignButton={(model, disabled) => (
        <Button variant="app-outline" disabled={disabled} onClick={() => void navigate({ to: "/car-models/align", search: { model: model.id } })}>
          {m.model_align()}
        </Button>
      )}
    />
  );
}
