import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { repoDir, speechDir } from "./paths";
import { startVoiceServer } from "./server";
import { PHRASES, phrasePath } from "./speech";

async function installFinished(url: string, route: string): Promise<boolean> {
  const status = await (await fetch(`${url}/api/${route}`)).json() as { state?: string; error?: string };
  if (status.state === "installed") return true;
  if (status.state !== "installing") throw new Error(`${route} is ${status.state}: ${status.error ?? ""}`);
  return false;
}

async function installed(url: string, route: string): Promise<void> {
  const post = await fetch(`${url}/api/${route}/install`, { method: "POST" });
  if (!post.ok) throw new Error(`${route} install failed: ${post.status} ${await post.text()}`);
  const deadline = Date.now() + 15 * 60_000;
  while (Date.now() < deadline) {
    if (await installFinished(url, route)) return;
    await delay(1000);
  }
  throw new Error(`${route} install timed out`);
}

export default async function setup(): Promise<void> {
  mkdirSync(speechDir, { recursive: true });
  execFileSync("bun", ["run", "fixtures:raw"], { cwd: repoDir, stdio: "inherit" });
  // A server that cannot start is a harness failure, not a missing engine.
  const server = await startVoiceServer("setup");
  try {
    await installed(server.url, "live-engineer/engine");
    await installed(server.url, "voice-chat/models");
    for (const [name, text] of Object.entries(PHRASES)) {
      const path = phrasePath(name as keyof typeof PHRASES);
      if (existsSync(path)) continue;
      const response = await fetch(`${server.url}/api/live-engineer/tts/stream`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text }),
      });
      if (!response.ok) throw new Error(`Pocket TTS could not speak the fixture: ${response.status}`);
      writeFileSync(path, Buffer.from(await response.arrayBuffer()));
    }
  } finally {
    await server.stop();
  }
}
