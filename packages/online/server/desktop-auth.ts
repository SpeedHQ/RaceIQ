import { createHash, randomBytes } from "node:crypto";
import { Effect } from "effect";
import type { OnlineAdapterError } from "./adapter-error";
import type { WorkerApi } from "./worker-api";
import { isSupportedReturnAddress, SIGN_IN_RESULT_PARAMETERS as RESULT_PARAMETERS } from "./worker-protocol";

type SignInErrorCode = "auth_failed" | "auth_cancelled" | "sign_ups_closed" | "banned" | "too_many_requests" | "unsupported_return_address" | "too_many_attempts";
export class SignInError extends Error {
  readonly code: SignInErrorCode;
  constructor(code: SignInErrorCode) {
    super(code);
    this.name = "SignInError";
    this.code = code;
  }
}

export interface SignInAttempt {
  authorizationUrl: string;
  /** Whether this address is the answer to this attempt and not to an older or forged one. */
  owns(callbackUrl: string): boolean;
  /** Turns the answer into a session token. Works once. */
  complete(callbackUrl: string): Effect.Effect<string, SignInError | OnlineAdapterError>;
  cancel(): void;
}

const REFUSALS: Record<string, SignInErrorCode> = {
  access_denied: "auth_cancelled", sign_ups_closed: "sign_ups_closed", banned: "banned", too_many_requests: "too_many_requests",
};
const randomToken = () => randomBytes(32).toString("base64url");

function sortedQuery(url: URL): string {
  const query = new URLSearchParams(url.search);
  for (const key of RESULT_PARAMETERS) query.delete(key);
  query.sort();
  return query.toString();
}

/** Recognises the one browser return that answers this attempt, and not an older or forged one. */
function expectReturn(redirectUri: string) {
  if (!isSupportedReturnAddress(redirectUri)) throw new SignInError("unsupported_return_address");
  const expected = new URL(redirectUri);
  const state = randomToken();
  return {
    state,
    owns(callbackUrl: string): boolean {
      const returned = URL.parse(callbackUrl);
      return returned !== null && returned.origin === expected.origin && returned.pathname === expected.pathname
        && !returned.username && !returned.password && !returned.hash
        && RESULT_PARAMETERS.every((key) => returned.searchParams.getAll(key).length <= 1)
        && returned.searchParams.get("state") === state && sortedQuery(returned) === sortedQuery(expected);
    },
  };
}

export function beginSignIn(api: Pick<WorkerApi, "signInUrl" | "exchangeCode">, redirectUri: string): SignInAttempt {
  const { state, owns } = expectReturn(redirectUri);
  let codeVerifier = randomToken();
  return {
    authorizationUrl: api.signInUrl({ redirectUri, codeChallenge: createHash("sha256").update(codeVerifier).digest("base64url"), state }),
    owns,
    complete: (callbackUrl) => Effect.suspend((): Effect.Effect<string, SignInError | OnlineAdapterError> => {
      const verifier = codeVerifier;
      codeVerifier = "";
      if (!verifier || !owns(callbackUrl)) return Effect.fail(new SignInError("auth_failed"));
      const answer = new URL(callbackUrl).searchParams;
      const refusal = answer.get("error");
      if (refusal !== null) return Effect.fail(new SignInError(REFUSALS[refusal] ?? "auth_failed"));
      const code = answer.get("code");
      return code ? api.exchangeCode({ code, codeVerifier: verifier }) : Effect.fail(new SignInError("auth_failed"));
    }),
    cancel() { codeVerifier = ""; },
  };
}

export function createDesktopAuth(options: { api: WorkerApi; redirectUri: string }) {
  return {
    beginSignIn: () => beginSignIn(options.api, options.redirectUri),
    /** The server confirms the stored token and extends its session in the same call. */
    refreshSession: (token: string) => options.api.me(token),
  };
}
export type DesktopAuth = ReturnType<typeof createDesktopAuth>;
