import { createFileRoute, Outlet } from "@tanstack/react-router";
import { useEffect } from "react";
import { useGameStore } from "@raceiq/client-platform/stores/game";

function RaceRoomLayout() {
  const setGameId = useGameStore(state => state.setGameId);
  useEffect(() => {
    setGameId("raceroom");
    return () => setGameId(null);
  }, [setGameId]);
  return <Outlet />;
}

export const Route = createFileRoute("/raceroom")({ component: RaceRoomLayout });
