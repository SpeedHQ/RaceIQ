import { existsSync } from "node:fs";

export type PocketTtsExecutableSource = "configured" | "installed" | "path";

export function resolvePocketTtsExecutable(
  configured: string,
  resolveOnPath: (name: string) => string | null,
  resolveInstalled: () => string | null = () => null,
): { path: string; source: PocketTtsExecutableSource } | { detail: string } {
  const trimmed = configured.trim();
  if (trimmed) return existsSync(trimmed) ? { path: trimmed, source: "configured" } : { detail: `${trimmed} does not exist` };
  const installed = resolveInstalled();
  if (installed) return { path: installed, source: "installed" };
  const found = resolveOnPath("pocket-tts");
  return found ? { path: found, source: "path" } : { detail: "pocket-tts not found on PATH or installed" };
}
