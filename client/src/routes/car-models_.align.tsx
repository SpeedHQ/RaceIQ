import { createFileRoute, useRouter } from "@tanstack/react-router";
import { getAllGames, tryGetGame } from "@raceiq/shared/games/registry";
import { LibraryAlignment } from "@raceiq/car-models/alignment";
import "../car-model-alignment.css";
import { SearchSelect } from "@/components/ui/SearchSelect";
import { useQueries } from "@tanstack/react-query";
import type { GameId } from "@raceiq/shared/games/ids";
import { carCatalogQuery, useCarsForGame } from "@/hooks/catalog-queries";
import { resolveCarModelSelection } from "@/components/wireframe/resolve-car-model";
import { DEFAULT_CAR, loadCarModelConfigs } from "@/data/car-models";
import { m } from "@/paraglide/messages";

type Search = { game?: string; car?: string; model?: string; replay?: boolean };
export const Route = createFileRoute("/car-models_/align")({
  validateSearch: (s: Record<string, unknown>): Search => ({
    game: typeof s.game === "string" ? s.game : undefined,
    car: s.car == null ? undefined : String(s.car),
    model: s.model == null ? undefined : String(s.model),
    replay: s.replay === true || undefined,
  }),
  component: Alignment,
});
const reference = {...DEFAULT_CAR,hasModel:false};
function useCatalogs(games:readonly {id:GameId}[]) {return useQueries({queries:games.map(g=>carCatalogQuery(g.id))});}
function Alignment() {
  const { game, car, model, replay } = Route.useSearch(),
    router = useRouter();
  return (
    <LibraryAlignment
      initialGame={game ? tryGetGame(game)?.id : undefined}
      initialCar={car}
      initialModel={model}
      games={getAllGames()}
      reference={reference}
      useCatalogs={useCatalogs}
      useCars={useCarsForGame}
      Select={SearchSelect}
      resolve={(g, c) => resolveCarModelSelection(g, String(c.id), { lmuCarClass: c.class }).model}
      loadConfigs={loadCarModelConfigs}
      m={m}
      close={() => {
        if (replay && router.history.canGoBack()) router.history.back();
        else void router.navigate({ to: "/car-models", replace: true });
      }}
    />
  );
}
