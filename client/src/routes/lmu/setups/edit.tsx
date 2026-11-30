import { createFileRoute } from "@tanstack/react-router";
import { LmuSetupEditor } from "@/components/lmu/setups/LmuSetupEditor";

function LmuSetupEditPage() {
  const { path } = Route.useSearch();
  return (
    <div className="flex-1 overflow-auto">
      <LmuSetupEditor path={path} />
    </div>
  );
}

export const Route = createFileRoute("/lmu/setups/edit")({
  validateSearch: (search: Record<string, unknown>): { path?: string } => ({
    ...(typeof search.path === "string" ? { path: search.path } : {}),
  }),
  component: LmuSetupEditPage,
});
