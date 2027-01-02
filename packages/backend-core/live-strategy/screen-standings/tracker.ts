import type { ScreenPenaltyReading } from "@raceiq/live-engineer-core/race-events/contracts";
import type { ScreenCar, ScreenPenalty, ScreenStandings, ScreenStandingsGame } from "@raceiq/shared/telemetry/live/screen-standings";
import { isAnotherDriver, LatestName, LatestPenalty, LatestPitStops } from "./latest";
import type { Side, ValidatedCar, ValidatedRead } from "./validate";

/** Two missed checks. */
export const READ_EXPIRES_MS = 12_000;

interface CarCells { name: LatestName; penalty: LatestPenalty; pitStops: LatestPitStops }

interface CarState {
  side: Side;
  offLap: boolean | null;
  inPit: boolean | null;
  didNotFinish: boolean;
  gap: { atMs: number; gapS: number } | null;
  seenAtMs: number;
  /** AC Evo only. */
  carNumber: string | null;
  /** Reads in a row without a number. */
  unnumberedReads: number;
}

interface ReadContext { gameId: ScreenStandingsGame; playerPosition: number; capturedAtMs: number }

/** What the newest validated reads show; see docs/adr/0038-read-standings-from-the-screen.md. */
export class ScreenStandingsTracker {
  private gameId: ScreenStandingsGame | null = null;
  private playerPosition: number | null = null;
  private readonly cars = new Map<number, CarState>();
  /** By position in Forza and by car number in AC Evo. */
  private readonly cells = new Map<string, CarCells>();
  private playerPenalty = new LatestPenalty();
  private playerPitStops = new LatestPitStops();
  private lastReadAtMs = -Infinity;

  clear(): void {
    this.gameId = null;
    this.playerPosition = null;
    this.cars.clear();
    this.cells.clear();
    this.playerPenalty = new LatestPenalty();
    this.playerPitStops = new LatestPitStops();
    this.lastReadAtMs = -Infinity;
  }

  add(read: ValidatedRead, { gameId, playerPosition, capturedAtMs }: ReadContext): void {
    if (gameId !== this.gameId || playerPosition !== this.playerPosition) this.clear();
    this.gameId = gameId;
    this.playerPosition = playerPosition;
    if (capturedAtMs - this.lastReadAtMs > READ_EXPIRES_MS) {
      this.playerPenalty = new LatestPenalty();
      this.playerPitStops = new LatestPitStops();
    }
    this.lastReadAtMs = capturedAtMs;
    this.removeExpired(capturedAtMs);
    this.playerPenalty.add(read.playerPenalty);
    this.playerPitStops.add(read.playerPitStops);
    const sharesNumber = (car: (typeof read.cars)[number]) => read.cars.some((other) => other !== car && other.carNumber === car.carNumber);
    for (const car of read.cars) this.addCar(car, sharesNumber(car) ? null : car.carNumber, gameId, capturedAtMs);
  }

  private addCar(car: ValidatedCar, carNumber: string | null, gameId: ScreenStandingsGame, atMs: number): void {
    if (gameId === "fm-2023") this.removeReplaced(car);
    const state = this.stateOf(car, atMs);
    if (car.gapS !== null) state.gap = { atMs, gapS: car.gapS };
    state.didNotFinish = car.didNotFinish ?? state.didNotFinish;
    if (gameId === "ac-evo") {
      this.setNumber(car, state, carNumber);
      if (carNumber === null) return;
    }
    const key = this.keyOf(car.position, state);
    if (key === null) return;
    const cells = this.cellsOf(key);
    cells.name.add(car.name);
    cells.penalty.add(car.penalty);
    cells.pitStops.add(car.pitStops);
  }

  /** Forza cars are known only by their place, so a new driver there must not inherit what the old one had. */
  private removeReplaced({ position, name }: ValidatedCar): void {
    const key = String(position);
    const cells = this.cells.get(key);
    if (!cells || !isAnotherDriver(cells.name, name)) return;
    this.cars.delete(position);
    this.cells.delete(key);
  }

  private stateOf({ position, side, offLap, inPit }: ValidatedCar, atMs: number): CarState {
    let state = this.cars.get(position);
    if (!state || state.side !== side) {
      state = { side, offLap: null, inPit: null, didNotFinish: false, gap: null, seenAtMs: atMs, carNumber: null, unnumberedReads: 0 };
      this.cars.set(position, state);
    }
    state.seenAtMs = atMs;
    state.offLap = offLap ?? state.offLap;
    state.inPit = inPit ?? state.inPit;
    return state;
  }

