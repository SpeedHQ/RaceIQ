import { execFileSync, spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { NEUTRAL_GREYS, HERE, OUT } from "./cut.mjs";

const run = (cmd, args, cwd = OUT) => execFileSync(cmd, args, { cwd, stdio: "inherit" });
const script = (name, ...args) => run(process.execPath, [`${HERE}/${name}.mjs`, ...args], HERE);
// npx is a .cmd file on Windows, which only starts through a shell.
const hyperframes = (dir, ...args) => execFileSync("npx", ["--yes", "hyperframes@0.10.70", ...args], { cwd: dir, stdio: "inherit", shell: process.platform === "win32" });

for (const version of [[], ["rl"]]) { script("build", "clips", ...version); script("mix", ...version); }
for (const [name, dir, up] of [["raceiq-promo", OUT, ""], ["raceiq-promo-redline", `${OUT}/redline`, "../"]]) {
  hyperframes(dir, "check");
  hyperframes(dir, "render", "--quality", "delivery", "--output", `${up}${name}.mp4`);

  const input = ["-v", "error", "-y", "-i", `${name}.mp4`];
  run("ffmpeg", [...input, "-vf", NEUTRAL_GREYS, "-c:v", "libx264", "-crf", "20", "-preset", "slow", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", `${name}-1080p.mp4`]);
  const seconds = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", `${name}.mp4`], { cwd: OUT }));
  const small = ["-vf", `scale=1280:720,${NEUTRAL_GREYS}`, "-c:v", "libx264", "-b:v", String(Math.floor(2.9e6 * 8 / seconds - 55000)), "-preset", "veryslow", "-passlogfile", "pass"];
  run("ffmpeg", [...input, ...small, "-pass", "1", "-an", "-f", "null", "-"]);
  run("ffmpeg", [...input, ...small, "-pass", "2", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "48k", "-ac", "1", "-movflags", "+faststart", `${name}-3mb.mp4`]);
  // Discord's free upload limit is 10 MB.
  const discord = ["-vf", NEUTRAL_GREYS, "-c:v", "libsvtav1", "-preset", "4", "-pix_fmt", "yuv420p10le", "-g", "300", "-b:v", String(Math.floor(9.5e6 * 8 / seconds - 134000)), "-svtav1-params", "tune=0", "-passlogfile", "pass-av1"];
  run("ffmpeg", [...input, ...discord, "-pass", "1", "-an", "-f", "null", "-"]);
  run("ffmpeg", [...input, ...discord, "-pass", "2", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", `${name}-discord.mp4`]);

  const { stderr } = spawnSync("ffmpeg", ["-hide_banner", "-nostats", "-i", `${name}.mp4`, "-vf", "blackdetect=d=0.1:pix_th=0.06", "-an", "-f", "null", "-"], { cwd: OUT, encoding: "utf8" });
  const gaps = [...stderr.matchAll(/black_start:([\d.]+) black_end:([\d.]+)/g)].map(m => `${m[1]}-${m[2]} s`);
  console.log(`${name}: ${seconds.toFixed(1)} s, ${["", "-1080p", "-3mb", "-discord"].map(s => `${(statSync(`${OUT}/${name}${s}.mp4`).size / 1e6).toFixed(1)} MB`).join(" / ")}, black: ${gaps.join(", ") || "none"}`);
}
