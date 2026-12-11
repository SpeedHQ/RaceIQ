import { isAbsolute } from "node:path";

/** Desktop hosts must own their port and explicitly select writable storage. */
export function readDesktopHostOptions(env: NodeJS.ProcessEnv = process.env): { httpPort: number; hostname: "127.0.0.1" } | null {
  if (env.RACEIQ_DESKTOP !== "1") return null;
  if (!env.DATA_DIR || !isAbsolute(env.DATA_DIR)) throw new Error("Desktop mode requires an absolute DATA_DIR");
  const value = env.SERVER_PORT ?? "0";
  const httpPort = Number(value);
  if (!/^\d+$/.test(value) || !Number.isInteger(httpPort) || httpPort < 0 || httpPort > 65535) {
    throw new Error("Desktop SERVER_PORT must be an integer from 0 to 65535");
  }
  return { httpPort, hostname: "127.0.0.1" };
}

export type StdinLine = { kind: "shutdown" } | { kind: "overlay"; message: Record<string, unknown> } | null;

/** Classifies one stdin line from the desktop host: the shutdown command, an `overlay-*` message, or noise. */
export function classifyStdinLine(line: string): StdinLine {
  const trimmed = line.trim();
  if (trimmed === "shutdown") return { kind: "shutdown" };
  if (!trimmed.startsWith("{")) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(trimmed); } catch { return null; }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const message = parsed as Record<string, unknown>;
  return typeof message.type === "string" && message.type.startsWith("overlay-") ? { kind: "overlay", message } : null;
}
