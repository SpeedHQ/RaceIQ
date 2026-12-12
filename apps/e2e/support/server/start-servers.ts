import { spawn, type ChildProcess } from "node:child_process";
import { resolve } from "node:path";

// Playwright boots `webServer` entries one after another (~4s each). This launcher starts every
// E2E server at once and opens its readiness port only when all of them answer HTTP.

interface ServerLaunch {
  script: string;
  env: Record<string, string>;
  url: string;
}

const readyPort = Number(process.env.PW_SERVERS_READY_PORT);
if (!readyPort) throw new Error("PW_SERVERS_READY_PORT is required");

const launches = JSON.parse(process.env.PW_SERVERS ?? "[]") as ServerLaunch[];
if (!launches.length) throw new Error("PW_SERVERS must list at least one server");

let shuttingDown = false;
const children: ChildProcess[] = launches.map((launch) => {
  const child = spawn("bun", [resolve(import.meta.dirname, "..", "..", launch.script)], {
    stdio: "inherit",
    cwd: resolve(import.meta.dirname, "..", ".."),
    env: { ...process.env, ...launch.env },
  });
  child.on("exit", (code, signal) => {
    if (shuttingDown) return;
    console.error(`[E2E] Server for ${launch.url} exited unexpectedly: code=${code}, signal=${signal}`);
    stop("SIGTERM");
    process.exit(code || 1);
  });
  return child;
});

function stop(signal: NodeJS.Signals): void {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) child.kill(signal);
}

process.on("SIGTERM", () => stop("SIGTERM"));
process.on("SIGINT", () => stop("SIGINT"));

async function waitForServer(url: string): Promise<void> {
  for (;;) {
    try {
      await fetch(url, { signal: AbortSignal.timeout(2_000) });
      return;
    } catch {
      await Bun.sleep(250);
    }
  }
}

await Promise.all(launches.map((launch) => waitForServer(launch.url)));
console.log("[E2E] All servers ready");
// Playwright's webServer URL probe points here, so it passes only after every server answers.
Bun.serve({ hostname: "127.0.0.1", port: readyPort, fetch: () => new Response("ready") });
