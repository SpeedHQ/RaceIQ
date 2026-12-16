import { createFileRoute } from "@tanstack/react-router";
import { GameOverlayPage } from "@/components/streaming/GameOverlayPage";

export const Route = createFileRoute("/overlays/game")({ component: GameOverlayPage });
