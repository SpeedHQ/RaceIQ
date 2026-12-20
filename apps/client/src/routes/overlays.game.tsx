import { createFileRoute } from "@tanstack/react-router";
import { GameOverlayPage } from "@raceiq/overlays/ui";

export const Route = createFileRoute("/overlays/game")({ component: GameOverlayPage });
