import type { OnlineKeystore } from "@raceiq/online/contracts";
import { createOnlineTestFetch, createOnlineTestKeystore, readOnlineTestPlatform, type OnlineTestPlatform } from "./online-test-platform";

const PRODUCTION = { baseUrl: "https://api.getraceiq.com", signInOrigin: "https://online.getraceiq.com" };
const DEVELOPMENT_ORIGIN = "https://raceiq-leaderboard-dev.snazzieops.workers.dev";

type OnlinePlatform =
  | { kind: "production"; baseUrl: string; signInOrigin: string }
  | { kind: "disabled" }
  | (OnlineTestPlatform & { kind: "local"; fetch: typeof globalThis.fetch; keystore: OnlineKeystore });

export class OnlinePlatformConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OnlinePlatformConfigurationError";
  }
}

function developmentOrigin(value: string): string {
  if (value === DEVELOPMENT_ORIGIN) return value;
  const url = URL.parse(value);
  if (!url || !["http:", "https:"].includes(url.protocol) || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
    || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new OnlinePlatformConfigurationError("RACEIQ_DEV_ONLINE_ORIGIN must be a literal loopback HTTP(S) origin or the approved development API origin");
  }
  return url.origin;
}

function isStorageUpload(url: URL, input: RequestInfo | URL, init?: RequestInit): boolean {
  const request = input instanceof Request ? input : null;
  const headers = new Headers(init?.headers ?? request?.headers);
  return url.protocol === "https:" && (init?.method ?? request?.method) === "PUT" && !headers.has("Authorization");
}

function createLocalFetch(baseUrl: string, fetcher: typeof globalThis.fetch = globalThis.fetch): typeof globalThis.fetch {
  const assertAllowed = (input: RequestInfo | URL, isUpload: (url: URL) => boolean) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.username || url.password || (url.origin !== baseUrl && !isUpload(url))) {
      throw new OnlinePlatformConfigurationError("Local Online transport rejected an unconfigured origin");
    }
  };
  return Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    assertAllowed(input, (url) => isStorageUpload(url, input, init));
    return fetcher(input, { ...init, redirect: "error" });
  }, {
    preconnect(...args: Parameters<typeof globalThis.fetch.preconnect>) {
      assertAllowed(args[0], () => false);
      fetcher.preconnect(...args);
    },
  });
}

/** Resolves Online transport and credentials without consulting production defaults. */
export function resolveOnlinePlatform(env: NodeJS.ProcessEnv = process.env): OnlinePlatform {
  if (env.NODE_ENV === "production" && env.RACEIQ_E2E !== "1") return { kind: "production", ...PRODUCTION };
  if (env.RACEIQ_E2E === "1") {
    const platform = readOnlineTestPlatform(env);
    if (!platform) throw new OnlinePlatformConfigurationError("E2E Online configuration is required");
    return {
      kind: "local",
      ...platform,
      fetch: createOnlineTestFetch(platform),
      keystore: createOnlineTestKeystore(env.RACEIQ_E2E_KEYSTORE_PATH),
    };
  }
  if (!env.RACEIQ_DEV_ONLINE_ORIGIN) return { kind: "disabled" };
  const baseUrl = developmentOrigin(env.RACEIQ_DEV_ONLINE_ORIGIN);
  return { kind: "local", baseUrl, fetch: createLocalFetch(baseUrl), keystore: createOnlineTestKeystore() };
}
