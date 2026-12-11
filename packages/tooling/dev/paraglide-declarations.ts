import { copyFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

export interface ParaglideDeclarationOptions {
  /** Directory receiving .d.ts files; defaults to sourceDir (emit beside the .js). */
  outDir?: string;
  /**
   * Set for the locale-modules layout: emit from the base locale only and copy its declaration to every other locale.
   * Locales come from project settings, never a directory listing: the output directory can also hold the build's per-message modules.
   */
  localeModules?: { baseLocale: string; locales: readonly string[] };
  signal?: AbortSignal;
}

const jsFiles = async (dir: string) => (await readdir(dir)).filter((name) => name.endsWith(".js"));

export async function emitParaglideDeclarations(
  clientRoot: string,
  sourceDir: string,
  options: ParaglideDeclarationOptions = {},
): Promise<void> {
  const { outDir, localeModules, signal } = options;
  const resolver = Bun.spawn(["bunx", "--no-install", "effect-tsgo", "get-exe-path"], {
    cwd: dirname(clientRoot), stdin: "ignore", stdout: "pipe", stderr: "inherit",
  });
  const executable = (await new Response(resolver.stdout).text()).trim();
  if (await resolver.exited !== 0 || !executable) throw new Error(`Could not resolve the native TypeScript compiler: ${executable}`);
  // A config file avoids exceeding Windows' command-line limit with message modules.
  const config = join(sourceDir, "tsconfig.declarations.json");
  const compilerOptions: Record<string, unknown> = {
    allowJs: true, declaration: true, emitDeclarationOnly: true, skipLibCheck: true,
    target: "ESNext", module: "ESNext", moduleResolution: "bundler",
  };
  if (outDir) {
    compilerOptions.outDir = resolve(outDir).replaceAll("\\", "/");
    compilerOptions.rootDir = resolve(sourceDir).replaceAll("\\", "/");
  }
  const roots = localeModules
    ? {
        files: [
          ...(await jsFiles(sourceDir)),
          "messages/_index.js",
          `messages/${localeModules.baseLocale}.js`,
        ],
      }
    : { include: ["**/*.js"] };
  if (localeModules) compilerOptions.noResolve = true;
  await writeFile(config, JSON.stringify({ compilerOptions, ...roots }));
  const child = Bun.spawn([executable, "--project", config], {
    cwd: clientRoot, stdin: "ignore", stdout: "inherit", stderr: "inherit",
  });
  const stop = () => child.kill();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  signal?.addEventListener("abort", stop, { once: true });
  if (signal?.aborted) stop();
  try {
    const status = await child.exited;
    if (status !== 0) throw new Error(`Paraglide declaration emission failed (${status})`);
    if (localeModules && !signal?.aborted) {
      const messagesOut = join(outDir ?? sourceDir, "messages");
      const base = join(messagesOut, `${localeModules.baseLocale}.d.ts`);
      for (const locale of localeModules.locales) {
        if (locale !== localeModules.baseLocale) await copyFile(base, join(messagesOut, `${locale}.d.ts`));
      }
    }
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    signal?.removeEventListener("abort", stop);
    await rm(config, { force: true });
  }
}
