import type { ScreenPenaltyReading } from "@raceiq/live-engineer-core/race-events/contracts";
import { loadSettings, subscribeSettingsSaved } from "@raceiq/runtime-config/settings";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LiveGapTrendData } from "@raceiq/shared/telemetry/live/gap-trend";
import {
  ScreenStandingsGameSchema,
  type ScreenStandings, type ScreenStandingsGame, type ScreenStandingsRead, type ScreenStandingsSettings,
} from "@raceiq/shared/telemetry/live/screen-standings";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { isRaceSession } from "../race-session";
import { READ_EXPIRES_MS, ScreenStandingsTracker } from "./tracker";
import { validateScreenRead, type TelemetryGaps } from "./validate";

const PACKET_MAX_AGE_MS = 1_000;
const GAME_LIVE_MS = 5_000;

export interface ScreenStandingsLiveState {
  /** The supported game that sent telemetry in the last seconds. */
  gameId: ScreenStandingsGame | null;
  /** The reading gate of the contract. */
  capture: boolean;
  /** The gate has been open for a while without an accepted read. */
  unreadable: boolean;
  latest: ScreenStandings | null;
}

interface LatestPacket {
  gameId: ScreenStandingsGame | null;
  isLive: boolean;
  position: number;
  lap: number;
  atMs: number;
}

interface LiveScreenStandingsDeps {
  now(): number;
  settings(): ScreenStandingsSettings;
}

const gameOf = (gameId: GameId): ScreenStandingsGame | null => ScreenStandingsGameSchema.safeParse(gameId).data ?? null;

/** Board data of the live session. It lives on the thread of the telemetry pipeline, whose packets decide when to read. */
export class LiveScreenStandings {
  private readonly tracker = new ScreenStandingsTracker();
  private settings: ScreenStandingsSettings | null = null;
  private packet: LatestPacket | null = null;
  private telemetryGaps: TelemetryGaps = { ahead: null, behind: null };
  private openedAtMs: number | null = null;
  private readableAtMs = -Infinity;
  private lastSequence = -1;
  private lastArrivalMs = -Infinity;

  private readonly deps: LiveScreenStandingsDeps;

  constructor(deps: LiveScreenStandingsDeps) {
    this.deps = deps;
  }

  settingsChanged(): void {
    this.settings = null;
    this.refreshGate();
  }

  observe(packet: TelemetryPacket): void {
    this.refreshGate();
    const previous = this.packet;
    const gameId = gameOf(packet.gameId);
    this.packet = {
      gameId,
      isLive: packet.IsRaceOn === 1 && packet.RacePosition > 0 && (gameId !== "ac-evo" || isRaceSession(packet) === true),
      position: packet.RacePosition,
      lap: packet.LapNumber,
      atMs: this.deps.now(),
    };
    if (previous && (previous.gameId !== gameId || previous.position !== packet.RacePosition || packet.LapNumber < previous.lap)) this.tracker.clear();
    this.refreshGate();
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
    if (isOpen) this.openedAtMs ??= nowMs;
    else if (this.openedAtMs !== null) {
      this.openedAtMs = null;
      this.readableAtMs = -Infinity;
      this.tracker.clear();
    }
    return isOpen;
  }

  read(read: ScreenStandingsRead): { capture: boolean } {
    const isNewer = this.isNextRead(read.sequence);
    const capture = this.refreshGate();
    const { packet, openedAtMs } = this;
    if (!isNewer || !packet || openedAtMs === null || read.gameId !== packet.gameId) return { capture };
    const capturedAtMs = this.deps.now() - read.capturedAgoMs;
    if (capturedAtMs < openedAtMs) return { capture };
    const validated = validateScreenRead(read, packet.position, this.telemetryGaps);
    if (validated) {
      this.tracker.add(validated, { gameId: read.gameId, playerPosition: packet.position, capturedAtMs });
      if (validated.readable) this.readableAtMs = capturedAtMs;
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

  get standings(): ScreenStandings | null {
    return this.refreshGate() ? this.tracker.standings(this.deps.now()) : null;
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
      unreadable: this.openedAtMs !== null && nowMs - Math.max(this.openedAtMs, this.readableAtMs) >= READ_EXPIRES_MS,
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
