import { createFileRoute } from "@tanstack/react-router";
import { GameHomePage } from "@/components/home/GameHomePage";

export const Route = createFileRoute("/ac-evo/")({
  component: () => <GameHomePage gameId="ac-evo" />,
});
