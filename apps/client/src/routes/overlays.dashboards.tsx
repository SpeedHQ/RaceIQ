import { createFileRoute } from "@tanstack/react-router";
import { DashCatalogue } from "@/components/dashes/DashCatalogue";

export const Route = createFileRoute("/overlays/dashboards")({ component: DashCatalogue });
