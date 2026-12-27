import { createFileRoute } from "@tanstack/react-router";
import { LmuSetupGuidePage } from "@raceiq/setups/ui";

function LmuGuidePage() {
  const { parameter } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <div className="flex-1 overflow-auto">
      <LmuSetupGuidePage parameterId={parameter} onParameterChange={(next) => void navigate({ search: { parameter: next }, replace: true })} />
    </div>
  );
}

export const Route = createFileRoute("/lmu/setups/guides/")({
  validateSearch: (search: Record<string, unknown>): { parameter?: string } => (typeof search.parameter === "string" && search.parameter ? { parameter: search.parameter } : {}),
  component: LmuGuidePage,
});
