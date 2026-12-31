import type { GameId } from "@raceiq/shared/games/ids";
import { FIXTURES } from "./fixture-paths";

export const SEED_MARKER = "raceiq-demo-seed-v1";
export const PROFILE_NAME = "RaceIQ Demo Driver";
export const DEFAULT_GAMES: GameId[] = ["fm-2023", "f1-2025", "acc", "ac-evo", "iracing", "ams2", "lmu"];

export type SeedOptions = {
  clean: boolean;
  /** False under `--no-cache`: import the fixtures even when a snapshot of this seed is cached. */
  cache: boolean;
  reset: boolean;
  force: boolean;
  legacyRecordings: boolean;
  games: GameId[];
  fixtures?: string[];
  excludedFixtures: string[];
  playwright: boolean;
};

function parseGames(value: string | undefined): GameId[] {
  let requestedGames: string[] = DEFAULT_GAMES;
  if (value) requestedGames = value.split(",");
  const games = requestedGames.filter((game): game is GameId => DEFAULT_GAMES.includes(game as GameId));

  if (games.length === 0) {
    throw new Error(`--games must include at least one of ${DEFAULT_GAMES.join(",")}`);
  }

  return games;
}

function parseFixtures(value: string | undefined, games: GameId[]): string[] | undefined {
  if (value === undefined) return undefined;

  if (games.length !== 1 || !value) {
    throw new Error("--fixtures requires one --games value and comma-separated recording paths");
  }

  return value.split(",");
}

function parseExcludedFixtures(fixtures: string[]): string[] {
  const knownFixtures = Object.values(FIXTURES).flat();

  if (fixtures.some((fixture) => !fixture || !knownFixtures.includes(fixture))) {
    throw new Error("--exclude-fixture requires a known seed fixture path");
  }

  return fixtures;
}

export function parseOptions(argv = process.argv): SeedOptions {
  let clean = false;
  let cache = true;
  let reset = false;
  let force = false;
  let legacyRecordings = false;
  let playwright = false;
  let inlineGames: string | undefined;
  let separateGames: string | undefined;
  let fixturePaths: string | undefined;
  const excludedPaths: string[] = [];

  for (const [index, argument] of argv.entries()) {
    const equalsIndex = argument.indexOf("=");
    let option = argument;
    let value = "";
    if (equalsIndex !== -1) {
      option = argument.slice(0, equalsIndex + 1);
      value = argument.slice(equalsIndex + 1);
    }

    switch (option) {
      case "--playwright":
        playwright = true;
        break;
      case "--no-cache":
        cache = false;
        break;
      case "--clean":
        clean = true;
        break;
      case "--reset":
        reset = true;
        break;
      case "--force":
        force = true;
        break;
      case "--legacy-recordings":
        legacyRecordings = true;
        break;
      case "--games":
        separateGames ??= argv[index + 1];
        break;
      case "--games=":
        inlineGames ??= value;
        break;
      case "--fixtures=":
        fixturePaths ??= value;
        break;
      case "--exclude-fixture=":
        excludedPaths.push(value);
        break;
      default:
        if (index >= 2 && option.startsWith("--")) throw new Error(`Unknown seed option: ${argument}`);
    }
  }

  const games = parseGames(inlineGames ?? separateGames);
  const fixtures = parseFixtures(fixturePaths, games);
  const excludedFixtures = parseExcludedFixtures(excludedPaths);

  return { clean, cache, reset, force, legacyRecordings, games, fixtures, excludedFixtures, playwright };
}
