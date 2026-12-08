import { closeSync, mkdtempSync, openSync, readdirSync, readSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const isMac = process.platform === "darwin";
const root = fileURLToPath(new URL("../..", import.meta.url));
const distDir = join(root, "dist");
const backendEntitlements = join(root, "apps/desktop/src-tauri/entitlements/backend.plist");
const identity = process.env.APPLE_SIGNING_IDENTITY || "-";
const env: Record<string, string | undefined> = isMac ? { ...process.env, APPLE_SIGNING_IDENTITY: identity } : { ...process.env };

async function run(command: string[], options: { quiet?: boolean } = {}) {
  const child = Bun.spawn(command, {
    cwd: root,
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

const certificate = isMac ? process.env.APPLE_CERTIFICATE : undefined;
const cleanup = certificate ? await importCertificate(certificate, process.env.APPLE_CERTIFICATE_PASSWORD ?? "") : undefined;
if (isMac) {
  // The certificate is already in the search list; Tauri would otherwise import it a second time.
  delete env.APPLE_CERTIFICATE;
  delete env.APPLE_CERTIFICATE_PASSWORD;
}
const bundles = ({ darwin: "app", win32: "nsis", linux: "appimage" } as Partial<Record<NodeJS.Platform, string>>)[process.platform];
if (!bundles) throw new Error(`Unsupported desktop build platform: ${process.platform}`);
try {
  // build:browser enables the experiments the E2E suite needs; installers ship production feature flags.
  await run(["bun", "run", "build"]);
  await run(["bun", "packages/tooling-build/src/build/optimize-client-images.ts"]);
  if (isMac && identity !== "-") await signBackend();
  // Tauri refuses to build updater artifacts without the private key, so unsigned local builds skip them.
  const updaterArtifacts = process.env.TAURI_SIGNING_PRIVATE_KEY ? ["--config", JSON.stringify({ bundle: { createUpdaterArtifacts: true } })] : [];
  await run(["bun", "run", "--cwd", "apps/desktop", "native:build", "--bundles", bundles, ...updaterArtifacts, ...process.argv.slice(2)]);
} finally {
  await cleanup?.();
}
