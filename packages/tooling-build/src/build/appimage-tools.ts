import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

type Tool = { url: string; sha256: string };

const TOOLS: Record<string, { arch: string; appimagetool: Tool; runtime: Tool }> = {
  x64: {
    arch: "x86_64",
    appimagetool: { url: "https://github.com/AppImage/appimagetool/releases/download/1.9.1/appimagetool-x86_64.AppImage", sha256: "ed4ce84f0d9caff66f50bcca6ff6f35aae54ce8135408b3fa33abfc3cb384eb0" },
    runtime: { url: "https://github.com/AppImage/type2-runtime/releases/download/20251108/runtime-x86_64", sha256: "2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d" },
  },
  arm64: {
    arch: "aarch64",
    appimagetool: { url: "https://github.com/AppImage/appimagetool/releases/download/1.9.1/appimagetool-aarch64.AppImage", sha256: "f0837e7448a0c1e4e650a93bb3e85802546e60654ef287576f46c71c126a9158" },
    runtime: { url: "https://github.com/AppImage/type2-runtime/releases/download/20251108/runtime-aarch64", sha256: "00cbdfcf917cc6c0ff6d3347d59e0ca1f7f45a6df1a428a0d6d8a78664d87444" },
  },
};

async function download(tool: Tool, path: string): Promise<void> {
  const response = await fetch(tool.url, { headers: { Accept: "application/octet-stream", "User-Agent": "RaceIQ-AppImage-build" } });
  if (!response.ok) throw new Error(`Download failed (${response.status}): ${tool.url}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== tool.sha256) throw new Error(`SHA-256 mismatch for ${tool.url}: ${digest}`);
  writeFileSync(path, bytes, { mode: 0o755 });
}

/** Packs `appDir` into `output` with a pinned appimagetool and type-2 runtime for this machine's architecture. */
export async function packAppImage(appDir: string, output: string, options: { workDir: string; version: string; updateInformation?: string }): Promise<void> {
  const tools = TOOLS[process.arch];
  if (process.platform !== "linux" || !tools) throw new Error(`AppImage packing requires Linux x86_64 or aarch64; got ${process.platform}/${process.arch}`);
  const toolPath = join(options.workDir, "appimagetool");
  const runtimePath = join(options.workDir, "runtime");
  await download(tools.appimagetool, toolPath);
  await download(tools.runtime, runtimePath);
  const updateInformation = options.updateInformation ? ["--updateinformation", options.updateInformation] : [];
  const proc = Bun.spawn([toolPath, "--no-appstream", ...updateInformation, "--runtime-file", runtimePath, appDir, output], {
    cwd: dirname(output),
    env: { ...process.env, APPIMAGE_EXTRACT_AND_RUN: "1", ARCH: tools.arch, VERSION: options.version },
    stdout: "inherit",
    stderr: "inherit",
  });
  if (await proc.exited !== 0) throw new Error("appimagetool failed");
}
