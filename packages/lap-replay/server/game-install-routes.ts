import { realpathSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { Hono } from "hono";
import { z } from "zod";
import { featureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import { GameIdSchema, type GameId } from "@raceiq/shared/games/ids";
import { archiveIdentity, discoversHostInstalls, evoArchiveOverride, findEvoSceneArchive, isLocalAbsolute, steamGameDirectories } from "./evo-scene-install";
import { f1CarArchive, f1GameRoots, f1TracksDirectory } from "./f1-scene-install";
import { manualGameDirectory, saveManualGameDirectory } from "./game-install-settings";

const installMarkers = {
  "fm-2023": { steam: "Forza Motorsport", files: ["ForzaMotorsport.exe", "forza_steamworks_release_final.exe", "Content/ForzaMotorsport.exe"] },
  acc: { steam: "Assetto Corsa Competizione", files: ["acc.exe", "acs2.exe", "AC2/Binaries/Win64/AC2-Win64-Shipping.exe"] },
  iracing: { steam: "iRacing", files: ["iRacingSim64DX11.exe"] },
  lmu: { steam: "Le Mans Ultimate", files: ["Le Mans Ultimate.exe"] },
  raceroom: { steam: "RaceRoom Racing Experience", files: ["RRRE.exe", "RRRE64.exe"] },
  ams2: { steam: "Automobilista 2", files: ["AMS2.exe", "AMS2AVX.exe"] },
} satisfies Record<Exclude<GameId, "ac-evo" | "f1-2025" | "gt7">, { steam: string; files: string[] }>;

const selectionSchema = z.strictObject({ directory: z.string().nullable() });
const path = "/api/replay/game-installs/:game";

function hasGameAssets(game: GameId, directory: string): boolean {
  if (game === "gt7" || !isLocalAbsolute(directory)) return false;
  if (game === "ac-evo") return archiveIdentity(join(directory, "content.kspkg")) !== undefined;
  if (game === "f1-2025") return f1TracksDirectory(directory) !== undefined || archiveIdentity(f1CarArchive(directory)) !== undefined;
  return installMarkers[game].files.some(file => archiveIdentity(join(directory, file)) !== undefined);
}

function* otherGameRoots(game: keyof typeof installMarkers) {
  yield* steamGameDirectories(installMarkers[game].steam);
  if (process.platform !== "win32" || !discoversHostInstalls) return;
  if (game === "iracing") {
    yield join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "iRacing");
    yield join(process.env.ProgramFiles ?? "C:\\Program Files", "iRacing");
  } else if (game === "fm-2023") {
    yield join(`${process.env.SystemDrive ?? "C:"}\\`, "XboxGames", "Forza Motorsport", "Content");
  }
}

function status(game: GameId) {
  if (game === "gt7") return { directory: null, source: null, detected: false } as const;
  const manual = manualGameDirectory(game);
  if (manual !== undefined) return { directory: manual, source: "manual", detected: hasGameAssets(game, manual) } as const;
  if (game === "ac-evo") {
    const archive = findEvoSceneArchive(evoArchiveOverride());
    if (archive) return { directory: normalize(dirname(archive)), source: "automatic", detected: true } as const;
  } else {
    for (const directory of game === "f1-2025" ? f1GameRoots() : otherGameRoots(game)) {
      if (hasGameAssets(game, directory)) return { directory: normalize(directory), source: "automatic", detected: true } as const;
    }
  }
  return { directory: null, source: null, detected: false } as const;
}

function validDirectory(game: GameId, directory: string): string | undefined {
  if (!isLocalAbsolute(directory)) return;
  try {
    const canonical = realpathSync(directory);
    if (hasGameAssets(game, canonical)) return canonical;
  } catch { /* The selected folder is missing or inaccessible. */ }
}

function gameInstallId(value: string): GameId | undefined {
  const game = GameIdSchema.safeParse(value);
  if (!game.success || (game.data === "gt7" && !featureFlags().gt7)) return;
  return game.data;
}

export const gameInstallRoutes = new Hono()
  .onError((_error, c) => c.json({ error: "Game installation settings unavailable" }, 503, { "Cache-Control": "no-store" }))
  .use(path, async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  })
  .get(path, c => {
    const game = gameInstallId(c.req.param("game"));
    return game ? c.json(status(game)) : c.json({ error: "Unknown game" }, 404);
  })
  .put(path, async c => {
    const game = gameInstallId(c.req.param("game"));
    if (!game) return c.json({ error: "Unknown game" }, 404);
    const selection = selectionSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!selection.success) return c.json({ code: "INVALID_DIRECTORY", error: "Expected a directory or null" }, 400);
    const requested = selection.data.directory;
    const directory = requested === null ? null : validDirectory(game, requested);
    if (directory === undefined) return c.json({ code: "INVALID_DIRECTORY", error: "Expected a local game installation folder" }, 400);
    saveManualGameDirectory(game, directory);
    return c.json(status(game));
  });
