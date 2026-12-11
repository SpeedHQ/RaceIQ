import { createFileRoute } from "@tanstack/react-router";
import { ModelComparison } from "../../components/dev/ModelComparison";

export const Route = createFileRoute("/dev/model")({
  component: ModelComparison,
});
