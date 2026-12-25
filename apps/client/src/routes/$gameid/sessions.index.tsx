import { createFileRoute } from "@tanstack/react-router";
import { SessionsPage } from "@raceiq/sessions-page/ui";
import { validateSessionsSearch } from "@raceiq/sessions-page/contracts";
import { AcEvoSetupImport } from "../../components/import/AcEvoSetupImport";

export const Route = createFileRoute("/$gameid/sessions/")({
  component: () => <SessionsPage SetupImport={AcEvoSetupImport} />,
  validateSearch: validateSessionsSearch,
});
