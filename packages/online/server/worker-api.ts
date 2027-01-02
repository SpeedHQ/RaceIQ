import { createLiveClient, type ErrorCode, type LiveClient, LiveClientError, type LiveClientOptions } from "@speedhq/live-client";
import { Effect } from "effect";
import { OnlineAdapterError, type OnlineFailureCode } from "./adapter-error";

const REQUEST_TIMEOUT_MS = 8_000;
const TRANSFER_TIMEOUT_MS = 600_000;

const FAILURES: Record<ErrorCode, { code: OnlineFailureCode; retryable: boolean }> = {
  sign_in_required: { code: "auth_failed", retryable: false },
  account_blocked: { code: "account_unavailable", retryable: false },
  not_invited: { code: "not_invited", retryable: true },
  consent_required: { code: "consent_required", retryable: false },
  sharing_off: { code: "sharing_required", retryable: false },
  not_found: { code: "not_found", retryable: false },
  upload_in_progress: { code: "upload_in_progress", retryable: true },
  file_too_large: { code: "recording_too_large", retryable: false },
  daily_limit: { code: "rate_limited", retryable: true },
  too_many_requests: { code: "rate_limited", retryable: true },
  uploads_paused: { code: "uploads_paused", retryable: true },
  name_taken: { code: "name_taken", retryable: false },
  name_not_allowed: { code: "name_not_allowed", retryable: false },
  name_changed_recently: { code: "name_changed_recently", retryable: false },
  invalid_request: { code: "invalid_request", retryable: false },
  unsupported_game: { code: "unsupported_game", retryable: false },
  app_update_required: { code: "app_update_required", retryable: false },
  unavailable: { code: "service_unavailable", retryable: true },
};

const failureOf = (error: unknown) => {
  if (!(error instanceof LiveClientError)) return new OnlineAdapterError("offline", true);
  const { status, code } = error;
  const known = code && code !== "invalid_answer" ? FAILURES[code] : undefined;
  if (known) return new OnlineAdapterError(known.code, known.retryable, null, status);
  return status >= 500 ? new OnlineAdapterError("service_unavailable", true, null, status) : new OnlineAdapterError("invalid_response", false, null, status);
};

type Calls = Omit<LiveClient, "signInUrl">;
export type WorkerApi = Pick<LiveClient, "signInUrl"> & {
  [Name in keyof Calls]: Calls[Name] extends (...input: infer Input) => Promise<infer Answer> ? (...input: Input) => Effect.Effect<Answer, OnlineAdapterError> : never;
};

/** The calls of `@speedhq/live-client` as Effects, with time limits and the errors RaceIQ shows. */
export function createWorkerApi(options: LiveClientOptions): WorkerApi {
  const fetcher = options.fetch ?? globalThis.fetch;
  const { signInUrl, ...calls } = createLiveClient(options);
  const asEffect = (name: keyof Calls) => (...input: unknown[]) => Effect.tryPromise({
    try: (signal) => {
      const limit = AbortSignal.any([signal, AbortSignal.timeout(name === "sendFile" ? TRANSFER_TIMEOUT_MS : REQUEST_TIMEOUT_MS)]);
      const client = createLiveClient({ ...options, fetch: ((url: string, init?: RequestInit) => fetcher(url, { ...init, signal: limit })) as typeof fetch });
      return (client[name] as (...input: unknown[]) => Promise<unknown>)(...input);
    },
    catch: failureOf,
  });
  return { signInUrl, ...Object.fromEntries((Object.keys(calls) as (keyof Calls)[]).map((name) => [name, asEffect(name)])) } as WorkerApi;
}
