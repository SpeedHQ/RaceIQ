import { fileURLToPath } from "node:url";

const result = Bun.spawnSync(["bunx", "turbo", "run", "build"], {
  cwd: fileURLToPath(new URL("../..", import.meta.url)),
  stdout: "inherit",
  stderr: "inherit",
});
process.exit(result.exitCode ?? 1);
