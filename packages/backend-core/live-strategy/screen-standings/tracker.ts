import type { ScreenPenaltyReading } from "@raceiq/live-engineer-core/race-events/contracts";
import type { ScreenCar, ScreenStandings, ScreenStandingsGame } from "@raceiq/shared/telemetry/live/screen-standings";
import { GapFilter } from "./gap-filter";
import type { Side, ValidatedCar, ValidatedRead } from "./validate";
import { NameVote, PenaltyVote } from "./votes";

export const READ_EXPIRES_MS = 3_000;

interface CarVotes { name: NameVote; penalty: PenaltyVote }

interface CarState {
  side: Side;
  offLap: boolean | null;
  gap: GapFilter;
  seenAtMs: number;
  /** AC Evo: the number two reads in a row agreed on, and the newest one read. */
  carNumber: string | null;
  lastCarNumber: string | null;
  /** Reads in a row without the confirmed number. */
  unconfirmedReads: number;
}

interface ReadContext { gameId: ScreenStandingsGame; playerPosition: number; capturedAtMs: number }

/** Rules 8 to 11 of the screen standings contract: what a series of validated reads adds up to. */
export class ScreenStandingsTracker {
  private gameId: ScreenStandingsGame | null = null;
  private playerPosition: number | null = null;
  private readonly cars = new Map<number, CarState>();
  /** By position in Forza and by car number in AC Evo. */
  private readonly votes = new Map<string, CarVotes>();
  private playerPenalty = new PenaltyVote();
  private lastReadAtMs = -Infinity;

  clear(): void {
    this.gameId = null;
    this.playerPosition = null;
    this.cars.clear();
    this.votes.clear();
    this.playerPenalty = new PenaltyVote();
    this.lastReadAtMs = -Infinity;
  }

  add(read: ValidatedRead, { gameId, playerPosition, capturedAtMs }: ReadContext): void {
    if (gameId !== this.gameId || playerPosition !== this.playerPosition) this.clear();
    this.gameId = gameId;
    this.playerPosition = playerPosition;
    if (capturedAtMs - this.lastReadAtMs > READ_EXPIRES_MS) this.playerPenalty = new PenaltyVote();
    this.lastReadAtMs = capturedAtMs;
    this.removeExpired(capturedAtMs);
    this.playerPenalty.add(read.playerPenalty);
    const sharesNumber = (car: (typeof read.cars)[number]) => read.cars.some((other) => other !== car && other.carNumber === car.carNumber);
    for (const car of read.cars) this.addCar(car, sharesNumber(car) ? null : car.carNumber, gameId, capturedAtMs);
  }

  private addCar(car: ValidatedCar, carNumber: string | null, gameId: ScreenStandingsGame, atMs: number): void {
    const state = this.stateOf(car, atMs);
    state.gap.add(car.gapS, atMs);
    if (gameId === "ac-evo") {
      this.confirmNumber(car, state, carNumber);
      if (carNumber !== state.carNumber) return;
    }
    const key = this.keyOf(car.position, state);
    if (key === null) return;
    const votes = this.votesOf(key);
    votes.name.add(car.name);
    votes.penalty.add(car.penalty);
  }

  private stateOf({ position, side, offLap }: ValidatedCar, atMs: number): CarState {
    let state = this.cars.get(position);
    if (!state || state.side !== side) {
      state = { side, offLap: null, gap: new GapFilter(), seenAtMs: atMs, carNumber: null, lastCarNumber: null, unconfirmedReads: 0 };
      this.cars.set(position, state);
    }
    state.seenAtMs = atMs;
    state.offLap = offLap ?? state.offLap;
    return state;
  }

  private confirmNumber({ offLap }: ValidatedCar, state: CarState, carNumber: string | null): void {
    const isRepeated = carNumber === state.lastCarNumber;
    state.lastCarNumber = carNumber;
    if (carNumber !== null && carNumber === state.carNumber) {
      state.unconfirmedReads = 0;
      return;
    }
    if (carNumber !== null && isRepeated) {
      for (const other of this.cars.values()) if (other.carNumber === carNumber) other.carNumber = null;
      state.unconfirmedReads = 0;
      state.carNumber = carNumber;
      state.offLap = offLap;
      return;
    }
    state.unconfirmedReads++;
    // Another car may have taken this place, so it must not keep the old name and penalty.
    if (state.carNumber !== null && state.unconfirmedReads >= 2) {
      state.carNumber = null;
      state.offLap = offLap;
    }
  }

  private votesOf(key: string): CarVotes {
    let votes = this.votes.get(key);
    if (!votes) this.votes.set(key, votes = { name: new NameVote(), penalty: new PenaltyVote() });
    return votes;
  }

  private keyOf(position: number, { carNumber }: CarState): string | null {
    return this.gameId === "fm-2023" ? String(position) : carNumber;
  }

  private removeExpired(nowMs: number): void {
    for (const [position, state] of this.cars) if (nowMs - state.seenAtMs > READ_EXPIRES_MS) this.cars.delete(position);
    const kept = new Set([...this.cars].map(([position, state]) => this.keyOf(position, state)));
    for (const key of this.votes.keys()) if (!kept.has(key)) this.votes.delete(key);
  }

  private shownCars(nowMs: number): { position: number; state: CarState; votes: CarVotes | undefined }[] {
    if (nowMs - this.lastReadAtMs > READ_EXPIRES_MS) return [];
    return [...this.cars].filter(([, { seenAtMs }]) => nowMs - seenAtMs <= READ_EXPIRES_MS).sort(([a], [b]) => a - b).map(([position, state]) => {
      const key = this.keyOf(position, state);
      return { position, state, votes: key === null ? undefined : this.votes.get(key) };
    });
  }

  /** Null until a gap or a penalty was accepted, and once none is left. */
  standings(nowMs: number): ScreenStandings | null {
    const { gameId, playerPosition } = this;
    if (gameId === null || playerPosition === null) return null;
    const cars = this.shownCars(nowMs).flatMap(({ position, state, votes }): ScreenCar[] => {
      const latest = state.gap.latest;
      const gapS = latest && nowMs - latest.atMs <= READ_EXPIRES_MS ? latest.gapS : null;
      const penalty = votes?.penalty.penalty ?? null;
      return gapS === null && penalty === null ? [] : [{ position, name: votes?.name.name ?? null, side: state.side, gapS, penalty, offLap: state.offLap }];
    });
    const playerPenalty = nowMs - this.lastReadAtMs <= READ_EXPIRES_MS ? this.playerPenalty.penalty : null;
    return cars.length === 0 && playerPenalty === null ? null : { gameId, playerPosition, playerPenalty, cars };
  }

  /** Penalties of the player and the cars directly around them in the race; a car whose penalty is unclear is left out. */
  penalties(nowMs: number): ScreenPenaltyReading[] {
    const { playerPosition } = this;
    if (playerPosition === null || nowMs - this.lastReadAtMs > READ_EXPIRES_MS) return [];
    const readings: ScreenPenaltyReading[] = [];
    const push = (vote: PenaltyVote, car: Omit<ScreenPenaltyReading, "penalty">): void => {
      const { penalty } = vote;
      if (penalty !== null || vote.isEmpty) readings.push({ ...car, penalty });
    };
    push(this.playerPenalty, { role: "player", position: playerPosition, carKey: null });
    for (const { position, state, votes } of this.shownCars(nowMs)) {
      if (!votes || Math.abs(position - playerPosition) !== 1) continue;
      push(votes.penalty, { role: position < playerPosition ? "ahead" : "behind", position, carKey: state.carNumber ?? votes.name.key });
    }
    return readings;
  }
}
