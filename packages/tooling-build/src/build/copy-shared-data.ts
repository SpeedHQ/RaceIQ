import { ROOT_DIR } from "../root";
import { KNOWN_GAME_IDS } from "@raceiq/shared/games/ids";
/**
 * Copies packages/shared/data CSV/JSON/SVG contents directly into dist/data and preserves
 * other shared umbrella names beneath dist/data. Used by production builds so
 * compiled code sees the same logical data roots as source code.
 *
 * Also copies packages/backend-core/runtime/platform/credstore.ps1 next to the binary (dist/credstore.ps1):
 * packages/backend-core/runtime/platform/keystore.ts resolves it relative to process.execPath when compiled,
 * and it can't be embedded in the binary because PowerShell needs a real file
 * on disk for `-File`. This script is the one choke point every build path
 * (packages/tooling-build/src/build/build.ts) runs through.
 */
import { cpSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import path from "node:path";

const ROOT = ROOT_DIR;
const DIST = path.resolve(ROOT, "dist", "data");

let count = 0;

function copyFile(src: string, dest: string) {
  mkdirSync(path.dirname(dest), { recursive: true });
  cpSync(src, dest);
  count++;
}

function copyDir(srcDir: string, destDir: string, filter?: (name: string) => boolean) {
  try {
    const entries = readdirSync(srcDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) {
        copyDir(path.join(srcDir, entry.name), path.join(destDir, entry.name), filter);
      } else if (!filter || filter(entry.name)) {
        copyFile(path.join(srcDir, entry.name), path.join(destDir, entry.name));
      }
    }
  } catch {}
}

// Static data umbrella is the compiled data root; other shared umbrellas keep
// their names so game catalogs and generated telemetry remain addressable.
const sharedDir = path.join(ROOT, "packages", "shared");
copyDir(path.join(sharedDir, "data"), DIST, (name) => /\.(?:csv|json|svg)$/.test(name));
for (const entry of readdirSync(sharedDir, { withFileTypes: true })) {
  if (!entry.isDirectory() || entry.name === "data") continue;
  copyDir(
    path.join(sharedDir, entry.name),
    path.join(DIST, entry.name),
    (name) => /\.(?:csv|json|svg)$/.test(name),
  );
}

// Setup ranges and game files share the original compiled game-ID layout.
for (const gameId of KNOWN_GAME_IDS) {
  const gameDist = path.join(DIST, "games", gameId);
  copyDir(
    path.join(ROOT, "packages", `game-${gameId}-metadata`, "src"),
    gameDist,
    (name) => /\.(?:csv|json|svg)$/.test(name),
  );
  const catalog = path.join(ROOT, "packages", `game-${gameId}-metadata`, "assets", "catalog");
  if (!existsSync(catalog)) throw new Error(`The car and track data of ${gameId} is missing. Run: bun run assets:pull`);
  cpSync(catalog, path.join(gameDist, "catalog"), { recursive: true });
  const assets = path.join(ROOT, "packages", `game-${gameId}`, "assets");
  if (!existsSync(assets)) continue;
  for (const asset of readdirSync(assets, { withFileTypes: true })) {
    if (asset.name === "public") continue; // Vite owns URL-addressed client assets.
    const src = path.join(assets, asset.name);
    const dest = path.join(gameDist, asset.name);
    mkdirSync(path.dirname(dest), { recursive: true });
    cpSync(src, dest, { recursive: true });
  }
}

console.log(`Copied ${count} data files → ${DIST}`);

// Credential-store PowerShell helper — must sit next to the compiled binary
const credSrc = path.join(ROOT, "packages", "backend-core", "runtime", "platform", "credstore.ps1");
const credDst = path.resolve(ROOT, "dist", "credstore.ps1");
mkdirSync(path.dirname(credDst), { recursive: true });
cpSync(credSrc, credDst);
console.log(`Copied credstore.ps1 → ${credDst}`);
