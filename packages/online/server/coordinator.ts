import { Cause, Effect, Fiber, Queue } from "effect";
import type { Duration } from "effect";
import { notifyOnlineSync, subscribeOnlineSync } from "./sync-events";
import { OnlineAdapterError } from "./adapter-error";
import { FIRST_RESULT_CHECK_MS, type OnlineUploadAttemptResult, type OnlineUploadContext, type OnlineUploadDispatcher } from "./upload-dispatch";
import type { WorkerUpload } from "./worker-api";

const RECONCILE_INTERVAL = "60 seconds";
/** A faster lap on the same car and track replaces a waiting one, so a driver who keeps improving sends once per wait. */
const UPLOAD_WAIT_MS = 6 * 60 * 60 * 1000;
const LONGEST_RESULT_CHECK_MS = 60 * 60 * 1000;
/** An accepted lap only changes when someone removes it. */
const ACCEPTED_LAP_CHECK_MS = 24 * 60 * 60 * 1000;

const call = <T>(run: () => Promise<T>) => Effect.tryPromise({ try: run, catch: (cause) => cause });

interface OnlineUploadPassPort {
  refillOnlineWinners(): Promise<void>;
  getOnlineUploadWinnerPage(cursor: number | null, limit: number, recordedBefore: Date): Promise<{ items: { lapId: number }[]; nextCursor: number | null }>;
  isUploadContextCurrent(context: OnlineUploadContext): boolean;
  dispatch: OnlineUploadDispatcher;
  onAttempt?(context: OnlineUploadContext, lapId: number, result: OnlineUploadAttemptResult | null): void;
}
/** Sends every winner that has waited long enough; stops at the first answer that applies to all of them. */
export function createOnlineUploadPass(port: OnlineUploadPassPort, now: () => number = Date.now): (context: OnlineUploadContext) => Promise<void> {
  return (context) => Effect.runPromise(Effect.gen(function* () {
    yield* call(() => port.refillOnlineWinners());
    const recordedBefore = new Date(now() - UPLOAD_WAIT_MS);
    let cursor: number | null = null;
    do {
      const from: number | null = cursor;
      const page: Awaited<ReturnType<OnlineUploadPassPort["getOnlineUploadWinnerPage"]>> = yield* call(() => port.getOnlineUploadWinnerPage(from, 100, recordedBefore));
      for (const { lapId } of page.items) {
        if (!port.isUploadContextCurrent(context)) return;
        port.onAttempt?.(context, lapId, null);
        const result = yield* call(() => port.dispatch(lapId, () => port.isUploadContextCurrent(context))).pipe(
          Effect.tapCause(() => Effect.sync(() => port.onAttempt?.(context, lapId, { status: "skipped", error: null }))));
        port.onAttempt?.(context, lapId, result);
        if (result.status === "paused") return;
      }
      cursor = page.nextCursor;
    } while (cursor !== null);
  }));
}

type SentLapState = Pick<WorkerUpload, "reason" | "rank"> & { status: WorkerUpload["status"] | "removed" };
interface OnlineUploadFollowPort<Account extends { accountId: string }> {
  getAccountContext(): Promise<Account | null>;
  isAccountContextCurrent(context: Account): boolean;
  getUpload(uploadId: string, context: Account): Promise<WorkerUpload>;
  getOnlineLapsToFollow(accountId: string, now: Date): Promise<{ lapId: number; remoteJobId: string; uploadedAt: string }[]>;
  setOnlineLapServerState(lapId: number, remoteJobId: string, state: SentLapState, nextCheckAt: string | null): Promise<boolean>;
  setOnlineLapNextCheck(lapId: number, remoteJobId: string, nextCheckAt: string): Promise<boolean>;
  reofferOnlineLap(lapId: number, remoteJobId: string): Promise<boolean>;
}
const PENDING: ReadonlySet<SentLapState["status"]> = new Set(["reserved", "waiting", "checking", "held"]);
const REMOVED: SentLapState = { status: "removed", reason: null, rank: null };

