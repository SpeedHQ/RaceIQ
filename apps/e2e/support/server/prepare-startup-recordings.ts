import { request } from "@playwright/test";
import { runtime } from "@raceiq/e2e-support/config/runtime";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

export default async function prepareStartupRecordings(): Promise<void> {
  if (runtime.screenshotOnly || runtime.serverSet === "smoke") return;
  execFileSync("bun", ["run", "fixtures:raw"], { cwd: resolve(import.meta.dirname, "../../../.."), stdio: "inherit" });
  const servers = [
    ...(runtime.needsTunesServer ? [runtime.tunes] : []),
    ...(runtime.needsSeededServer ? runtime.seededLanes : []),
  ];
  for (const server of servers) {
    const api = await request.newContext({
      baseURL: `http://localhost:${runtime.devServer ? server.clientPort : server.port}`,
      timeout: 30_000,
    });
    try {
      const response = await api.get("/api/storage/split-migration");
      if (!response.ok()) throw new Error(`Split fixture status failed: ${response.status()}`);
      const status = await response.json() as { sessionCount: number; progress: { status: string } };
      if (status.sessionCount !== 0 || status.progress.status !== "idle") {
        throw new Error(`Seeded recordings require split migration: ${JSON.stringify(status)}`);
      }
    } finally {
      await api.dispose();
    }
  }
}
