import { realpath, stat } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { USER_VOICE_PACKS_DIR } from "@raceiq/shared/platform/runtime/data-paths";

const AUDIO_PATH = "/audio/live-engineer";

export function isLiveEngineerAudioPath(pathname: string): boolean {
  return pathname === AUDIO_PATH || pathname.startsWith(`${AUDIO_PATH}/`);
}

export async function serveLiveEngineerAudio(pathname: string): Promise<Response> {
  const notFound = new Response("Not Found", { status: 404 });
  const relative = pathname.slice(AUDIO_PATH.length + 1);
  if (!relative || relative.split("/").some((part) => !part || part === "." || part === "..")) return notFound;
  const root = resolve(USER_VOICE_PACKS_DIR, "live-engineer");
  const filePath = resolve(root, ...relative.split("/"));
  if (!filePath.startsWith(root + sep)) return notFound;
  let real: string;
  try {
    real = await realpath(filePath);
    if (!real.startsWith(await realpath(root) + sep) || !(await stat(real)).isFile()) return notFound;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return notFound;
    throw error;
  }
  return new Response(Bun.file(real), { headers: { "Cache-Control": "public, max-age=3600" } });
}
