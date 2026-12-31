import { createFileRoute } from "@tanstack/react-router";
import { GameHomePage } from "@/components/home/GameHomePage";

export const Route = createFileRoute("/raceroom/")({ component: () => <GameHomePage gameId="raceroom" /> });
