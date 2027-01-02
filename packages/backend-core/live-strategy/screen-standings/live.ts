import type { ScreenPenaltyReading } from "@raceiq/live-engineer-core/race-events/contracts";
import { loadSettings, subscribeSettingsSaved } from "@raceiq/runtime-config/settings";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LiveGapTrendData } from "@raceiq/shared/telemetry/live/gap-trend";
import {
  ScreenStandingsGameSchema,
  type ScreenStandings, type ScreenStandingsGame, type ScreenStandingsRead, type ScreenTireCompound, type ScreenReading, type ScreenStandingsSettings,
} from "@raceiq/shared/telemetry/live/screen-standings";
import { raceLap } from "@raceiq/shared/racing/live/race-time-left";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { Deferred, Effect, Fiber } from "effect";
import { isRaceSession } from "../race-session";
import { LapCountTracker } from "./lap-count";
import type { SpokenBoard } from "./board-drivers";
import { READ_EXPIRES_MS, ScreenStandingsTracker } from "./tracker";
import { TireTracker } from "./tire";
import { validateScreenRead, type TelemetryGaps } from "./validate";

const PACKET_MAX_AGE_MS = 1_000;
const GAME_LIVE_MS = 5_000;
/** After this the shell probably failed to read, so the next reason to read asks again. */
const REQUEST_MAX_AGE_MS = 2_000;
const QUESTION_WAIT_MS = 1_000;

export type RunFork = <A>(effect: Effect.Effect<A>) => Fiber.Fiber<A>;

export interface ScreenStandingsLiveState {
  /** The supported game that sent telemetry in the last seconds. */
  gameId: ScreenStandingsGame | null;
  /** The board should be read: telemetry shows the driver racing, and the setting is on. */
  capture: boolean;
  /** Changes when the board must be read at once and when `capture` changes. */
  readRequest: number;
  /** The gate has been open for a while without an accepted read. */
  unreadable: boolean;
  /** The game shows the time left of a practice session. */
  isPractice: boolean;
  latest: ScreenStandings | null;
}

interface LatestPacket {
  gameId: ScreenStandingsGame | null;
  isLive: boolean;
  position: number;
  lap: number;
  raceTimeS: number;
  atMs: number;
}

interface LiveScreenStandingsDeps {
  now(): number;
  settings(): ScreenStandingsSettings;
  runFork?: RunFork;
}

const gameOf = (gameId: GameId): ScreenStandingsGame | null => ScreenStandingsGameSchema.safeParse(gameId).data ?? null;

function latestPacket(packet: TelemetryPacket, atMs: number): LatestPacket {
  const gameId = gameOf(packet.gameId);
  return {
    gameId,
    isLive: packet.IsRaceOn === 1 && packet.RacePosition > 0 && (gameId !== "ac-evo" || isRaceSession(packet) === true),
    position: packet.RacePosition,
    lap: raceLap(packet),
    raceTimeS: packet.CurrentRaceTime,
    atMs,
  };
}

const isAnotherRace = (previous: LatestPacket, next: LatestPacket): boolean => next.gameId !== previous.gameId || next.lap < previous.lap;

const makesReadsStale = (previous: LatestPacket, next: LatestPacket): boolean => isAnotherRace(previous, next) || next.position !== previous.position;

const needsNewRead = (previous: LatestPacket, next: LatestPacket): boolean =>
  next.gameId === previous.gameId && (next.position !== previous.position || next.lap > previous.lap);

/** Board data of the live session. It lives on the thread of the telemetry pipeline, whose packets decide when to read. */
export class LiveScreenStandings {
  private readonly tracker = new ScreenStandingsTracker();
  private readonly lapCount = new LapCountTracker();
  private readonly tire = new TireTracker();
  private settings: ScreenStandingsSettings | null = null;
  private packet: LatestPacket | null = null;
  private telemetryGaps: TelemetryGaps = { ahead: null, behind: null };
  private openedAtMs: number | null = null;
  private readableAtMs = -Infinity;
  private lastSequence = -1;
  private lastArrivalMs = -Infinity;
  private readRequest = 0;
  /** The request without a read captured after it, and the newest reason to read since then. */
  private openRequest: { atMs: number; againAtMs: number | null } | null = null;
  private question: { atMs: number; settled: Deferred.Deferred<void> } | null = null;
  private readonly runFork: RunFork;
  /** Called when `readRequest` changes. */
  onChange: (() => void) | null = null;

