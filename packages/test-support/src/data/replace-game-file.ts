import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** Writes a file below `packages/game-<gameId>/assets`. Pulled files are hardlinks into a cache that every worktree shares, so the link is removed instead of written through. */
export function replaceGameFile(path: string, content: string | Uint8Array): void {
  mkdirSync(dirname(path), { recursive: true });
  rmSync(path, { force: true });
  writeFileSync(path, content);
}
