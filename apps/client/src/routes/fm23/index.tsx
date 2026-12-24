import { createFileRoute } from "@tanstack/react-router";
import { GameHomePage } from "@/components/home/GameHomePage";

export const Route = createFileRoute("/fm23/")({
  component: () => <GameHomePage gameId="fm-2023" />,
});
