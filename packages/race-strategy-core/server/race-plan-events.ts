import type { GameId } from "@raceiq/shared/games/ids";

type Listener = (gameId: GameId) => void;
const listeners = new Set<Listener>();

export function subscribeRacePlans(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Called only after a saved-plan or active-plan mutation commits. */
export function publishRacePlansChanged(gameId: GameId): void {
  for (const listener of listeners) listener(gameId);
}
