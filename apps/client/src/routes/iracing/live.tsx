import { createFileRoute } from "@tanstack/react-router";
import { LivePage } from "@/components/live/LivePage";

export const Route = createFileRoute("/iracing/live")({
  component: () => <LivePage gameId="iracing" />,
});