  private setNumber({ offLap, inPit }: ValidatedCar, state: CarState, carNumber: string | null): void {
    state.unnumberedReads = carNumber === null ? state.unnumberedReads + 1 : 0;
    // Another car may have taken this place, so it must not keep the old name and penalty.
    const isLost = state.unnumberedReads >= 2;
    if (carNumber === state.carNumber || (carNumber === null && !isLost)) return;
    if (carNumber !== null) for (const other of this.cars.values()) if (other.carNumber === carNumber) other.carNumber = null;
    state.carNumber = carNumber;
    state.offLap = offLap;
    state.inPit = inPit;
  }

  private cellsOf(key: string): CarCells {
    let cells = this.cells.get(key);
    if (!cells) this.cells.set(key, cells = { name: new LatestName(), penalty: new LatestPenalty(), pitStops: new LatestPitStops() });
    return cells;
  }

  private keyOf(position: number, { carNumber }: CarState): string | null {
    return this.gameId === "fm-2023" ? String(position) : carNumber;
  }

  private removeExpired(nowMs: number): void {
    for (const [position, state] of this.cars) if (nowMs - state.seenAtMs > READ_EXPIRES_MS) this.cars.delete(position);
    const kept = new Set([...this.cars].map(([position, state]) => this.keyOf(position, state)));
    for (const key of this.cells.keys()) if (!kept.has(key)) this.cells.delete(key);
  }

  private shownCars(nowMs: number): { position: number; state: CarState; cells: CarCells | undefined }[] {
    if (nowMs - this.lastReadAtMs > READ_EXPIRES_MS) return [];
    return [...this.cars].filter(([, { seenAtMs }]) => nowMs - seenAtMs <= READ_EXPIRES_MS).sort(([a], [b]) => a - b).map(([position, state]) => {
      const key = this.keyOf(position, state);
      return { position, state, cells: key === null ? undefined : this.cells.get(key) };
    });
  }

  /** Null until a gap, a penalty or a DNF was accepted, and once none is left. */
  standings(nowMs: number): ScreenStandings | null {
    const { gameId, playerPosition } = this;
    if (gameId === null || playerPosition === null) return null;
    const cars = this.shownCars(nowMs).flatMap(({ position, state, cells }): ScreenCar[] => {
      const { gap, didNotFinish } = state;
      const gapS = !didNotFinish && gap && nowMs - gap.atMs <= READ_EXPIRES_MS ? gap.gapS : null;
      const penalty = cells?.penalty.penalty ?? null;
      return gapS === null && penalty === null && !didNotFinish ? [] : [{ position, name: cells?.name.name ?? null, carNumber: state.carNumber, side: state.side, gapS, didNotFinish, penalty, pitStops: cells?.pitStops.pitStops ?? null, offLap: state.offLap, inPit: state.inPit }];
    });
    const isFresh = nowMs - this.lastReadAtMs <= READ_EXPIRES_MS;
    const playerPenalty = isFresh ? this.playerPenalty.penalty : null;
    const playerPitStops = isFresh ? this.playerPitStops.pitStops : null;
    return cars.length === 0 && playerPenalty === null ? null : { gameId, playerPosition, playerPenalty, playerPitStops, cars };
  }

  /** Null when the newest read does not say whether the driver has a penalty: held longer, a misread would be stored. */
  ownPenalty(nowMs: number): ScreenPenalty | "none" | null {
    if (nowMs - this.lastReadAtMs > READ_EXPIRES_MS) return null;
    const { penalty, isShown, isEmpty } = this.playerPenalty;
    if (isShown) return penalty;
    return isEmpty ? "none" : null;
  }

  /** Penalties of the player and the cars directly around them in the race; a car whose penalty is unclear is left out. */
  penalties(nowMs: number): ScreenPenaltyReading[] {
    const { playerPosition } = this;
    if (playerPosition === null || nowMs - this.lastReadAtMs > READ_EXPIRES_MS) return [];
    const readings: ScreenPenaltyReading[] = [];
    const push = (shown: LatestPenalty, car: Omit<ScreenPenaltyReading, "penalty">): void => {
      const { penalty } = shown;
      if (penalty !== null || shown.isEmpty) readings.push({ ...car, penalty });
    };
    push(this.playerPenalty, { role: "player", position: playerPosition, carKey: null });
    for (const { position, state, cells } of this.shownCars(nowMs)) {
      if (!cells || state.didNotFinish || Math.abs(position - playerPosition) !== 1) continue;
      push(cells.penalty, { role: position < playerPosition ? "ahead" : "behind", position, carKey: state.carNumber ?? cells.name.key });
    }
    return readings;
  }
}
