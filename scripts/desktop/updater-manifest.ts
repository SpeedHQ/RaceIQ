import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const [version, downloadBase] = process.argv.slice(2);
if (!version || !downloadBase) throw new Error("Usage: bun scripts/desktop/updater-manifest.ts <version> <download-base-url>");
const root = fileURLToPath(new URL("../..", import.meta.url));
const bundle = join(root, "apps/desktop/src-tauri/target/release/bundle/macos/RaceIQ.app.tar.gz");
const archive = `RaceIQ-v${version}-macos-arm64.app.tar.gz`;
copyFileSync(bundle, archive);
const manifest = {
  version,
  notes: existsSync("releasenote.md") ? readFileSync("releasenote.md", "utf8").trim() : "",
  pub_date: new Date().toISOString(),
  platforms: {
    "darwin-aarch64": {
      url: `${downloadBase}/${archive}`,
      signature: readFileSync(`${bundle}.sig`, "utf8").trim(),
    },
  },
};
writeFileSync("latest.json", `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Wrote latest.json and ${archive}`);
