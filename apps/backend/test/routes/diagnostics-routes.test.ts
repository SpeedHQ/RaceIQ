import { describe, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { unzipSync, strFromU8 } from "fflate";
import { USER_DATA_DIR } from "@raceiq/runtime-config/paths";
import { diagnosticsRoutes } from "../../src/routes/system/diagnostics-routes";
import { logLlmEvent } from "@raceiq/assistant/ai/diagnostic-logging";
import { APP_VERSION } from "@raceiq/shared/platform/runtime/app-version";

describe("diagnostics export", () => {
  test("includes accepted client event and chat context in logs", async () => {
    const occurredAtMs = Date.parse("2026-09-17T12:34:56.000Z");
    const clientResponse = await diagnosticsRoutes.request("/api/client-log", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ level: "info", scope: "route-test", message: "client event", occurredAtMs, detail: { useful: true } }),
    });
    expect(clientResponse.status).toBe(200);

    const response = await diagnosticsRoutes.request("/api/diagnostics");
    expect(response.status).toBe(200);
    const archive = unzipSync(new Uint8Array(await response.arrayBuffer()));
    const logs = strFromU8(archive["logs.txt"]);
    expect(logs).toContain("=== RaceIQ AI conversation context ===");
    expect(logs).toContain("client event");
    expect(logs).toContain("2026-09-17T12:34:56.000Z");
    const clientLine = logs.split("\n").findLast((line) => line.startsWith("20") && line.includes("client event"));
    expect(clientLine).toMatch(/^20\d{2}-\d{2}-\d{2}T.*Z INFO {2}\[raceiq\] \[Client\/route-test\] client event\t/);
    expect(JSON.parse(clientLine!.slice(clientLine!.indexOf("\t") + 1))).toMatchObject({
      clientOccurredAt: "2026-09-17T12:34:56.000Z",
      clientScope: "route-test",
      clientDetail: { useful: true },
    });
  });

  test("reports latest AI failure in diagnostics JSON", async () => {
    const marker = `ai-diagnostic-${crypto.randomUUID()}`;
    logLlmEvent("llm-error", {
      provider: "test",
      model: "test-model",
      operation: "lap-analysis",
      threadId: "lap-42",
      error: new Error(marker),
    });

    const response = await diagnosticsRoutes.request("/api/diagnostics");
    expect(response.status).toBe(200);
    const archive = unzipSync(new Uint8Array(await response.arrayBuffer()));
    const diagnostics = JSON.parse(strFromU8(archive["diagnostics.json"])) as {
      chat: { error: string | null };
    };
    expect(diagnostics.chat.error).toBe(marker);
  });

  test.each([
    [{}, "server"],
    [{ RACEIQ_DOCKER_BUILD: "1" }, "docker"],
    [{ RACEIQ_DESKTOP: "1", RACEIQ_DOCKER_BUILD: "1" }, "tauri"],
  ] as const)("reports install kind and version for %o", async (env, kind) => {
    const saved = { RACEIQ_DESKTOP: process.env.RACEIQ_DESKTOP, RACEIQ_DOCKER_BUILD: process.env.RACEIQ_DOCKER_BUILD };
    delete process.env.RACEIQ_DESKTOP;
    delete process.env.RACEIQ_DOCKER_BUILD;
    Object.assign(process.env, env);
    try {
      const response = await diagnosticsRoutes.request("/api/diagnostics");
      const archive = unzipSync(new Uint8Array(await response.arrayBuffer()));
      const { app } = JSON.parse(strFromU8(archive["diagnostics.json"])) as { app: { installKind: string; version: string } };
      expect(app).toMatchObject({ installKind: kind, version: APP_VERSION });
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  test("includes crash and launcher logs, keeping only the newest bytes", async () => {
    const crashPath = join(USER_DATA_DIR, "crash.log");
    const launcherPath = join(USER_DATA_DIR, "launcher.log");
    const oldCrash = "[2026-01-01T00:00:00.000Z] FATAL: old\n".repeat(10_000);
    writeFileSync(crashPath, `${oldCrash}[2026-12-12T11:39:21.000Z] FATAL: newest crash\n`);
    writeFileSync(launcherPath, "12/12/2026 11:40:06  Starting new raceiq.exe\n");
    try {
      const response = await diagnosticsRoutes.request("/api/diagnostics");
      const archive = unzipSync(new Uint8Array(await response.arrayBuffer()));
      const crash = strFromU8(archive["crash.log"]);
      expect(crash.endsWith("FATAL: newest crash\n")).toBe(true);
      expect(crash.length).toBe(256 * 1024);
      expect(strFromU8(archive["launcher.log"])).toContain("Starting new raceiq.exe");
    } finally {
      rmSync(crashPath, { force: true });
      rmSync(launcherPath, { force: true });
    }
  });

  test("omits crash and launcher logs that do not exist", async () => {
    const response = await diagnosticsRoutes.request("/api/diagnostics");
    const archive = unzipSync(new Uint8Array(await response.arrayBuffer()));
    expect(Object.keys(archive).sort()).toEqual(["diagnostics.json", "logs.txt"]);
  });
});
