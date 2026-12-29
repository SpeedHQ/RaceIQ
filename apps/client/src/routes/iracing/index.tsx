import { createFileRoute } from "@tanstack/react-router";
import { GameHomePage } from "@/components/home/GameHomePage";

export const Route = createFileRoute("/iracing/")({
  component: () => <GameHomePage gameId="iracing" />,
});