  private readonly deps: LiveScreenStandingsDeps;

  constructor(deps: LiveScreenStandingsDeps) {
    this.deps = deps;
    this.runFork = deps.runFork ?? Effect.runFork;
  }

  settingsChanged(): void {
    this.settings = null;
    this.refreshGate();
  }

  observe(packet: TelemetryPacket): void {
    this.refreshGate();
    const previous = this.packet;
    const next = latestPacket(packet, this.deps.now());
    this.packet = next;
    if (previous && makesReadsStale(previous, next)) this.tracker.clear();
    if (previous && isAnotherRace(previous, next)) {
      this.lapCount.clear();
      this.tire.clear();
    }
    const isOpen = this.refreshGate();
    if (isOpen && previous && needsNewRead(previous, next)) this.requestRead();
  }

  /** Telemetry gaps to the nearest cars, which the board must agree with. */
  observeGaps(trend: LiveGapTrendData | null): void {
    this.telemetryGaps = { ahead: trend?.ahead?.gapS ?? null, behind: trend?.behind?.gapS ?? null };
  }

  /** Forza's race-off packets never reach the pipeline. */
  raceOff(gameId: ScreenStandingsGame): void {
    if (this.packet?.gameId !== gameId) return;
    this.packet.isLive = false;
    this.refreshGate();
  }

  /** A new session or stream; reads captured before it no longer count. */
  reset(): void {
    this.tracker.clear();
    this.lapCount.clear();
    this.tire.clear();
    this.packet = null;
    this.telemetryGaps = { ahead: null, behind: null };
    this.refreshGate();
  }

  private isGateOpen(nowMs: number): boolean {
    const { packet } = this;
    if (!packet?.gameId || !packet.isLive || nowMs - packet.atMs >= PACKET_MAX_AGE_MS) return false;
    this.settings ??= this.deps.settings();
    const { enabled, region } = this.settings[packet.gameId];
    return enabled && region !== null;
  }

  private refreshGate(): boolean {
    const nowMs = this.deps.now();
    const isOpen = this.isGateOpen(nowMs);
    if (isOpen === (this.openedAtMs !== null)) return isOpen;
    this.openedAtMs = isOpen ? nowMs : null;
    if (!isOpen) {
      this.readableAtMs = -Infinity;
      this.tracker.clear();
      this.lapCount.clear();
      this.tire.clear();
      this.openRequest = null;
      this.settleQuestion();
    }
    this.changeReadRequest();
    return isOpen;
  }

  /** Asks the shell for a check now. While one is on its way, at most one more is kept for after it. */
  private requestRead(): void {
    const nowMs = this.deps.now();
    if (this.openRequest && nowMs - this.openRequest.atMs < REQUEST_MAX_AGE_MS) {
      this.openRequest.againAtMs = nowMs;
      return;
    }
    this.openRequest = { atMs: nowMs, againAtMs: null };
    this.changeReadRequest();
  }

  private changeReadRequest(): void {
    this.readRequest++;
    this.onChange?.();
  }

  private answerRequest(capturedAtMs: number): void {
    if (!this.openRequest || capturedAtMs < this.openRequest.atMs) return;
    const { againAtMs } = this.openRequest;
    this.openRequest = null;
    if (againAtMs !== null && capturedAtMs < againAtMs) this.requestRead();
  }

  /** The driver starts a question, whose answer should use the board of this moment. */
  questionAsked(): void {
    this.settleQuestion();
    if (!this.refreshGate()) return;
    this.question = { atMs: this.deps.now(), settled: Deferred.makeUnsafe() };
    this.requestRead();
  }

  private settleQuestion(): void {
    if (this.question) Deferred.doneUnsafe(this.question.settled, Effect.void);
    this.question = null;
  }

  /** Waits for the read the question asked for, until one second after the question. */
  async questionRead(): Promise<void> {
    if (!this.refreshGate() || !this.question) return;
    const leftMs = this.question.atMs + QUESTION_WAIT_MS - this.deps.now();
    if (leftMs <= 0) return;
    await Effect.runPromise(Fiber.join(this.runFork(Deferred.await(this.question.settled).pipe(Effect.timeoutOption(leftMs), Effect.asVoid))));
  }

