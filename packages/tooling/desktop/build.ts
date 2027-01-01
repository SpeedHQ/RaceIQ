import { closeSync, cpSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { packAppImage } from "@raceiq/tooling-build/build/appimage-tools";
import { fetchStandingsFiles } from "./standings-files";

const macos = process.platform === "darwin";
const linux = process.platform === "linux";
const bundles = ({ darwin: "app", win32: "nsis", linux: "appimage" } as Record<string, string>)[process.platform];
if (!bundles) throw new Error("The RaceIQ desktop app is built on macOS, Windows or Linux");
const root = fileURLToPath(new URL("../../..", import.meta.url));
const distDir = join(root, "dist");
const backendEntitlements = join(root, "apps/desktop/src-tauri/entitlements/backend.plist");
const identity = process.env.APPLE_SIGNING_IDENTITY || "-";
// Bun loads .env.development into every repo-root process, so installers override it with the production flags.
if (process.env.TAURI_SIGNING_PRIVATE_KEY && !process.env.RACEIQ_UPLOAD_SIGNING_KEY) throw new Error("A signed release needs RACEIQ_UPLOAD_SIGNING_KEY");
const productionEnv = parseEnv(readFileSync(join(root, ".env.production"), "utf8"));
const env: Record<string, string | undefined> = { ...process.env, ...productionEnv, APPLE_SIGNING_IDENTITY: identity };

async function run(command: string[], options: { quiet?: boolean; cwd?: string } = {}) {
  const child = Bun.spawn(command, {
    cwd: options.cwd ?? root,
    env,
    stdin: "inherit",
    stdout: options.quiet ? "pipe" : "inherit",
    stderr: "inherit",
  });
  const output = options.quiet ? await new Response(child.stdout).text() : "";
  const code = await child.exited;
  if (code !== 0) throw new Error(`Command failed (${code}): ${command[0]} ${command[1] ?? ""}`);
  return output;
}

const MACH_O_MAGIC = new Set([0xcffaedfe, 0xcefaedfe, 0xcafebabe]);

function isMachO(path: string) {
  const header = Buffer.alloc(4);
  const fd = openSync(path, "r");
  try {
    return readSync(fd, header, 0, 4, 0) === 4 && MACH_O_MAGIC.has(header.readUInt32BE(0));
  } finally {
    closeSync(fd);
  }
}

function machOFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter(isMachO);
}

// Tauri copies dist/ into the bundle as resources without signing it, and notarization
// rejects any unsigned or non-hardened Mach-O, so the backend is signed before bundling.
async function signBackend() {
  const server = join(distDir, "raceiq");
  for (const file of machOFiles(distDir)) {
    const entitlements = file === server ? ["--entitlements", backendEntitlements] : [];
    await run(["codesign", "--force", "--timestamp", "--options", "runtime", ...entitlements, "--sign", identity, file]);
  }
}

// CI passes the Developer ID certificate as a base64 .p12; local builds use the login keychain.
async function importCertificate(certificate: string, password: string) {
  const dir = mkdtempSync(join(tmpdir(), "raceiq-signing-"));
  const keychain = join(dir, "signing.keychain-db");
  const p12 = join(dir, "certificate.p12");
  const keychainPassword = crypto.randomUUID();
  writeFileSync(p12, Buffer.from(certificate, "base64"));
  const searchList = (await run(["security", "list-keychains", "-d", "user"], { quiet: true }))
    .split("\n")
    .map((line) => line.trim().replace(/^"|"$/g, ""))
    .filter(Boolean);
  await run(["security", "create-keychain", "-p", keychainPassword, keychain]);
  await run(["security", "set-keychain-settings", "-lut", "21600", keychain]);
  await run(["security", "unlock-keychain", "-p", keychainPassword, keychain]);
  await run(["security", "import", p12, "-k", keychain, "-P", password, "-T", "/usr/bin/codesign"]);
  await run(["security", "set-key-partition-list", "-S", "apple-tool:,apple:,codesign:", "-s", "-k", keychainPassword, keychain], { quiet: true });
  await run(["security", "list-keychains", "-d", "user", "-s", keychain, ...searchList]);
  return async () => {
    await run(["security", "list-keychains", "-d", "user", "-s", ...searchList]);
    await run(["security", "delete-keychain", keychain]);
    rmSync(dir, { recursive: true, force: true });
  };
}

// linuxdeploy rewrites every ELF file in the AppDir with patchelf, which corrupts the Bun-compiled
// server, so Tauri bundles the AppImage without the backend and it is packed in afterwards.
async function addBackendToAppImage() {
  const appImageDir = join(root, "apps/desktop/src-tauri/target/release/bundle/appimage");
  const images = readdirSync(appImageDir).filter((name) => name.endsWith(".AppImage"));
  if (images.length !== 1) throw new Error(`Expected exactly one AppImage in ${appImageDir}, found ${images.length}`);
  const image = join(appImageDir, images[0]!);
  const { productName } = JSON.parse(readFileSync(join(root, "apps/desktop/src-tauri/tauri.conf.json"), "utf8"));
  const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const workDir = mkdtempSync(join(tmpdir(), "raceiq-desktop-appimage-"));
  try {
    await run([image, "--appimage-extract"], { cwd: workDir, quiet: true });
    const appDir = join(workDir, "squashfs-root");
    cpSync(distDir, join(appDir, "usr/lib", productName, "backend"), { recursive: true, verbatimSymlinks: true });
    rmSync(image);
    await packAppImage(appDir, image, { workDir, version, updateInformation: "gh-releases-zsync|SpeedHQ|RaceIQ|latest|RaceIQ-v*-linux-x86_64.AppImage.zsync" });
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
  if (process.env.TAURI_SIGNING_PRIVATE_KEY) await run(["bun", "run", "--cwd", "apps/desktop", "tauri", "signer", "sign", image]);
}

const certificate = macos ? process.env.APPLE_CERTIFICATE : undefined;
const cleanup = certificate ? await importCertificate(certificate, process.env.APPLE_CERTIFICATE_PASSWORD ?? "") : undefined;
// The certificate is already in the search list; Tauri would otherwise import it a second time.
delete env.APPLE_CERTIFICATE;
delete env.APPLE_CERTIFICATE_PASSWORD;
try {
  // build:browser enables the experiments the E2E suite needs; installers ship production feature flags.
  await run(["bun", "run", "build"]);
  await run(["bun", "packages/tooling-build/src/build/optimize-client-images.ts"]);
  // Local builds keep the game files, so they also work offline.
  if (process.env.RACEIQ_PACKED_BUILD === "1") await run(["bun", "packages/tooling-build/src/build/asset-packs.ts", "trim"]);
  if (macos && identity !== "-") await signBackend();
  if (process.platform === "win32") await fetchStandingsFiles({ runtime: true });
  const bundleConfig = {
    // Tauri refuses to build updater artifacts without the private key, so unsigned local builds skip them.
    ...(process.env.TAURI_SIGNING_PRIVATE_KEY && !linux ? { createUpdaterArtifacts: true } : {}),
    ...(linux ? { resources: [] } : {}),
  };
  const configArgs = Object.keys(bundleConfig).length ? ["--config", JSON.stringify({ bundle: bundleConfig })] : [];
  await run(["bun", "run", "--cwd", "apps/desktop", "native:build", "--bundles", bundles, ...configArgs, ...process.argv.slice(2)]);
  if (linux) await addBackendToAppImage();
} finally {
  await cleanup?.();
}
