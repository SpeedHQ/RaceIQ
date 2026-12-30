import { copyFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const version = process.argv[2];
if (!version) throw new Error("Usage: bun packages/tooling/desktop/collect-artifacts.ts <version>");
const root = fileURLToPath(new URL("../../..", import.meta.url));
const bundle = join(root, "apps/desktop/src-tauri/target/release/bundle");

function run(command: string[]): void {
  const result = Bun.spawnSync(command, { cwd: root, stdout: "inherit", stderr: "inherit" });
  if (result.exitCode !== 0) throw new Error(`${command.join(" ")} exited with ${result.exitCode}`);
}

function find(dir: string, suffix: string): string {
  const folder = join(bundle, dir);
  const matches = existsSync(folder) ? readdirSync(folder).filter((name) => name.endsWith(suffix)) : [];
  if (matches.length !== 1) throw new Error(`Expected exactly one *${suffix} in ${folder}, found ${matches.length}`);
  return join(folder, matches[0]!);
}

function collect(source: string, asset: string): void {
  copyFileSync(source, join(root, asset));
  if (!existsSync(`${source}.sig`)) throw new Error(`Missing updater signature ${source}.sig; set TAURI_SIGNING_PRIVATE_KEY`);
  copyFileSync(`${source}.sig`, join(root, `${asset}.sig`));
}

const linuxAsset = `RaceIQ-v${version}-linux-x86_64.AppImage`;
switch (process.platform) {
  case "darwin": {
    const app = join(bundle, "macos/RaceIQ.app");
    if (!existsSync(app)) throw new Error(`Missing ${app}`);
    run(["ditto", "-c", "-k", "--keepParent", app, join(root, `RaceIQ-v${version}-macos-arm64.zip`)]);
    collect(find("macos", ".app.tar.gz"), `RaceIQ-v${version}-macos-arm64.app.tar.gz`);
    break;
  }
  case "win32":
    // Installed standalone servers find their update by this name; see apps/desktop/src-tauri/windows/installer-hooks.nsh.
    collect(find("nsis", "-setup.exe"), `RaceIQ-Setup-v${version}.exe`);
    break;
  case "linux":
    // AppImage updaters replace installed server AppImages through this name and its .zsync file.
    collect(find("appimage", ".AppImage"), linuxAsset);
    run(["zsyncmake", "-u", linuxAsset, "-o", `${linuxAsset}.zsync`, linuxAsset]);
    break;
  default:
    throw new Error(`Desktop release artifacts are not built on ${process.platform}`);
}
console.log(`Collected desktop artifacts for v${version}`);
