import { cpSync, createReadStream, statSync } from "node:fs";
import path from "node:path";
import { GAME_IMAGE_GAMES, gameImageOwner, gameImagesPath } from "@raceiq/shared/games/game-image-owner";
import type { GameId } from "@raceiq/shared/games/ids";
import type { Plugin, ResolvedConfig } from "vite";

const CONTENT_TYPES: Partial<Record<string, string>> = { ".webp": "image/webp", ".png": "image/png", ".json": "application/json" };
const REPOSITORY_ROOT = path.resolve(import.meta.dirname, "../..");
function imagesRoot(gameId: GameId): string {
  return path.resolve(REPOSITORY_ROOT, "packages", `game-${gameId}`, "assets", "images");
}

export function gameImagesPlugin(): Plugin {
  let config: ResolvedConfig;
  return {
    name: "raceiq-game-images",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (!request.url) return next();
        let pathname: string;
        try {
          pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
        } catch {
          response.statusCode = 400;
          response.end("Bad request");
          return;
        }
        const owner = gameImageOwner(pathname);
        if (!owner) return next();
        const root = imagesRoot(owner);
        const file = path.resolve(root, pathname.slice(gameImagesPath(owner).length));
        if (!file.startsWith(`${root}${path.sep}`)) {
          response.statusCode = 404;
          response.end("Not found");
          return;
        }
        try {
          if (!statSync(file).isFile()) return next();
        } catch {
          return next();
        }
        response.statusCode = 200;
        response.setHeader("content-type", CONTENT_TYPES[path.extname(file)] ?? "image/jpeg");
        createReadStream(file).pipe(response);
      });
    },
    configResolved(resolved) {
      config = resolved;
    },
    writeBundle(outputOptions) {
      const outDir = path.resolve(config.root, outputOptions.dir ?? config.build.outDir);
      for (const gameId of GAME_IMAGE_GAMES) {
        const source = imagesRoot(gameId);
        if (statSync(source, { throwIfNoEntry: false })?.isDirectory()) cpSync(source, path.join(outDir, gameImagesPath(gameId)), { recursive: true });
      }
    },
  };
}
