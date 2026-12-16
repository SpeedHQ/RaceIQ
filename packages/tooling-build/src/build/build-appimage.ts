import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { packAppImage } from "./appimage-tools";

async function main() {
  const [version, ...extra] = process.argv.slice(2);
  if (extra.length || !version || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Usage: bun build-appimage.ts <MAJOR.MINOR.PATCH>");
  if (process.platform !== "linux" || process.arch !== "x64") throw new Error(`AppImage build requires Linux x86_64; got ${process.platform}/${process.arch}`);
  const root = process.cwd();
  const dist = resolve(root, "dist");
  const required = ["raceiq", "public/index.html", "data", "node_modules/@libsql/linux-x64-gnu/index.node", "node_modules/@duckdb/node-bindings-linux-x64"];
  for (const item of required) if (!existsSync(join(dist, item))) throw new Error(`Missing required build output: ${join(dist, item)}`);
  const output = resolve(root, `RaceIQ-v${version}-linux-x86_64.AppImage`);
  const updateInfo = "gh-releases-zsync|SpeedHQ|RaceIQ|latest|RaceIQ-v*-linux-x86_64.AppImage.zsync";
  const zsyncOutput = `${output}.zsync`;
  if (existsSync(output) || existsSync(zsyncOutput)) throw new Error(`Refusing to overwrite existing AppImage output: ${output}`);
  const temp = mkdtempSync(join(tmpdir(), "raceiq-appimage-"));
  let success = false;
  try {
    const appDir = join(temp, "RaceIQ.AppDir");
    const payload = join(appDir, "usr/lib/raceiq");
    mkdirSync(payload, { recursive: true });
    await Bun.$`cp -a ${dist}/. ${payload}/`.quiet();
    writeFileSync(join(appDir, "AppRun"), `#!/bin/sh\nset -eu\nappdir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)\nif [ -z "\${DATA_DIR:-}" ]; then DATA_DIR="\${APPDATA:-$HOME}/RaceIQ"; fi\nexport DATA_DIR\nmkdir -p "$DATA_DIR"\nexec "$appdir/usr/lib/raceiq/raceiq" "$@"\n`);
    chmodSync(join(appDir, "AppRun"), 0o755);
    writeFileSync(join(appDir, "raceiq.desktop"), "[Desktop Entry]\nType=Application\nName=RaceIQ\nExec=AppRun\nIcon=raceiq\nTerminal=true\nCategories=Utility;\n");
    copyFileSync(join(root, "assets/raceiq-icon.png"), join(appDir, "raceiq.png"));
    copyFileSync(join(root, "assets/raceiq-icon.png"), join(appDir, ".DirIcon"));
    await packAppImage(appDir, output, { workDir: temp, version, updateInformation: updateInfo });
    if (!existsSync(output) || !existsSync(zsyncOutput)) throw new Error("appimagetool must produce both AppImage and zsync metadata");
    chmodSync(output, 0o755);
    success = true;
    console.log(`Created ${basename(output)}`);
  } finally {
    if (!success) {
      rmSync(output, { force: true });
      rmSync(zsyncOutput, { force: true });
    }
    rmSync(temp, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
