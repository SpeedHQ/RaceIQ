import type { ScreenPenaltyReading } from "@raceiq/live-engineer-core/race-events/contracts";
import type { ScreenCar, ScreenPenalty, ScreenStandings, ScreenStandingsGame } from "@raceiq/shared/telemetry/live/screen-standings";
import { GapFilter } from "./gap-filter";
import type { Side, ValidatedCar, ValidatedRead } from "./validate";
import { NameVote, PenaltyVote, PitStopVote } from "./votes";

/** Two missed checks. */
export const READ_EXPIRES_MS = 12_000;

interface CarVotes { name: NameVote; penalty: PenaltyVote; pitStops: PitStopVote }

interface CarCells extends Pick<ValidatedCar, "name" | "penalty" | "pitStops"> { carNumber: string | null }

interface CarState {
  side: Side;
  offLap: boolean | null;
  /** Reads in a row that show DNF; unreadable ones do not count. */
  dnfReads: number;
  gap: GapFilter;
  seenAtMs: number;
  /** AC Evo: the number two reads in a row agreed on. */
  carNumber: string | null;
  lastCells: CarCells | null;
  /** Reads in a row without the confirmed number. */
  unconfirmedReads: number;
}

const hasRetired = ({ dnfReads }: CarState): boolean => dnfReads >= 2;

interface ReadContext { gameId: ScreenStandingsGame; playerPosition: number; capturedAtMs: number }

/** What a series of validated reads adds up to; see docs/adr/0038-read-standings-from-the-screen.md. */
export class ScreenStandingsTracker {
  private gameId: ScreenStandingsGame | null = null;
  private playerPosition: number | null = null;
  private readonly cars = new Map<number, CarState>();
  /** By position in Forza and by car number in AC Evo. */
  private readonly votes = new Map<string, CarVotes>();
  private playerPenalty = new PenaltyVote();
  private playerPitStops = new PitStopVote();
  private lastReadAtMs = -Infinity;

  clear(): void {
    this.gameId = null;
    this.playerPosition = null;
    this.cars.clear();
    this.votes.clear();
    this.playerPenalty = new PenaltyVote();
    this.playerPitStops = new PitStopVote();
    this.lastReadAtMs = -Infinity;
  }

  add(read: ValidatedRead, { gameId, playerPosition, capturedAtMs }: ReadContext): void {
    if (gameId !== this.gameId || playerPosition !== this.playerPosition) this.clear();
    this.gameId = gameId;
    this.playerPosition = playerPosition;
    if (capturedAtMs - this.lastReadAtMs > READ_EXPIRES_MS) {
      this.playerPenalty = new PenaltyVote();
      this.playerPitStops = new PitStopVote();
    }
    this.lastReadAtMs = capturedAtMs;
    this.removeExpired(capturedAtMs);
    this.playerPenalty.add(read.playerPenalty);
    this.playerPitStops.add(read.playerPitStops);
    const sharesNumber = (car: (typeof read.cars)[number]) => read.cars.some((other) => other !== car && other.carNumber === car.carNumber);
    for (const car of read.cars) this.addCar(car, sharesNumber(car) ? null : car.carNumber, gameId, capturedAtMs);
  }

  private addCar(car: ValidatedCar, carNumber: string | null, gameId: ScreenStandingsGame, atMs: number): void {
    const state = this.stateOf(car, atMs);
    state.gap.add(car.gapS, atMs);
    if (car.didNotFinish !== null) state.dnfReads = car.didNotFinish ? state.dnfReads + 1 : 0;
    const previous = state.lastCells;
    const cells = state.lastCells = { carNumber, name: car.name, penalty: car.penalty, pitStops: car.pitStops };
    const isNewlyConfirmed = gameId === "ac-evo" && this.confirmNumber(car, state, carNumber, previous?.carNumber ?? null);
    if (gameId === "ac-evo" && carNumber !== state.carNumber) return;
    const key = this.keyOf(car.position, state);
    if (key === null) return;
    const votes = this.votesOf(key);
    // The read before it showed the same number, so its cells belong to this car too.
    for (const { name, penalty, pitStops } of isNewlyConfirmed && previous ? [previous, cells] : [cells]) {
      votes.name.add(name);
      votes.penalty.add(penalty);
      votes.pitStops.add(pitStops);
    }
  }

