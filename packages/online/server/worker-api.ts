import { Effect } from "effect";
import { z } from "zod";
import type { ChannelPlatform } from "../contracts/index";
import { OnlineAdapterError, type OnlineFailureCode } from "./adapter-error";

const REQUEST_TIMEOUT_MS = 8_000;
const TRANSFER_TIMEOUT_MS = 600_000;

const PolicySchema = z.object({ termsVersion: z.string().min(1), privacyVersion: z.string().min(1), termsUrl: z.url({ protocol: /^https$/ }), privacyUrl: z.url({ protocol: /^https$/ }) });
const ChannelSchema = z.object({ id: z.string(), name: z.string().min(1), url: z.url({ protocol: /^https$/ }) }).nullable().default(null);
const ChannelsSchema = z.object({ youtube: ChannelSchema, twitch: ChannelSchema, kick: ChannelSchema });
const ChannelsAnswerSchema = z.object({ channels: ChannelsSchema });
const ProfileSchema = z.object({
  userId: z.string().min(1),
  displayName: z.string(),
  avatarUrl: z.url({ protocol: /^https$/ }).nullable(),
  /** A server from before names and channels leaves these out. */
  email: z.string().nullable().default(null),
  signedInWith: z.string().default("discord"),
  nameChosen: z.boolean().default(false),
  nextNameChangeAt: z.string().nullable().default(null),
  channels: ChannelsSchema.default({ youtube: null, twitch: null, kick: null }),
  connectable: z.array(z.string()).default([]),
  invited: z.boolean(),
  consent: z.object({ termsVersion: z.string(), privacyVersion: z.string(), acceptedAt: z.string() }).nullable(),
  sharing: z.boolean(),
});
const UploadSchema = z.object({
  id: z.string(),
  status: z.enum(["reserved", "waiting", "checking", "held", "accepted", "refused", "failed", "expired"]),
  reason: z.string().nullable(),
  rank: z.number().int().nullable(),
});
const TicketSchema = z.object({ id: z.string(), status: z.literal("reserved"), uploadUrl: z.url(), headers: z.record(z.string(), z.string()), expiresAt: z.string() });
const NotRankedSchema = z.object({ status: z.literal("not_ranked"), timeToBeatMs: z.number().nullable() });
const RecordingSchema = z.object({ url: z.url(), expiresAt: z.string() });
const TokenSchema = z.object({ token: z.string().min(1) });
const GoneSchema = z.object({ gone: z.array(z.string()) });
const FailureSchema = z.object({ error: z.string() });

export type WorkerProfile = z.infer<typeof ProfileSchema>;
export type WorkerUpload = z.infer<typeof UploadSchema>;
type WorkerUploadTicket = z.infer<typeof TicketSchema>;
export interface WorkerUploadRequest {
  idempotencyKey: string;
  gameId: "ac-evo";
  carId: string;
  trackId: string;
  layoutId: string;
  lapTimeMs: number;
  bytes: number;
  sha256: string;
}

const FAILURES: Record<string, { code: OnlineFailureCode; retryable: boolean }> = {
  sign_in_required: { code: "auth_failed", retryable: false },
  account_blocked: { code: "account_unavailable", retryable: false },
  not_invited: { code: "not_invited", retryable: true },
  consent_required: { code: "consent_required", retryable: false },
  sharing_off: { code: "sharing_required", retryable: false },
  not_found: { code: "not_found", retryable: false },
  upload_in_progress: { code: "upload_in_progress", retryable: true },
  file_missing: { code: "service_unavailable", retryable: true },
  file_too_large: { code: "recording_too_large", retryable: false },
  daily_limit: { code: "rate_limited", retryable: true },
  too_many_requests: { code: "rate_limited", retryable: true },
  uploads_paused: { code: "uploads_paused", retryable: true },
  name_taken: { code: "name_taken", retryable: false },
  name_not_allowed: { code: "name_not_allowed", retryable: false },
  name_changed_recently: { code: "name_changed_recently", retryable: false },
  invalid_request: { code: "invalid_request", retryable: false },
  unsupported_game: { code: "unsupported_game", retryable: false },
};

const failureOf = async (response: Response) => {
  const body = FailureSchema.safeParse(await response.json().catch(() => null));
  const known = body.success ? FAILURES[body.data.error] : undefined;
  if (known) return new OnlineAdapterError(known.code, known.retryable, null, response.status);
  return response.status >= 500
    ? new OnlineAdapterError("service_unavailable", true, null, response.status)
    : new OnlineAdapterError("invalid_response", false, null, response.status);
};

