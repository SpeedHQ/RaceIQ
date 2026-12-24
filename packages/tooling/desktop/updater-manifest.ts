import { createHash, createPublicKey, verify } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const [version, downloadBase, artifactsArg] = process.argv.slice(2);
if (!version || !downloadBase || !artifactsArg) {
  throw new Error("Usage: bun packages/tooling/desktop/updater-manifest.ts <version> <download-base-url> <artifacts-dir>");
}
const artifactsDir = resolve(artifactsArg);

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)],
  );
}

// Tauri stores minisign key and signature files base64-encoded; line 2 holds the binary payload.
const decodeMinisignLines = (base64: string) => Buffer.from(base64, "base64").toString("utf8").trim().split(/\r?\n/);

const tauriConfig = JSON.parse(readFileSync(fileURLToPath(new URL("../../../apps/desktop/src-tauri/tauri.conf.json", import.meta.url)), "utf8"));
const publicKey = Buffer.from(decodeMinisignLines(tauriConfig.plugins.updater.pubkey)[1] ?? "", "base64");
const ed25519 = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: publicKey.subarray(10, 42).toString("base64url") }, format: "jwk" });

// The host refuses an update whose signature fails against plugins.updater.pubkey, so a bad one must stop the release.
function verifySignature(assetPath: string, signature: string): void {
  const [, signatureLine = "", trustedComment = "", globalLine = ""] = decodeMinisignLines(signature);
  const signatureBytes = Buffer.from(signatureLine, "base64");
  if (!signatureBytes.subarray(2, 10).equals(publicKey.subarray(2, 10))) throw new Error(`${assetPath}.sig was signed by a different key than tauri.conf.json's updater pubkey`);
  const asset = readFileSync(assetPath);
  const message = signatureBytes.subarray(0, 2).toString("latin1") === "ED" ? createHash("blake2b512").update(asset).digest() : asset;
  const fileSignature = signatureBytes.subarray(10, 74);
  if (!verify(null, message, ed25519, fileSignature)) throw new Error(`${assetPath}.sig does not verify against tauri.conf.json's updater pubkey`);
  const trusted = Buffer.concat([fileSignature, Buffer.from(trustedComment.replace(/^trusted comment: /, ""), "utf8")]);
  if (!verify(null, trusted, ed25519, Buffer.from(globalLine, "base64"))) throw new Error(`${assetPath}.sig has an invalid trusted comment signature`);
}

const files = walk(artifactsDir);
const platforms = {
  "darwin-aarch64": `RaceIQ-v${version}-macos-arm64.app.tar.gz`,
  "windows-x86_64": "raceiq-desktop-windows-x64-setup.exe",
  "linux-x86_64": "raceiq-desktop-linux-x86_64.AppImage",
};

const entries: Record<string, { url: string; signature: string }> = {};
for (const [platform, asset] of Object.entries(platforms)) {
  const assetPath = files.find((file) => file.endsWith(`/${asset}`) || file.endsWith(`\\${asset}`));
  const signaturePath = assetPath && `${assetPath}.sig`;
  if (!assetPath || !signaturePath || !existsSync(signaturePath)) {
    throw new Error(`Missing ${platform} updater asset or signature for ${asset} under ${artifactsDir}`);
  }
  const signature = readFileSync(signaturePath, "utf8").trim();
  verifySignature(assetPath, signature);
  entries[platform] = { url: `${downloadBase}/${asset}`, signature };
}

const note = files.find((file) => /[\\/]releasenote\.md$/.test(file));
const manifest = {
  version,
  notes: note ? readFileSync(note, "utf8").trim() : "",
  pub_date: new Date().toISOString(),
  platforms: entries,
};
writeFileSync(join(artifactsDir, "latest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Wrote ${join(artifactsDir, "latest.json")}`);
