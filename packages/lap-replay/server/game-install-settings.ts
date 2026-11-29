import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { USER_DATA_DIR } from "@raceiq/backend-core/runtime/config/paths";
import { KNOWN_GAME_IDS, type GameId } from "@raceiq/shared/games/ids";
import { z } from "zod";

function storageKey(game: GameId) {
  if (game === "ac-evo") return "evo-scene";
  if (game === "f1-2025") return "f1-scene";
  return game;
}

const settingsPath = join(USER_DATA_DIR, "game-installs.json");
const settingsSchema = z.partialRecord(z.enum([...KNOWN_GAME_IDS, "evo-scene", "f1-scene"]), z.string());
let settings: z.infer<typeof settingsSchema> | undefined;
const revisions: Partial<Record<GameId, number>> = {};

function load() {
  if (settings) return settings;
  try {
    return settings = settingsSchema.parse(JSON.parse(readFileSync(settingsPath, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return settings = {};
  }
}

export function manualGameDirectory(game: GameId): string | undefined {
  return load()[storageKey(game)];
}

export function gameInstallRevision(game: GameId): number {
  return revisions[game] ?? 0;
}

export function saveManualGameDirectory(game: GameId, directory: string | null): void {
  const current = load();
  const key = storageKey(game);
  if ((current[key] ?? null) === directory) return;
  const next = { ...current };
  if (directory === null) delete next[key];
  else next[key] = directory;
  mkdirSync(USER_DATA_DIR, { recursive: true });
  const temporary = `${settingsPath}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(temporary, settingsPath);
  settings = next;
  revisions[game] = gameInstallRevision(game) + 1;
}
