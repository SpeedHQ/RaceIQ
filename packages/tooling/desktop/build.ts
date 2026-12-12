import { fileURLToPath } from "node:url";

const platform = process.platform;
if (platform !== "darwin" && platform !== "win32") throw new Error("RaceIQ desktop targets macOS and Windows");
const root = fileURLToPath(new URL("../../..", import.meta.url));
// Windows wraps the same compiled server build the standalone release ships (`bun run build`).
const commands =
  platform === "win32"
    ? [["bun", "run", "build"], ["bun", "run", "--cwd", "apps/desktop", "tauri", "build", "--bundles", "nsis"]]
    : [["bun", "run", "build:browser"], ["bun", "run", "--cwd", "apps/desktop", "native:build"]];
for (const command of commands) {
  const child = Bun.spawn(command, { cwd: root, env: process.env, stdin: "inherit", stdout: "inherit", stderr: "inherit" });
  const code = await child.exited;
  if (code !== 0) process.exit(code);
}
