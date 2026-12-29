import type { GameId } from "@raceiq/shared/games/ids";

export interface PromptLap {
  id?: number;
  lapNumber: number;
  lapTime: number;
  isValid: boolean;
  carId: string;
  trackId: string;
  gameId?: GameId;
}
