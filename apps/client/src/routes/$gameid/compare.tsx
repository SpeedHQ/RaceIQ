import { createFileRoute, useSearch } from "@tanstack/react-router";
import { LapComparison } from "../../components/comparison/LapComparison";
import { validateCompareSearch } from "@raceiq/client-platform/routes/game-routes";

export const Route = createFileRoute("/$gameid/compare")({
  component: ComparePage,
  validateSearch: validateCompareSearch,
});

function ComparePage() {
  const search = useSearch({ from: "/$gameid/compare" });
  return <LapComparison initialSearch={search} />;
}
