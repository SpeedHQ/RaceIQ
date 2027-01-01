import {
  isScreenStandingsEditActive, type ScreenStandingsConfig, type ScreenStandingsEditReport, type ScreenStandingsEditRequest,
  type ScreenStandingsEditStatus, type ScreenStandingsGame, type ScreenStandingsRegions, type ScreenStandingsProblem, type ScreenStandingsRead, type ScreenStandingsSettings,
  type ScreenStandingsState, type ScreenStandingsStatus,
} from "@raceiq/shared/telemetry/live/screen-standings";
import { Deferred, type Duration, Effect, Fiber } from "effect";
import type { RunFork, ScreenStandingsLiveState } from "./live";

/** The desktop shell asks for the config every 2 seconds. */
const SHELL_GONE_MS = 10_000;
const CONFIG_HELD_FOR = "2 seconds";

/** The part that runs beside the telemetry pipeline, which may be another thread. */
export interface ScreenStandingsLivePort {
  read(read: ScreenStandingsRead): Promise<{ capture: boolean }>;
  state(): Promise<ScreenStandingsLiveState>;
  questionAsked(): void;
}

interface ScreenStandingsServiceDeps {
  live: ScreenStandingsLivePort;
  settings(): ScreenStandingsSettings;
  /** Throws when the regions could not be stored. */
  saveRegions(gameId: ScreenStandingsGame, regions: ScreenStandingsRegions): void;
  /** A supported game whose process runs, for when it sends no telemetry. */
  runningGame(): ScreenStandingsGame | null;
  now?(): number;
  runFork?: RunFork;
}

interface Edit extends ScreenStandingsEditRequest { editId: string; status: ScreenStandingsEditStatus }

const FORGOTTEN: { after: Duration.Input; status: null } = { after: "5 minutes", status: null };
/** What becomes of an edit that stays in one state. */
const LEFT_ALONE: Record<ScreenStandingsEditStatus["state"], { after: Duration.Input; status: ScreenStandingsEditStatus | null }> = {
  waiting: { after: "15 seconds", status: { state: "failed", problem: "unsupported" } },
  open: { after: SHELL_GONE_MS, status: { state: "cancelled" } },
  saved: FORGOTTEN,
  cancelled: FORGOTTEN,
  failed: FORGOTTEN,
};

const aborted = (signal: AbortSignal): Effect.Effect<void> => Effect.callback((resume) => {
  const stop = () => resume(Effect.void);
  if (signal.aborted) stop();
  signal.addEventListener("abort", stop, { once: true });
  return Effect.sync(() => signal.removeEventListener("abort", stop));
});

export class ScreenStandingsService {
  private readonly runFork: RunFork;
  /** Changes of the edit; the shell learns of them through `readRequest` too. */
  private editChanges = 0;
  /** Completed and replaced when `readRequest` may have changed. */
  private change = Deferred.makeUnsafe<void>();
  private readonly closing = new AbortController();
  private edit: Edit | null = null;
  private editTimer: Fiber.Fiber<void> | null = null;
  private problem: ScreenStandingsProblem | null = null;
  private shellSeenAtMs = -Infinity;
  private loggedState: string | null = null;
  private isReadLogged = false;
  private readonly now: () => number;

  private readonly deps: ScreenStandingsServiceDeps;

  constructor(deps: ScreenStandingsServiceDeps) {
    this.deps = deps;
    this.runFork = deps.runFork ?? Effect.runFork;
    this.now = deps.now ?? Date.now;
  }

  /** With the last `readRequest` the shell knows, the answer is held until there is news, but never for long. */
  async config(after: number | null, signal: AbortSignal): Promise<ScreenStandingsConfig> {
    this.shellSeenAtMs = this.now();
    if (this.edit?.status.state === "open") this.keepEdit(this.edit);
    if (after !== null) await Effect.runPromise(Fiber.join(this.runFork(this.news(after, signal).pipe(Effect.timeoutOption(CONFIG_HELD_FOR), Effect.asVoid))));
    return this.readConfig();
  }

  private news(after: number, signal: AbortSignal): Effect.Effect<void> {
    const released = AbortSignal.any([signal, this.closing.signal]);
    return Effect.gen({ self: this }, function* () {
      while (!released.aborted) {
        const { change } = this;
        const { readRequest } = yield* Effect.promise(() => this.readConfig());
        if (readRequest !== after) return;
        yield* Effect.raceFirst(Deferred.await(change), aborted(released));
      }
    });
  }

  /** Lets held config requests look again. */
  changed(): void {
    const { change } = this;
    this.change = Deferred.makeUnsafe();
    Deferred.doneUnsafe(change, Effect.void);
  }

  /** Releases held config requests and holds no more. */
  close(): void {
    this.closing.abort();
    this.editTimer?.interruptUnsafe();
  }

  questionAsked(): void {
    this.deps.live.questionAsked();
  }

