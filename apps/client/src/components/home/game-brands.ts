import type { GameId } from "@raceiq/shared/games/ids";

interface GameBrand {
  gameId: GameId;
  route: "/fm23" | "/f125" | "/acc" | "/ac-evo" | "/iracing" | "/lmu" | "/ams2" | "/raceroom";
  name: string;
  logo: string;
}

export const GAME_BRANDS: readonly GameBrand[] = [
  { gameId: "fm-2023", route: "/fm23", name: "Forza Motorsport", logo: "/forza-logo.svg" },
  { gameId: "f1-2025", route: "/f125", name: "F1 25", logo: "/f1-logo.svg" },
  { gameId: "acc", route: "/acc", name: "Assetto Corsa Competizione", logo: "/acc-logo.svg" },
  { gameId: "ac-evo", route: "/ac-evo", name: "Assetto Corsa Evo", logo: "/acevo-logo.svg" },
  { gameId: "iracing", route: "/iracing", name: "iRacing", logo: "/iracing-logo.svg" },
  { gameId: "lmu", route: "/lmu", name: "Le Mans Ultimate", logo: "/lmu-logo.svg" },
  { gameId: "ams2", route: "/ams2", name: "Automobilista 2", logo: "/ams2-logo.svg" },
  { gameId: "raceroom", route: "/raceroom", name: "RaceRoom Racing Experience", logo: "/raceroom-logo.svg" },
];

export function gameBrand(gameId: GameId): GameBrand {
  return GAME_BRANDS.find((brand) => brand.gameId === gameId)!;
}