/** Asks for the result of sent laps, less often the longer a lap has waited. The next check is stored, so a restart changes nothing. */
export function createOnlineUploadFollower<Account extends { accountId: string }>(port: OnlineUploadFollowPort<Account>, now: () => number = Date.now): () => Promise<void> {
  return () => Effect.runPromise(Effect.gen(function* () {
    const context = yield* call(() => port.getAccountContext());
    if (!context) return;
    for (const { lapId, remoteJobId, uploadedAt } of yield* call(() => port.getOnlineLapsToFollow(context.accountId, new Date(now())))) {
      if (!port.isAccountContextCurrent(context)) return;
      const wait = Math.min(LONGEST_RESULT_CHECK_MS, Math.max(FIRST_RESULT_CHECK_MS, (now() - Date.parse(uploadedAt)) / 10));
      const nextCheckAt = new Date(now() + wait).toISOString();
      const state = yield* call((): Promise<SentLapState> => port.getUpload(remoteJobId, context)).pipe(
        Effect.catch((cause) => Effect.succeed(cause instanceof OnlineAdapterError && cause.code === "not_found" ? REMOVED : null)));
      if (!port.isAccountContextCurrent(context)) return;
      if (!state) {
        yield* call(() => port.setOnlineLapNextCheck(lapId, remoteJobId, nextCheckAt));
        return;
      }
      if (state.status === "expired") {
        yield* call(() => port.reofferOnlineLap(lapId, remoteJobId));
        continue;
      }
      yield* call(() => port.setOnlineLapServerState(lapId, remoteJobId, state,
        state.status === "accepted" ? new Date(now() + ACCEPTED_LAP_CHECK_MS).toISOString() : PENDING.has(state.status) ? nextCheckAt : null));
    }
  }));
}

type OnlineUploadCoordinatorService = {
  getUploadContext: () => Promise<OnlineUploadContext | null>;
  isUploadContextCurrent: (context: OnlineUploadContext) => boolean;
  scan: (context: OnlineUploadContext) => Promise<void>;
  follow: () => Promise<void>;
};

type OnlineUploadCoordinatorTestOptions = {
  readonly reconciliationInterval?: Duration.Input;
};
interface OnlineUploadCoordinator { readonly ready: Promise<void>; readonly completion: Promise<void>; stop(): Promise<void> }

export function startOnlineUploadCoordinator(
  service: OnlineUploadCoordinatorService,
  testOptions: OnlineUploadCoordinatorTestOptions = {},
): OnlineUploadCoordinator {
  const wakeups = Effect.runSync(Queue.sliding<void>(1));
  let stopping = false;
  const started = Promise.withResolvers<void>();
  const unsubscribe = subscribeOnlineSync(() => { void Effect.runPromise(Queue.offer(wakeups, undefined)); });
  const program = Effect.gen(function*() {
    started.resolve();
    while (!stopping) {
      const context = yield* Effect.tryPromise({ try: () => service.getUploadContext(), catch: (error) => error }).pipe(
        Effect.catchCause((cause) => Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.sync(() => { console.error("[OnlineUpload] Credentials unavailable"); return null; })),
      );
      if (context && !stopping && service.isUploadContextCurrent(context)) {
        yield* Effect.tryPromise({ try: () => service.scan(context), catch: (error) => error }).pipe(
          Effect.catchCause((cause) => Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.sync(() => { console.error("[OnlineUpload] Upload pass unavailable"); })),
        );
      }
      if (!stopping) {
        yield* call(() => service.follow()).pipe(
          Effect.catchCause((cause) => Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.sync(() => { console.error("[OnlineUpload] Result check unavailable"); })),
        );
      }
      if (!stopping) yield* Effect.race(Queue.take(wakeups), Effect.sleep(testOptions.reconciliationInterval ?? RECONCILE_INTERVAL));
    }
  });
  const fiber = Effect.runFork(program);
  const completion = Effect.runPromise(Fiber.await(fiber)).then(() => {
    if (!stopping) { const failure = new Error("Online upload runtime unavailable"); started.reject(failure); throw failure; }
  });
  notifyOnlineSync();
  return {
    ready: started.promise,
    completion,
    async stop() {
      stopping = true;
      unsubscribe();
      await Effect.runPromise(Queue.offer(wakeups, undefined));
      await Effect.runPromise(Fiber.await(fiber));
    },
  };
}
