import { copyFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const version = process.argv[2];
if (!version) throw new Error("Usage: bun scripts/desktop/collect-artifacts.ts <version>");
const root = fileURLToPath(new URL("../..", import.meta.url));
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

function collect(source: string, asset: string, signed: boolean): void {
  copyFileSync(source, join(root, asset));
  if (!signed) return;
  if (!existsSync(`${source}.sig`)) throw new Error(`Missing updater signature ${source}.sig; set TAURI_SIGNING_PRIVATE_KEY`);
  copyFileSync(`${source}.sig`, join(root, `${asset}.sig`));
}

if (process.platform === "win32") {
  collect(find("nsis", "-setup.exe"), `RaceIQ-Setup-v${version}.exe`, true);
} else if (process.platform === "linux") {
  const asset = `RaceIQ-v${version}-linux-x86_64.AppImage`;
  collect(find("appimage", ".AppImage"), asset, true);
  run(["zsyncmake", "-u", asset, "-o", `${asset}.zsync`, asset]);
  if (!existsSync(join(root, `${asset}.zsync`))) throw new Error(`zsyncmake did not produce ${asset}.zsync`);
} else if (process.platform === "darwin") {
  const app = join(bundle, "macos/RaceIQ.app");
  if (!existsSync(app)) throw new Error(`Missing ${app}`);
  run(["ditto", "-c", "-k", "--keepParent", app, join(root, `RaceIQ-v${version}-macos-arm64.zip`)]);
  collect(find("macos", ".app.tar.gz"), `RaceIQ-v${version}-macos-arm64.app.tar.gz`, true);
} else {
  throw new Error(`Unsupported platform ${process.platform}`);
}
console.log(`Collected desktop artifacts for v${version}`);
