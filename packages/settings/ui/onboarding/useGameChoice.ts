import { useState } from "react";
import { useQueries } from "@tanstack/react-query";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import type { GameId } from "@raceiq/shared/games/ids";
import { getAllGames } from "@raceiq/shared/games/registry";
import { gameInstallQuery } from "../game-install";

export interface GameChoice {
  games: { id: GameId; name: string; detected: boolean; chosen: boolean }[];
  setChosen: (gameId: GameId, chosen: boolean) => void;
  saving: boolean;
  /** Installed games are still being looked up, and that answer would pick games. */
  detecting: boolean;
  saveFailed: boolean;
}

/** The games picked in setup. Until the driver or an earlier choice says otherwise, installed games are picked. */
export function useGameChoice(active: boolean): GameChoice & { save: () => Promise<boolean> } {
  const { displaySettings } = useSettings({ enabled: active });
  const saveSettings = useSaveSettings();
  const [picked, setPicked] = useState<Partial<Record<GameId, boolean>>>({});
  const adapters = getAllGames();
  const installs = useQueries({ queries: adapters.map(({ id }) => ({ ...gameInstallQuery(id), enabled: active })) });
  const hidden = displaySettings.hiddenGames ?? [];
  const hasSavedChoice = displaySettings.onboardingComplete || displaySettings.gamesChosen || hidden.length > 0;
  const games = adapters.map(({ id, displayName }, index) => {
    const detected = installs[index]?.data?.detected ?? false;
    return { id, name: displayName, detected, chosen: picked[id] ?? (hasSavedChoice ? !hidden.includes(id) : detected) };
  });

  const save = async () => {
    const listed = new Set<string>(games.map(({ id }) => id));
    try {
      await saveSettings.mutateAsync({ gamesChosen: true, hiddenGames: [...hidden.filter((id) => !listed.has(id)), ...games.filter(({ chosen }) => !chosen).map(({ id }) => id)] });
    } catch {
      return false;
    }
    return true;
  };

  return {
    games,
    setChosen: (gameId, chosen) => setPicked((current) => ({ ...current, [gameId]: chosen })),
    saving: saveSettings.isPending,
    detecting: !hasSavedChoice && installs.some(({ isLoading }) => isLoading),
    saveFailed: saveSettings.isError,
    save,
  };
}
