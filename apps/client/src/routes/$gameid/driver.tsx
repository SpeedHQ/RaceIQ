import { createFileRoute } from "@tanstack/react-router";
import { DriverProfilePage } from "../../components/driver/DriverProfilePage";
import { validateDriverSearch } from "../../components/driver/driver-search";
import { gameIdForRoutePrefix, supportsGameFeature } from "@raceiq/client-platform/routes/game-routes";

export const Route = createFileRoute("/$gameid/driver")({
  validateSearch: validateDriverSearch,
  beforeLoad: ({ params }) => {
    if (!gameIdForRoutePrefix(params.gameid) || !supportsGameFeature(params.gameid, "driver")) {
      throw new Error(`Unsupported driver route: ${params.gameid}`);
    }
  },
  component: DriverProfilePage,
});