/** Every call RaceIQ makes to the leaderboard server. Shapes and rules: the AC EVO leaderboard contract in the online repository. */
export function createWorkerApi(options: { baseUrl: string; fetch?: typeof globalThis.fetch }) {
  const base = new URL(options.baseUrl);
  if (base.protocol !== "https:" && base.hostname !== "localhost" && base.hostname !== "127.0.0.1") {
    throw new TypeError("Online service URL must use HTTPS");
  }
  const fetcher = options.fetch ?? globalThis.fetch;
  const address = (path: string) => `${base.origin}/v1${path}`;

  const call = <T>(method: string, path: string, schema: z.ZodType<T>, input: { token?: string; body?: unknown } = {}) => Effect.tryPromise({
    try: async (signal) => {
      const response = await fetcher(address(path), {
        method,
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
        headers: {
          ...(input.token ? { Authorization: `Bearer ${input.token}` } : {}),
          ...(input.body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }),
      });
      if (!response.ok) throw await failureOf(response);
      const parsed = schema.safeParse(response.status === 204 ? undefined : await response.json());
      if (!parsed.success) throw new OnlineAdapterError("invalid_response", false, null, response.status);
      return parsed.data;
    },
    catch: (cause) => cause instanceof OnlineAdapterError ? cause : new OnlineAdapterError("offline", true),
  });
  const nothing = z.undefined();

  return {
    policy: () => call("GET", "/policy", PolicySchema),
    signInUrl: (input: { redirectUri: string; codeChallenge: string; state: string }) => `${base.origin}/sign-in?${new URLSearchParams(input)}`,
    exchangeCode: (input: { code: string; codeVerifier: string }) => call("POST", "/auth/token", TokenSchema, { body: input }).pipe(Effect.map(({ token }) => token)),
    signOut: (token: string) => call("POST", "/auth/sign-out", nothing, { token }),
    me: (token: string) => call("GET", "/me", ProfileSchema, { token }),
    setSharing: (token: string, body: { sharing: boolean; termsVersion: string; privacyVersion: string }) => call("PUT", "/me/sharing", ProfileSchema, { token, body }),
    setName: (token: string, displayName: string | null) => call("PUT", "/me/name", ProfileSchema, { token, body: { displayName } }),
    connectChannel: (token: string, body: { platform: ChannelPlatform; redirectUri: string; state: string }) =>
      call("POST", "/me/channels/connect", z.object({ authorizationUrl: z.url() }), { token, body }).pipe(Effect.map(({ authorizationUrl }) => authorizationUrl)),
    completeChannel: (token: string, code: string) => call("POST", "/me/channels/complete", ChannelsAnswerSchema, { token, body: { code } }).pipe(Effect.map(({ channels }) => channels)),
    removeChannel: (token: string, platform: ChannelPlatform) => call("DELETE", `/me/channels/${platform}`, ChannelsAnswerSchema, { token }).pipe(Effect.map(({ channels }) => channels)),
    exportAccount: (token: string) => call("GET", "/me/export", z.record(z.string(), z.unknown()), { token }),
    deleteAccount: (token: string) => call("DELETE", "/me", z.object({ status: z.literal("deleting") }), { token }),
    goneAccounts: (userIds: string[]) => call("POST", "/accounts/gone", GoneSchema, { body: { userIds } }).pipe(Effect.map(({ gone }) => gone)),
    /** A repeated `idempotencyKey` answers with the upload it made before, whatever became of it. */
    requestUpload: (token: string, body: WorkerUploadRequest) => call("POST", "/uploads", z.union([TicketSchema, NotRankedSchema, UploadSchema]), { token, body }),
    /** The storage address carries its own permission, so the driver's token is never sent there. */
    sendFile: (ticket: WorkerUploadTicket, recording: Uint8Array<ArrayBuffer>) => Effect.tryPromise({
      try: async (signal) => {
        const response = await fetcher(ticket.uploadUrl, {
          method: "PUT", headers: ticket.headers, body: recording, redirect: "error",
          signal: AbortSignal.any([signal, AbortSignal.timeout(TRANSFER_TIMEOUT_MS)]),
        });
        if (!response.ok) throw new OnlineAdapterError("service_unavailable", true, null, response.status);
      },
      catch: (cause) => cause instanceof OnlineAdapterError ? cause : new OnlineAdapterError("offline", true),
    }),
    completeUpload: (token: string, id: string) => call("POST", `/uploads/${id}/complete`, UploadSchema, { token }),
    upload: (token: string, id: string) => call("GET", `/uploads/${id}`, UploadSchema, { token }),
    removeLap: (token: string, lapId: string) => call("DELETE", `/laps/${lapId}`, nothing, { token }),
    recording: (token: string, lapId: string) => call("GET", `/laps/${lapId}/recording`, RecordingSchema, { token }),
  };
}
export type WorkerApi = ReturnType<typeof createWorkerApi>;
