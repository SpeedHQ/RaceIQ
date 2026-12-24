import { createFileRoute } from "@tanstack/react-router";
import { GameHomePage } from "@/components/home/GameHomePage";

export const Route = createFileRoute("/ams2/")({
  component: () => <GameHomePage gameId="ams2" />,
});