  read(read: ScreenStandingsRead): { capture: boolean } {
    const isNewer = this.isNextRead(read.sequence);
    const capture = this.refreshGate();
    const { packet, openedAtMs } = this;
    if (!isNewer || !packet || openedAtMs === null || read.gameId !== packet.gameId) return { capture };
    const capturedAtMs = this.deps.now() - read.capturedAgoMs;
    if (capturedAtMs < openedAtMs) return { capture };
    this.answerRequest(capturedAtMs);
    if (read.tire) this.tire.add(read.tire);
    if (read.lapCount) this.lapCount.add(read.lapCount, packet.lap, capturedAtMs);
    const validated = validateScreenRead(read, packet.position, this.telemetryGaps);
    if (validated) {
      this.tracker.add(validated, { gameId: read.gameId, playerPosition: packet.position, capturedAtMs });
      if (validated.readable) this.readableAtMs = capturedAtMs;
      if (this.question && capturedAtMs >= this.question.atMs) this.settleQuestion();
    }
    return { capture };
  }

  /** Sequence 0 starts a new series. So does a lower one after a pause, because the shell may have restarted while nobody listened. */
  private isNextRead(sequence: number): boolean {
    const nowMs = this.deps.now();
    const isNext = sequence === 0 || sequence > this.lastSequence || nowMs - this.lastArrivalMs > READ_EXPIRES_MS;
    if (isNext) {
      this.lastSequence = sequence;
      this.lastArrivalMs = nowMs;
    }
    return isNext;
  }

  /** Changes with every board read. */
  get readId(): number {
    return this.lastSequence;
  }

  get standings(): ScreenStandings | null {
    return this.refreshGate() ? this.tracker.standings(this.deps.now()) : null;
  }

  /** What the Race Engineer may call other cars by. Null while RaceIQ does not read the board. */
  get spokenBoard(): SpokenBoard | null {
    if (!this.refreshGate() || !this.packet?.gameId) return null;
    return { standings: this.tracker.standings(this.deps.now()), sayDriversBy: this.settings?.[this.packet.gameId].sayDriversBy ?? "name" };
  }

  get totalLaps(): number | null {
    return this.refreshGate() ? this.lapCount.totalLaps : null;
  }

  get practiceTimeLeftS(): number | null {
    return this.refreshGate() ? this.lapCount.practiceTimeLeftS(this.deps.now()) : null;
  }

  get tireCompound(): ScreenTireCompound | null {
    return this.refreshGate() ? this.tire.compound : null;
  }

  /**
   * What the recording keeps with a frame that `observe` has not seen yet. Null when the frame may belong to
   * another race than the last read.
   */
  recordedReading(frame: Pick<TelemetryPacket, "gameId" | "LapNumber" | "RacePosition" | "CurrentRaceTime">): ScreenReading | null {
    const { packet } = this;
    if (!this.refreshGate() || !packet || frame.gameId !== packet.gameId || frame.RacePosition === 0) return null;
    if (raceLap(frame) < packet.lap || frame.CurrentRaceTime < packet.raceTimeS) return null;
    const penalty = frame.RacePosition === packet.position ? this.tracker.ownPenalty(this.deps.now()) : null;
    return { totalLaps: this.lapCount.totalLaps, tireCompound: this.tire.compound, penalty };
  }

  get penalties(): ScreenPenaltyReading[] {
    return this.refreshGate() ? this.tracker.penalties(this.deps.now()) : [];
  }

  get state(): ScreenStandingsLiveState {
    const nowMs = this.deps.now();
    const capture = this.refreshGate();
    const isGameLive = this.packet !== null && nowMs - this.packet.atMs <= GAME_LIVE_MS;
    return {
      gameId: isGameLive ? this.packet!.gameId : null,
      capture,
      readRequest: this.readRequest,
      unreadable: this.openedAtMs !== null && nowMs - Math.max(this.openedAtMs, this.readableAtMs) >= READ_EXPIRES_MS,
      isPractice: capture && this.lapCount.isPractice(nowMs),
      latest: this.standings,
    };
  }
}

/** The board of this thread's own live pipeline. */
export const liveScreenStandings = new LiveScreenStandings({
  now: Date.now,
  settings: () => loadSettings({ syncLaunchOnLogin: false }).screenStandings,
});
subscribeSettingsSaved(() => liveScreenStandings.settingsChanged());
