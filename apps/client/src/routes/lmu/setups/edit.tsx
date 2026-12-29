import { createFileRoute } from "@tanstack/react-router";
import { LmuSetupEditPage } from "@raceiq/setups/ui";
import { SetupCarStage } from "../../../components/setup/SetupCarStage";

function EditLmuSetupPage() {
  const { path } = Route.useSearch();
  return (
    <div className="h-full">
      <div className="h-full min-w-0">
        <LmuSetupEditPage path={path} stage={SetupCarStage} />
      </div>
    </div>
  );
}

export const Route = createFileRoute("/lmu/setups/edit")({
  validateSearch: (search: Record<string, unknown>): { path?: string } => (typeof search.path === "string" && search.path ? { path: search.path } : {}),
  component: EditLmuSetupPage,
});
