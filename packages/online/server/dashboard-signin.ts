import { randomUUID } from "node:crypto";
import { Effect } from "effect";
import type { OnlineAdapterError } from "./adapter-error";
import { beginSignIn, SignInError, type SignInAttempt } from "./desktop-auth";
import type { Profile } from "@speedhq/live-client";
import type { WorkerApi } from "./worker-api";

const ATTEMPT_TTL_MS = 10 * 60_000;
const MAX_ATTEMPTS = 128;
type Attempt = { signIn: SignInAttempt; expiresAt: number; consumed: boolean };
type Completion = { token: string; profile: Profile; expiresAt: number };

export function createDashboardSignIn(api: WorkerApi) {
  const attempts = new Map<string, Attempt>();
  const completions = new Map<string, Completion>();
  const prune = () => {
    const now = Date.now();
    for (const [id, attempt] of attempts) if (attempt.expiresAt <= now) { attempt.signIn.cancel(); attempts.delete(id); }
    for (const [id, completion] of completions) if (completion.expiresAt <= now) completions.delete(id);
  };
  return {
    begin(callbackUrl: string) {
      prune();
      if (attempts.size + completions.size >= MAX_ATTEMPTS) throw new SignInError("too_many_attempts");
      const signIn = beginSignIn(api, callbackUrl);
      const attemptId = randomUUID();
      const expiresAt = Date.now() + ATTEMPT_TTL_MS;
      attempts.set(attemptId, { signIn, expiresAt, consumed: false });
      return { attemptId, authorizationUrl: signIn.authorizationUrl, expiresAt };
    },
    complete: (attemptId: string, callbackUrl: string) => Effect.suspend((): Effect.Effect<{ userId: string }, SignInError | OnlineAdapterError> => {
      prune();
      const attempt = attempts.get(attemptId);
      if (!attempt || attempt.consumed) return Effect.fail(new SignInError("auth_failed"));
      attempt.consumed = true;
      const isCurrent = () => attempts.get(attemptId) === attempt && attempt.expiresAt > Date.now();
      return Effect.gen(function* () {
        const token = yield* attempt.signIn.complete(callbackUrl);
        const profile = yield* api.me(token).pipe(
          Effect.flatMap((me): Effect.Effect<Profile, SignInError> => isCurrent() ? Effect.succeed(me) : Effect.fail(new SignInError("auth_failed"))),
          Effect.tapError(() => api.signOut(token).pipe(Effect.ignore)),
        );
        completions.set(attemptId, { token, profile, expiresAt: attempt.expiresAt });
        return { userId: profile.userId };
      }).pipe(Effect.ensuring(Effect.sync(() => { if (attempts.get(attemptId) === attempt) attempts.delete(attemptId); })));
    }),
    consume(attemptId: string): { token: string; profile: Profile } {
      prune();
      const completion = completions.get(attemptId);
      if (!completion) throw new SignInError("auth_failed");
      completions.delete(attemptId);
      return completion;
    },
    cancel(attemptId: string) {
      attempts.get(attemptId)?.signIn.cancel();
      attempts.delete(attemptId);
      completions.delete(attemptId);
    },
  };
}
