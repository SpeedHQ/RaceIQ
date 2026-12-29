import { cpSync, createReadStream, statSync } from "node:fs";
import path from "node:path";
import { CAR_IMAGE_GAMES, carImageOwner } from "@raceiq/shared/games/car-image-owner";
import type { Plugin, ResolvedConfig } from "vite";

const REPOSITORY_ROOT = path.resolve(import.meta.dirname, "../..");
function publicRoot(gameId: string): string {
  return path.resolve(REPOSITORY_ROOT, "packages", `game-${gameId}`, "assets", "public");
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
        const owner = carImageOwner(pathname);
        if (!owner) return next();
        const root = publicRoot(owner);
        const file = path.resolve(root, pathname.slice(1));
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
        response.setHeader("content-type", file.endsWith(".webp") ? "image/webp" : file.endsWith(".png") ? "image/png" : "image/jpeg");
        createReadStream(file).pipe(response);
      });
    },
    configResolved(resolved) {
      config = resolved;
    },
    writeBundle(outputOptions) {
      const outDir = path.resolve(config.root, outputOptions.dir ?? config.build.outDir);
      for (const gameId of CAR_IMAGE_GAMES) {
        const source = publicRoot(gameId);
        if (statSync(source, { throwIfNoEntry: false })?.isDirectory()) cpSync(source, outDir, { recursive: true });
      }
    },
  };
}