  private stateOf({ position, side, offLap }: ValidatedCar, atMs: number): CarState {
    let state = this.cars.get(position);
    if (!state || state.side !== side) {
      state = { side, offLap: null, dnfReads: 0, gap: new GapFilter(), seenAtMs: atMs, carNumber: null, lastCells: null, unconfirmedReads: 0 };
      this.cars.set(position, state);
    }
    state.seenAtMs = atMs;
    state.offLap = offLap ?? state.offLap;
    return state;
  }

  /** True when this read confirms another number than before. */
  private confirmNumber({ offLap }: ValidatedCar, state: CarState, carNumber: string | null, previousNumber: string | null): boolean {
    if (carNumber !== null && carNumber === state.carNumber) {
      state.unconfirmedReads = 0;
      return false;
    }
    if (carNumber !== null && carNumber === previousNumber) {
      for (const other of this.cars.values()) if (other.carNumber === carNumber) other.carNumber = null;
      state.unconfirmedReads = 0;
      state.carNumber = carNumber;
      state.offLap = offLap;
      return true;
    }
    state.unconfirmedReads++;
    // Another car may have taken this place, so it must not keep the old name and penalty.
    if (state.carNumber !== null && state.unconfirmedReads >= 2) {
      state.carNumber = null;
      state.offLap = offLap;
    }
    return false;
  }

  private votesOf(key: string): CarVotes {
    let votes = this.votes.get(key);
    if (!votes) this.votes.set(key, votes = { name: new NameVote(), penalty: new PenaltyVote(), pitStops: new PitStopVote() });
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

  /** False while the newest read holds a gap that the next one has to confirm. */
  get isSettled(): boolean {
    return ![...this.cars.values()].some((state: CarState) => state.gap.isHolding && state.seenAtMs === this.lastReadAtMs);
  }

  /** Null until a gap, a penalty or a DNF was accepted, and once none is left. */
  standings(nowMs: number): ScreenStandings | null {
    const { gameId, playerPosition } = this;
    if (gameId === null || playerPosition === null) return null;
    const cars = this.shownCars(nowMs).flatMap(({ position, state, votes }): ScreenCar[] => {
      const latest = state.gap.latest;
      const didNotFinish = hasRetired(state);
      const gapS = !didNotFinish && latest && nowMs - latest.atMs <= READ_EXPIRES_MS ? latest.gapS : null;
      const penalty = votes?.penalty.penalty ?? null;
      return gapS === null && penalty === null && !didNotFinish ? [] : [{ position, name: votes?.name.name ?? null, side: state.side, gapS, didNotFinish, penalty, pitStops: votes?.pitStops.pitStops ?? null, offLap: state.offLap }];
    });
    const isFresh = nowMs - this.lastReadAtMs <= READ_EXPIRES_MS;
    const playerPenalty = isFresh ? this.playerPenalty.penalty : null;
    const playerPitStops = isFresh ? this.playerPitStops.pitStops : null;
    return cars.length === 0 && playerPenalty === null ? null : { gameId, playerPosition, playerPenalty, playerPitStops, cars };
  }

  /** Null when it is not known whether the driver has a penalty. */
  ownPenalty(nowMs: number): ScreenPenalty | "none" | null {
    if (nowMs - this.lastReadAtMs > READ_EXPIRES_MS) return null;
    return this.playerPenalty.penalty ?? (this.playerPenalty.isEmpty ? "none" : null);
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
      if (!votes || hasRetired(state) || Math.abs(position - playerPosition) !== 1) continue;
      push(votes.penalty, { role: position < playerPosition ? "ahead" : "behind", position, carKey: state.carNumber ?? votes.name.key });
    }
    return readings;
  }
}
