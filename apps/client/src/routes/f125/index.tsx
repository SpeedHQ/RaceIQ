import { createFileRoute } from "@tanstack/react-router";
import { GameHomePage } from "@/components/home/GameHomePage";

export const Route = createFileRoute("/f125/")({
  component: () => <GameHomePage gameId="f1-2025" />,
});