  private async readConfig(): Promise<ScreenStandingsConfig> {
    const live = await this.deps.live.state();
    const gameId = live.gameId ?? this.deps.runningGame();
    const { edit } = this;
    const settings = this.deps.settings();
    this.logState(gameId, live);
    return {
      gameId,
      capture: live.capture,
      readRequest: live.readRequest + this.editChanges,
      region: gameId ? settings[gameId].region : null,
      lapRegion: gameId ? settings[gameId].lapRegion : undefined,
      tireRegion: gameId ? settings[gameId].tireRegion : undefined,
      edit: edit && isScreenStandingsEditActive(edit.status) ? { editId: edit.editId, gameId: edit.gameId, region: settings[edit.gameId].region, lapRegion: settings[edit.gameId].lapRegion, tireRegion: settings[edit.gameId].tireRegion, labels: edit.labels } : null,
    };
  }

  async read(read: ScreenStandingsRead): Promise<{ capture: boolean }> {
    const answer = await this.deps.live.read(read);
    if (!this.isReadLogged) {
      this.isReadLogged = true;
      const { sequence, capturedAgoMs, rows, lapCount, tire } = read;
      console.log(`[OCR] First read: ${JSON.stringify({ sequence, capturedAgoMs, gaps: rows.map(({ gap }) => gap?.text ?? null), lapCount, tire, ...answer })}`);
    }
    return answer;
  }

  /** The desktop app asks for the config all the time, so a missing line means that it does not. */
  private logState(gameId: ScreenStandingsGame | null, live: ScreenStandingsLiveState): void {
    const state = `${this.stateOf(gameId, live)} (game ${gameId}, capture ${live.capture}, problem ${this.problem})`;
    if (state === this.loggedState) return;
    this.loggedState = state;
    this.isReadLogged = false;
    console.log(`[OCR] ${state}`);
  }

  async status(askedGameId: ScreenStandingsGame | null): Promise<ScreenStandingsStatus> {
    const live = await this.deps.live.state();
    const gameId = live.gameId ?? this.deps.runningGame() ?? askedGameId;
    return { state: this.stateOf(gameId, live), gameId, latest: live.latest };
  }

  private stateOf(gameId: ScreenStandingsGame | null, { capture, unreadable, isPractice, latest }: ScreenStandingsLiveState): ScreenStandingsState {
    if (this.problem === "unsupported" || this.now() - this.shellSeenAtMs > SHELL_GONE_MS) return "unsupported";
    const settings = this.deps.settings();
    if (gameId === null) return Object.values(settings).some(({ enabled }) => enabled) ? "waiting-for-race" : "off";
    if (!settings[gameId].enabled) return "off";
    if (settings[gameId].region === null) return "needs-region";
    if (this.problem) return this.problem;
    if (!capture) return "waiting-for-race";
    if (isPractice && latest === null) return "practice";
    return unreadable ? "unreadable" : "reading";
  }

  setProblem(problem: ScreenStandingsProblem | null): void {
    this.problem = problem;
  }

  private keepEdit(edit: Edit): void {
    this.editTimer?.interruptUnsafe();
    this.edit = edit;
    const { after, status } = LEFT_ALONE[edit.status.state];
    this.editTimer = this.runFork(Effect.sleep(after).pipe(Effect.andThen(Effect.sync(() => {
      this.editTimer = null;
      if (status) this.changeEdit({ ...edit, status });
      else this.edit = null;
    }))));
  }

  private changeEdit(edit: Edit): void {
    this.keepEdit(edit);
    this.editChanges++;
    this.changed();
  }

  private editOf(editId: string): Edit | null {
    return this.edit?.editId === editId ? this.edit : null;
  }

  startEdit(request: ScreenStandingsEditRequest): { editId: string } {
    const editId = crypto.randomUUID();
    this.changeEdit({ ...request, editId, status: { state: "waiting" } });
    return { editId };
  }

  editStatus(editId: string): ScreenStandingsEditStatus | null {
    return this.editOf(editId)?.status ?? null;
  }

  /** False when the edit is unknown. A finished edit keeps its result. */
  cancelEdit(editId: string): boolean {
    const edit = this.editOf(editId);
    if (!edit) return false;
    if (isScreenStandingsEditActive(edit.status)) this.changeEdit({ ...edit, status: { state: "cancelled" } });
    return true;
  }

  /** False when the edit is unknown or finished. Throws when the regions could not be stored; the edit then stays as it was. */
  reportEdit(editId: string, report: ScreenStandingsEditReport): boolean {
    const edit = this.editOf(editId);
    if (!edit || !isScreenStandingsEditActive(edit.status)) return false;
    if (report.state === "saved") this.deps.saveRegions(edit.gameId, { region: report.region, lapRegion: report.lapRegion, tireRegion: report.tireRegion });
    this.changeEdit({ ...edit, status: report.state === "saved" ? { state: "saved" } : report });
    return true;
  }
}
