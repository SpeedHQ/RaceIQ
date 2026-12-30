import { execFileSync } from "node:child_process";
import { NEUTRAL_GREYS, HERE, OUT, PROJECT, redline } from "./cut.mjs";

const run = (command, args, cwd = PROJECT) => execFileSync(command, args, { cwd, stdio: "inherit", shell: command === "npx" && process.platform === "win32" });
const song = redline ? ["rl"] : [];

run(process.execPath, [`${HERE}/build.mjs`, "clips", ...song], HERE);
run(process.execPath, [`${HERE}/mix.mjs`, ...song], HERE);
run("npx", ["--yes", "hyperframes@0.10.70", "render", "--quality", "draft", "--output", "rough.mp4"]);
run("ffmpeg", ["-v", "error", "-y", "-i", "rough.mp4", "-vf", NEUTRAL_GREYS, "-c:v", "libsvtav1", "-preset", "7", "-pix_fmt", "yuv420p10le", "-b:v", "760k", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", `${OUT}/raceiq-rough${redline ? "-redline" : ""}-discord.mp4`]);
