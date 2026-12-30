import { type CompareSearch, compareTrackSearch } from "@raceiq/client-platform/routes/game-routes";
import type { GameId } from "@raceiq/shared/games/ids";
import { getGame } from "@raceiq/shared/games/registry";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useCallback, useRef } from "react";
import type { CompareSelection } from "../compare-selection";
import type { LapPair } from "./start-laps";

const pairSearch = (trackId: string | null, { base, target }: LapPair): CompareSearch => ({
  ...compareTrackSearch(trackId), carA: base?.carId, carB: target?.carId, lapA: base?.id, lapB: target?.id,
});

/** An open comparison stays open while the page itself swaps a car or lap. Links without two laps lead to the start. */
function useIsPicking(search: CompareSearch, { linked, linkedKey, writtenKeyRef, referenceMode }: CompareSelection): boolean {
  const openedRef = useRef(false);
  if (search.pick === 1) openedRef.current = false;
  else if (linked.lapA !== null && linked.lapB !== null) openedRef.current = true;
  else if (writtenKeyRef.current !== linkedKey) openedRef.current = false;
  return referenceMode === "player" && !openedRef.current;
}

/** Picking a pair of laps, opening it, and going back to where the comparison was opened from. The URL holds the picks. */
export function usePairPicking(search: CompareSearch, selection: CompareSelection, gameId: GameId | null) {
  const navigate = useNavigate();
  const { history } = useRouter();
  const { view } = search;
  const { selectedTrack } = selection;
  const pair: LapPair = { base: selection.lapA, target: selection.lapB };
  const picking = useIsPicking(search, selection);
  const openedAtRef = useRef<number | null>(null);
  if (picking) openedAtRef.current = null;
  else openedAtRef.current = Math.min(openedAtRef.current ?? Number.POSITIVE_INFINITY, history.location.state.__TSR_index);

  const toStart = useCallback((trackId: string | null, pair: LapPair, replace: boolean) => {
    if (!gameId) return;
    void navigate({
      to: "/$gameid/compare",
      params: { gameid: getGame(gameId).routePrefix },
      search: { ...pairSearch(trackId, pair), view, pick: 1 },
      replace,
      resetScroll: false,
    });
  }, [navigate, gameId, view]);

  const changePair = useCallback((pair: LapPair, trackId: string) => toStart(trackId, pair, true), [toStart]);
  const changeTrack = useCallback((trackId: string | null) => toStart(trackId, { base: null, target: null }, picking), [toStart, picking]);
  const open = () => {
    if (!gameId) return;
    void navigate({ to: "/$gameid/compare", params: { gameid: getGame(gameId).routePrefix }, search: { ...pairSearch(selectedTrack, pair), view } });
  };
  const back = () => {
    const steps = (openedAtRef.current ?? 0) - 1 - history.location.state.__TSR_index;
    if (openedAtRef.current && steps < 0) history.go(steps);
    else toStart(selectedTrack, pair, false);
  };
  return { picking, changePair, changeTrack, open, back };
}
