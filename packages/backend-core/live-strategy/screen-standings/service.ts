import {
  type ScreenStandingsConfig, type ScreenStandingsGame, type ScreenStandingsProblem, type ScreenStandingsRead, type ScreenStandingsSettings,
  type ScreenStandingsState, type ScreenStandingsStatus, type ScreenStandingsTestRequest,
} from "@raceiq/shared/telemetry/live/screen-standings";
import { type Duration, Effect, Fiber } from "effect";
import type { ScreenStandingsLiveState } from "./live";

const KEPT_FOR = "5 minutes";
/** The dialog has given up by then, and a late capture would surprise the driver. */
const UNANSWERED_KEPT_FOR = "15 seconds";
/** The desktop shell asks for the config every 2 seconds. */
const SHELL_GONE_MS = 10_000;

/** The part that runs beside the telemetry pipeline, which may be another thread. */
export interface ScreenStandingsLivePort {
  read(read: ScreenStandingsRead): Promise<{ capture: boolean }>;
  state(): Promise<ScreenStandingsLiveState>;
}

interface ScreenStandingsServiceDeps {
  live: ScreenStandingsLivePort;
  settings(): ScreenStandingsSettings;
  /** A supported game whose process runs, for when it sends no telemetry. */
  runningGame(): ScreenStandingsGame | null;
  now?(): number;
  runFork?(effect: Effect.Effect<void>): Fiber.Fiber<void>;
}

/** One value in memory that is dropped after a while. */
class ExpiringSlot<T> {
  current: T | null = null;
  private expiry: Fiber.Fiber<void> | null = null;

  private readonly runFork: (effect: Effect.Effect<void>) => Fiber.Fiber<void>;

  constructor(runFork: (effect: Effect.Effect<void>) => Fiber.Fiber<void>) {
    this.runFork = runFork;
  }

  set(value: T, keptFor: Duration.Input = KEPT_FOR): void {
    this.clear();
    this.current = value;
    this.expiry = this.runFork(Effect.sleep(keptFor).pipe(Effect.andThen(Effect.sync(() => { this.current = null; }))));
  }

  clear(): void {
    this.expiry?.interruptUnsafe();
    this.expiry = null;
    this.current = null;
  }
}

interface Snapshot { requestId: string; gameId: ScreenStandingsGame; png: Uint8Array<ArrayBuffer> | null }
interface Test extends ScreenStandingsTestRequest { testId: string; requestId: string; read: ScreenStandingsRead | null }

export class ScreenStandingsService {
  private readonly snapshotSlot: ExpiringSlot<Snapshot>;
  private readonly testSlot: ExpiringSlot<Test>;
  private problem: ScreenStandingsProblem | null = null;
  private shellSeenAtMs = -Infinity;
  private readonly now: () => number;

  private readonly deps: ScreenStandingsServiceDeps;

  constructor(deps: ScreenStandingsServiceDeps) {
    this.deps = deps;
    const runFork = deps.runFork ?? Effect.runFork;
    this.now = deps.now ?? Date.now;
    this.snapshotSlot = new ExpiringSlot(runFork);
    this.testSlot = new ExpiringSlot(runFork);
  }

  async config(): Promise<ScreenStandingsConfig> {
    this.shellSeenAtMs = this.now();
    const live = await this.deps.live.state();
    const gameId = live.gameId ?? this.deps.runningGame();
    const snapshot = this.snapshotSlot.current;
    const test = this.testSlot.current;
    return {
      gameId,
      capture: live.capture,
      region: gameId ? this.deps.settings()[gameId].region : null,
      snapshot: snapshot && !snapshot.png ? { requestId: snapshot.requestId, gameId: snapshot.gameId } : null,
      test: test && !test.read ? { testId: test.testId, requestId: test.requestId, gameId: test.gameId, region: test.region } : null,
    };
  }

  read(read: ScreenStandingsRead): Promise<{ capture: boolean }> {
    return this.deps.live.read(read);
  }

  async status(askedGameId: ScreenStandingsGame | null): Promise<ScreenStandingsStatus> {
    const live = await this.deps.live.state();
    const gameId = live.gameId ?? this.deps.runningGame() ?? askedGameId;
    return { state: this.stateOf(gameId, live), gameId, latest: live.latest };
  }

  private stateOf(gameId: ScreenStandingsGame | null, { capture, unreadable }: ScreenStandingsLiveState): ScreenStandingsState {
    if (this.problem === "unsupported" || this.now() - this.shellSeenAtMs > SHELL_GONE_MS) return "unsupported";
    const settings = this.deps.settings();
    if (gameId === null) return Object.values(settings).some(({ enabled }) => enabled) ? "waiting-for-race" : "off";
    if (!settings[gameId].enabled) return "off";
    if (settings[gameId].region === null) return "needs-region";
    if (this.problem) return this.problem;
    if (!capture) return "waiting-for-race";
    return unreadable ? "unreadable" : "reading";
  }

  setProblem(problem: ScreenStandingsProblem | null): void {
    this.problem = problem;
  }

  requestSnapshot(gameId: ScreenStandingsGame): { requestId: string } {
    const requestId = crypto.randomUUID();
    this.testSlot.clear();
    this.snapshotSlot.set({ requestId, gameId, png: null }, UNANSWERED_KEPT_FOR);
    return { requestId };
  }

  private snapshotOf(requestId: string): Snapshot | null {
    const snapshot = this.snapshotSlot.current;
    return snapshot?.requestId === requestId ? snapshot : null;
  }

  storeSnapshot(requestId: string, png: Uint8Array<ArrayBuffer>): boolean {
    const snapshot = this.snapshotOf(requestId);
    if (!snapshot) return false;
    this.snapshotSlot.set({ ...snapshot, png });
    return true;
  }

  snapshot(requestId: string): Uint8Array<ArrayBuffer> | null {
    return this.snapshotOf(requestId)?.png ?? null;
  }

  requestTest(requestId: string, request: ScreenStandingsTestRequest): { testId: string } | null {
    if (!this.snapshotOf(requestId)?.png) return null;
    const testId = crypto.randomUUID();
    this.testSlot.set({ ...request, testId, requestId, read: null }, UNANSWERED_KEPT_FOR);
    return { testId };
  }

  storeTest(testId: string, read: ScreenStandingsRead): boolean {
    const test = this.testSlot.current;
    if (test?.testId !== testId) return false;
    this.testSlot.set({ ...test, read });
    return true;
  }

  test(testId: string): ScreenStandingsRead | null {
    const test = this.testSlot.current;
    return test?.testId === testId ? test.read : null;
  }
}
