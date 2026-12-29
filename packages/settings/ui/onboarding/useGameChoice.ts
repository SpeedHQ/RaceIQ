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
  const hasSavedChoice = displaySettings.onboardingComplete || hidden.length > 0;
  const games = adapters.map(({ id, displayName }, index) => {
    const detected = installs[index]?.data?.detected ?? false;
    return { id, name: displayName, detected, chosen: picked[id] ?? (hasSavedChoice ? !hidden.includes(id) : detected) };
  });

  const save = async () => {
    const listed = new Set<string>(games.map(({ id }) => id));
    try {
      await saveSettings.mutateAsync({ hiddenGames: [...hidden.filter((id) => !listed.has(id)), ...games.filter(({ chosen }) => !chosen).map(({ id }) => id)] });
    } catch {
      return false;
    }
    // Choosing every game saves an empty list, which alone looks like no choice yet.
    setPicked(Object.fromEntries(games.map(({ id, chosen }) => [id, chosen])));
    return true;
  };

  return {
    games,
    setChosen: (gameId, chosen) => setPicked((current) => ({ ...current, [gameId]: chosen })),
    saving: saveSettings.isPending,
    saveFailed: saveSettings.isError,
    save,
  };
}
