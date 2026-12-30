import { createFileRoute } from "@tanstack/react-router";
import { StintSummaryTable } from "@raceiq/race-strategy/ui";
import { SessionsPage } from "@raceiq/sessions-page/ui";
import { validateSessionsSearch } from "@raceiq/sessions-page/contracts";
import { AcEvoSetupImport } from "../../components/import/AcEvoSetupImport";

export const Route = createFileRoute("/$gameid/sessions/")({
  component: () => <SessionsPage SetupImport={AcEvoSetupImport} StintTable={StintSummaryTable} />,
  validateSearch: validateSessionsSearch,
});
