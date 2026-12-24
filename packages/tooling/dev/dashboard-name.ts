import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";

export function dashboardName(): string {
  const [gitDir, commonDir] = execFileSync("git", ["rev-parse", "--absolute-git-dir", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8" }).trim().split(/\r?\n/);
  if (gitDir === commonDir) return "raceiq";
  const worktreeId = createHash("sha256").update(realpathSync(process.cwd())).digest("hex").slice(0, 16);
  return `raceiq-${worktreeId}`;
}
