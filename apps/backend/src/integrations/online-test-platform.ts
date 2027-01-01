import type { OnlineKeystore } from "@raceiq/online/contracts";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";

export interface OnlineTestPlatform {
  baseUrl: string;
}
export class OnlineTestPlatformError extends Error {
  readonly reason: "e2e_online_requires_test_environment" | "e2e_online_configuration_required" | "e2e_online_origin_invalid" | "e2e_online_transport_blocked";
  constructor(reason: OnlineTestPlatformError["reason"]) {
    super(reason);
    this.reason = reason;
    this.name = "OnlineTestPlatformError";
  }
}

function loopbackOrigin(value: string | undefined): string {
  if (!value) throw new OnlineTestPlatformError("e2e_online_configuration_required");
  let url: URL;
  try { url = new URL(value); }
  catch { throw new OnlineTestPlatformError("e2e_online_origin_invalid"); }
  if (!["http:", "https:"].includes(url.protocol)
    || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
    || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new OnlineTestPlatformError("e2e_online_origin_invalid");
  }
  return url.origin;
}

/** Test mode never falls through to live credentials on missing configuration. */
export function readOnlineTestPlatform(env: NodeJS.ProcessEnv = process.env): OnlineTestPlatform | null {
  if (env.RACEIQ_E2E !== "1") return null;
  if (env.NODE_ENV !== "test") throw new OnlineTestPlatformError("e2e_online_requires_test_environment");
  const keystorePath = env.RACEIQ_E2E_KEYSTORE_PATH;
  if (keystorePath !== undefined && (!isAbsolute(keystorePath) || keystorePath.length > 4096 || /[\r\n]/.test(keystorePath))) {
    throw new OnlineTestPlatformError("e2e_online_configuration_required");
  }
  return { baseUrl: loopbackOrigin(env.RACEIQ_E2E_ONLINE_ORIGIN) };
}

/** Each isolated application launch uses in-memory credentials unless fixture requests persistence. */
export function createOnlineTestKeystore(path?: string): OnlineKeystore {
  if (!path) {
    const values = new Map<string, string>();
    return {
      async getSecret(key) { return values.get(key) ?? ""; },
      async setSecret(key, value) { if (value) values.set(key, value); else values.delete(key); },
    };
  }
  const read = async () => {
    try {
      const value: unknown = JSON.parse(await readFile(path, "utf8"));
      if (typeof value !== "object" || value === null || Array.isArray(value)
        || Object.values(value).some((secret) => typeof secret !== "string")) throw new Error("Invalid E2E credential fixture");
      return value as Record<string, string>;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw error;
    }
  };
  let writes = Promise.resolve();
  return {
    async getSecret(key) { await writes; return (await read())[key] ?? ""; },
    async setSecret(key, value) {
      const write = writes.then(async () => {
        const secrets = await read();
        if (value) secrets[key] = value;
        else delete secrets[key];
        await mkdir(dirname(path), { recursive: true, mode: 0o700 });
        const temporary = `${path}.${process.pid}.tmp`;
        await writeFile(temporary, JSON.stringify(secrets), { encoding: "utf8", mode: 0o600 });
        await rename(temporary, path);
      });
      writes = write.then(() => {}, () => {});
      await write;
    },
  };
}

/** Requests and speculative preconnects are confined to one origin, and redirects are refused. */
export function confineFetch(origin: string, refusal: () => Error, fetcher: typeof globalThis.fetch = globalThis.fetch): typeof globalThis.fetch {
  const assertAllowed = (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== origin || url.username || url.password) throw refusal();
  };
  return Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    assertAllowed(input);
    return fetcher(input, { ...init, redirect: "error" });
  }, {
    preconnect(...args: Parameters<typeof globalThis.fetch.preconnect>) {
      assertAllowed(args[0]);
      fetcher.preconnect(...args);
    },
  });
}

export function createOnlineTestFetch(platform: OnlineTestPlatform, fetcher?: typeof globalThis.fetch): typeof globalThis.fetch {
  return confineFetch(loopbackOrigin(platform.baseUrl), () => new OnlineTestPlatformError("e2e_online_transport_blocked"), fetcher);
}
