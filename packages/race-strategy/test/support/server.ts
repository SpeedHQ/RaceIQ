import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { IsolatedServer } from "@raceiq/e2e-support/server/isolated-server";

interface ApiRequestOptions {
  method?: string;
  headers?: Record<string, string>;
  json?: unknown;
  timeoutMs?: number;
}

/** Runs a real backend process with its own data directory and ports, and removes both afterwards. */
export async function withStrategyServer(run: (runtime: IsolatedServer) => Promise<void>): Promise<void> {
  const dataDir = await mkdtemp(join(tmpdir(), "raceiq-test-data-strategy-"));
  try {
    const runtime = await IsolatedServer.startFromSource(dataDir);
    try {
      await run(runtime);
    } finally {
      await runtime.stop();
    }
  } finally {
    await rm(dataDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}

export async function apiRequest(apiURL: string, path: string, options: ApiRequestOptions = {}): Promise<{ ok: boolean; status: number; text: string }> {
  const { method = "GET", headers = {}, json, timeoutMs = 30_000 } = options;
  const response = await fetch(`${apiURL}${path}`, {
    method,
    headers: json === undefined ? headers : { ...headers, "Content-Type": "application/json" },
    body: json === undefined ? undefined : JSON.stringify(json),
    signal: AbortSignal.timeout(timeoutMs),
  });
  return { ok: response.ok, status: response.status, text: await response.text() };
}

export async function eventually<T>(read: () => T | Promise<T>, check: (value: T) => void, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    try {
      check(value);
      return;
    } catch (error) {
      if (Date.now() >= deadline) throw error;
    }
    await delay(100);
  }
}
