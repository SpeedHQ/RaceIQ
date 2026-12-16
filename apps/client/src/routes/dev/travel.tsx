import { createFileRoute } from "@tanstack/react-router";
import { ReplayTravelComparison } from "../../components/dev/ReplayTravelComparison";

export const Route = createFileRoute("/dev/travel")({
  component: ReplayTravelComparison,
});
