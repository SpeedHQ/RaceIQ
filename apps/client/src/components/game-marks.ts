import type { GameId } from "@raceiq/shared/games/ids";

export const GAME_MARKS: Readonly<Partial<Record<GameId, string>>> = {
  "fm-2023": "/forza-mark.svg",
  "f1-2025": "/f1-logo.svg",
  acc: "/acc-mark.svg",
  "ac-evo": "/acevo-mark.svg",
  iracing: "/iracing-mark.svg",
  lmu: "/lmu-logo.svg",
  ams2: "/ams2-mark.png",
  raceroom: "/raceroom-mark.png",
};
