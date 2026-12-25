import { cpSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { targetArch } from "./target-arch";

/**
 * Name of the `@libsql/<target>` package holding the native addon for the
 * build target. Mirrors the target selection in `libsql/index.js`.
 */
export function libsqlTarget(): string {
  const { platform } = process;
  const arch = targetArch();
  if (platform === "win32") {
    return arch === "arm64" ? "win32-arm64-msvc" : "win32-x64-msvc";
  }
  if (platform === "darwin") {
    return arch === "arm64" ? "darwin-arm64" : "darwin-x64";
  }
  if (platform === "linux") {
    // libsql treats Bun's musl report as glibc when glibc is actually present.
    const report = process.report?.getReport() as
      | { header?: { glibcVersionRuntime?: string } }
      | undefined;
    const libc = report?.header?.glibcVersionRuntime ? "gnu" : "musl";
    if (arch === "arm64") return `linux-arm64-${libc}`;
    if (arch === "arm") return `linux-arm-${libc === "gnu" ? "gnueabihf" : "musleabihf"}`;
    return `linux-x64-${libc}`;
  }
  throw new Error(`Unsupported platform for libsql native addon: ${platform}/${arch}`);
}

/**
 * Copy the libsql native addon next to the binary — native `.node` modules
 * can't be embedded in a Bun single-file executable (oven-sh/bun#18909), so
 * the compiled binary resolves `@libsql/<target>` from `node_modules` beside
 * itself at runtime (hence the binary is launched with cwd = dist/).
 *
 * The platform packages are optional dependencies of `libsql`, so they are
 * resolved from the installed `libsql` package, which this workspace declares.
 * That works with Bun's isolated node_modules layout, where the platform
 * package only exists next to `libsql` under `node_modules/.bun`.
 */
export function copyLibsqlAddon(distDirectory = join(process.cwd(), "dist")): void {
  const target = libsqlTarget();
  const libsqlDirectory = dirname(Bun.resolveSync("libsql/package.json", import.meta.dir));
  let packageDirectory: string;
  try {
    packageDirectory = dirname(Bun.resolveSync(`@libsql/${target}/package.json`, libsqlDirectory));
  } catch {
    throw new Error(
      `Could not resolve @libsql/${target} — install it before building ` +
        `(the compiled binary needs the native addon copied into dist/node_modules).`,
    );
  }
  const destination = join(distDirectory, "node_modules", "@libsql", target);
  mkdirSync(destination, { recursive: true });
  cpSync(join(packageDirectory, "index.node"), join(destination, "index.node"));
  cpSync(join(packageDirectory, "package.json"), join(destination, "package.json"));
  console.log(`→ Copied libsql native addon (@libsql/${target})`);
}

if (import.meta.main) copyLibsqlAddon();
