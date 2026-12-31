import type { GameId } from "@raceiq/shared/games/ids";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { getAllGames } from "@raceiq/shared/games/registry";
import { starterKindOf, type ActiveOverlayLayout, type OverlayLayoutSelection } from "../../contracts/active-layout";
import type { OverlayHostMonitor, OverlayLayoutV1 } from "../../contracts/layout";
import { starterPresetLayout, type OverlayScreenSize } from "../../contracts/overlay-starter-presets";
import type { OverlayPresetV1 } from "../../contracts/presets";
import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { useGameStore } from "@raceiq/client-platform/stores/game";
import { documentName } from "../lib/overlay-layout-copy";
import type { OverlayLayoutDocument } from "../lib/overlay-layout-document";
import { activeOverlayLayoutQuery, displayedOverlayLayoutQuery } from "./overlay-layout-queries";
import { useOverlayPresetList } from "./useOverlayPresets";

function primaryScreenSize(monitors: readonly OverlayHostMonitor[]): OverlayScreenSize {
  const primary = monitors.find((monitor) => monitor.primary) ?? monitors[0];
  if (primary) return { width: primary.width, height: primary.height };
  const ratio = window.devicePixelRatio || 1;
  return { width: Math.round(window.screen.width * ratio), height: Math.round(window.screen.height * ratio) };
}

/** The picked layout, or the active one when nothing is picked or the picked one was deleted. */
function pageDocument(active: ActiveOverlayLayout, presets: readonly OverlayPresetV1[], picked: OverlayLayoutSelection | null, starterLayout: OverlayLayoutV1 | null): OverlayLayoutDocument {
  const pickedLayout = starterLayout ?? presets.find((preset) => preset.id === picked)?.layout;
  if (picked !== null && picked !== active.selection && pickedLayout) {
    return { gameId: active.gameId, selection: picked, name: documentName(picked, presets), active: false, layout: pickedLayout };
  }
  return { ...active, name: documentName(active.selection, presets), active: true };
}

function followedGame(displayedGameId: GameId | null | undefined, selectedGameId: GameId | null): GameId | null {
  return displayedGameId ?? selectedGameId ?? getAllGames()[0]?.id ?? null;
}

function pickedStarterKind(selection: OverlayLayoutSelection | null) {
  return selection === null ? null : starterKindOf(selection);
}

function loadedDocument(active: ActiveOverlayLayout | undefined, presets: ReturnType<typeof useOverlayPresetList>, picked: OverlayLayoutSelection | null, starterLayout: OverlayLayoutV1 | null): OverlayLayoutDocument | null {
  return active && !presets.isPending ? pageDocument(active, presets.data ?? [], picked, starterLayout) : null;
}

/** The game and layout shown on the Game overlay page. It follows the displayed game until one is picked. */
export function useOverlayPageDocument(monitors: readonly OverlayHostMonitor[]) {
  const displayed = useQuery(displayedOverlayLayoutQuery);
  const selectedGameId = useGameStore((state) => state.gameId);
  const { unit } = useSettings().displaySettings;
  const [picked, setPicked] = useState<{ gameId: GameId; selection: OverlayLayoutSelection | null } | null>(null);
  const followedGameId = displayed.isPending ? null : followedGame(displayed.data?.gameId, selectedGameId);
  const gameId = picked?.gameId ?? followedGameId;
  const active = useQuery({ ...activeOverlayLayoutQuery(gameId ?? ""), enabled: gameId !== null });
  const presets = useOverlayPresetList(gameId);

  const selection = picked?.selection ?? null;
  const starterKind = pickedStarterKind(selection);
  const { width, height } = primaryScreenSize(monitors);
  const starterLayout = useMemo(
    () => gameId !== null && starterKind !== null ? starterPresetLayout(starterKind, gameId, unit, { width, height }) : null,
    [gameId, starterKind, unit, width, height],
  );

  const document = loadedDocument(active.data, presets, selection, starterLayout);
  return {
    gameId,
    document,
    activeSelection: active.data?.selection ?? null,
    presets,
    loadFailed: active.isError && !active.data,
    pick: (nextGameId: GameId, nextSelection: OverlayLayoutSelection | null) => setPicked({ gameId: nextGameId, selection: nextSelection }),
  };
}

export type OverlayPageDocument = ReturnType<typeof useOverlayPageDocument>;
