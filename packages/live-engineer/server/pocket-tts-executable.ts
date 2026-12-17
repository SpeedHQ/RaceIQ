import { existsSync } from "node:fs";

export function resolvePocketTtsExecutable(
  configured: string,
  resolveOnPath: (name: string) => string | null,
): { path: string } | { detail: string } {
  const trimmed = configured.trim();
  if (trimmed) return existsSync(trimmed) ? { path: trimmed } : { detail: `${trimmed} does not exist` };
  const found = resolveOnPath("pocket-tts");
  return found ? { path: found } : { detail: "pocket-tts not found on PATH" };
}
