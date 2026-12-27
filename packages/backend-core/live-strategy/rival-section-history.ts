import type { NamedSegment } from "@raceiq/shared/racing/tracks/named-segments";
import type { LiveGapTrendData } from "@raceiq/shared/telemetry/live/gap-trend";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { readRaceField, type RaceCar } from "./gap-lap-history";
import { PlayerPath } from "./player-path";

const SAMPLE_INTERVAL_MS = 50;
const MAX_STEP_MS = 2_000;
const MAX_STEP_FRACTION = 0.1;
/** Position noise, not a car driving backwards. */
const JITTER_FRACTION = 0.002;
const LAP_END_FRACTION = 1 - 1e-9;
const LAPS_KEPT = 6;
const PLAYER = "player";

export type RivalLapKind = "last" | "best";

export interface RivalLap {
  /** The car's own lap counter during that lap; null when the game does not report it. */
  lap: number | null;
  lapTimeS: number;
  /** Null when the game does not say. */
  valid: boolean | null;
  segmentTimes: readonly (number | null)[];
  /** Lowest speed in each segment, m/s. */
  minSpeeds: readonly (number | null)[];
}

interface KeptLap extends RivalLap {
  endedAtMs: number;
}

type AcEvoField = NonNullable<NonNullable<TelemetryPacket["acc"]>["acEvo"]>;

interface CarSample {
  id: string;
  fraction: number | null;
  speedMps: number | null;
  inPit: boolean;
  lapsComplete: number | null;
  lastLapValid: boolean | null;
}

interface CarProgress {
  fraction: number;
  timeMs: number;
  /** Lap fraction per millisecond over the last step. */
  pace: number | null;
  /** Null until the car crosses the line, and again after a pit visit, a jump or a hole in the data. */
  lapStartMs: number | null;
  startTimes: Float64Array;
  endTimes: Float64Array;
  minSpeeds: Float64Array;
  lap: number | null;
  laps: KeptLap[];
}

const orNull = (value: number): number | null => Number.isFinite(value) ? value : null;

function fastest<Lap extends RivalLap>(laps: readonly Lap[]): Lap | null {
  return laps.reduce<Lap | null>((best, lap) => lap.valid !== false && (best === null || lap.lapTimeS < best.lapTimeS) ? lap : best, null);
}

/** Times every car through the track's segments from its position on the lap. */
export class RivalSectionHistory {
  private segments: readonly NamedSegment[] = [];
  private readonly cars = new Map<string, CarProgress>();
  private readonly path = new PlayerPath();
  private lastSampleMs: number | null = null;
  private located = false;

  reset(segments: readonly NamedSegment[]): void {
    this.segments = segments;
    this.cars.clear();
    this.path.reset();
    this.lastSampleMs = null;
    this.located = false;
  }

  /** Whether the game has said, in any way, where another car is on the lap. */
  get locatesRivals(): boolean {
    return this.located;
  }

  observe(
    packet: TelemetryPacket, native: Readonly<Record<string, unknown>> | undefined, trend: LiveGapTrendData | null,
    playerFraction: number | null, trackLengthM: number,
  ): void {
    if (packet.IsRaceOn === 0 || this.segments.length === 0) return;
    const timeMs = packet.TimestampMS;
    if (this.isTooSoon(timeMs)) return;
    if (this.lastSampleMs !== null && timeMs < this.lastSampleMs) this.rewindTo(timeMs);
    this.lastSampleMs = timeMs;

    const field = readRaceField(packet, native, trend);
    const caution = field.caution === true;
    const playerInPit = field.playerInPit === true;
    this.step({ id: PLAYER, fraction: playerFraction, speedMps: packet.Speed, inPit: playerInPit, lapsComplete: packet.LapNumber - 1, lastLapValid: null }, timeMs, false);
    for (const rival of this.rivalsOf(packet, field.cars, playerFraction, playerInPit, trackLengthM)) {
      if (rival.fraction !== null) this.located = true;
      this.step(rival, timeMs, caution);
    }
  }

  lap(carId: string, kind: RivalLapKind): RivalLap | null {
    const laps = this.cars.get(carId)?.laps ?? [];
    return kind === "best" ? fastest(laps) : laps.findLast(({ valid }) => valid !== false) ?? null;
  }

  playerMinSpeed(lap: number, segmentIndex: number): number | null {
    return this.cars.get(PLAYER)?.laps.find((kept) => kept.lap === lap)?.minSpeeds[segmentIndex] ?? null;
  }

  private isTooSoon(timeMs: number): boolean {
    return this.lastSampleMs !== null && timeMs >= this.lastSampleMs && timeMs - this.lastSampleMs < SAMPLE_INTERVAL_MS;
  }

  private rivalsOf(packet: TelemetryPacket, cars: readonly RaceCar[], playerFraction: number | null, playerInPit: boolean, trackLengthM: number): CarSample[] {
    if (packet.gameId === "ac-evo") return this.acEvoRivals(packet, playerFraction, playerInPit);
    if (packet.gameId === "acc") return this.accRivals(cars, playerFraction, playerInPit);
    return cars.filter(({ isPlayer }) => !isPlayer).map((car) => ({ ...this.stateOf(car), fraction: nativeFraction(car, trackLengthM) }));
  }

  private stateOf({ id, speedMps, inPit, lapsComplete, lastLapValid }: RaceCar): Omit<CarSample, "fraction"> {
    return { id, speedMps, inPit: inPit === true, lapsComplete, lastLapValid };
  }

  private accRivals(cars: readonly RaceCar[], playerFraction: number | null, playerInPit: boolean): CarSample[] {
    const player = cars.find(({ isPlayer }) => isPlayer);
    if (player?.worldX != null && player.worldZ != null) this.path.learn(playerInPit ? null : playerFraction, player.worldX, player.worldZ);
    return cars.filter(({ isPlayer }) => !isPlayer).map((car) => ({ ...this.stateOf(car), fraction: this.locate(car.id, car.worldX, car.worldZ) }));
  }

  /** The race field only holds the nearest cars, so the others are read here under the same identities. */
  private acEvoRivals(packet: TelemetryPacket, playerFraction: number | null, playerInPit: boolean): CarSample[] {
    const evo = packet.acc?.acEvo;
    if (!evo) return [];
    const { carPositionX: xs, carPositionZ: zs, competitorCarIndexes: ids } = evo;
    const playerRow = acEvoPlayerRow(evo);
    if (playerRow === null) return [];
    this.path.learn(playerInPit ? null : playerFraction, xs[playerRow]!, zs[playerRow]!);
    return xs.flatMap((x, row) => {
      if (row === playerRow) return [];
      const id = String(ids?.[row] ?? row);
      return [{ id, fraction: this.locate(id, x, zs[row] ?? null), speedMps: null, inPit: false, lapsComplete: null, lastLapValid: null }];
    });
  }

  private locate(id: string, x: number | null, z: number | null): number | null {
    return x === null || z === null ? null : this.path.locate(x, z, this.cars.get(id)?.fraction ?? null);
  }

  private step({ id, fraction, speedMps, inPit, lapsComplete, lastLapValid }: CarSample, timeMs: number, caution: boolean): void {
    const car = this.cars.get(id);
    if (car) confirm(car.laps.at(-1), lapsComplete, lastLapValid);
    if (fraction === null) {
      if (car) car.lapStartMs = null;
      return;
    }
    if (!car) {
      this.cars.set(id, this.newCar(fraction, timeMs));
      return;
    }
    const interrupted = inPit || caution;
    if (interrupted) car.lapStartMs = null;
    // Some games refresh the other cars less often than the player's.
    if (fraction === car.fraction && timeMs - car.timeMs <= MAX_STEP_MS) return;
    this.advance(car, fraction, timeMs, interrupted);
    noteLapNumber(car, fraction, lapsComplete);
    this.noteSpeed(car, fraction, speedMps);
  }

  private newCar(fraction: number, timeMs: number): CarProgress {
    return {
      fraction, timeMs, pace: null, lapStartMs: null, lap: null, laps: [],
      startTimes: this.blank(), endTimes: this.blank(), minSpeeds: this.blank(),
    };
  }

  private advance(car: CarProgress, fraction: number, timeMs: number, interrupted: boolean): void {
    const { fraction: from, timeMs: fromMs, pace } = car;
    const wraps = fraction - from < -0.5;
    // The game's lap can be a few metres longer than RaceIQ's, so a car can pass 1 before the line.
    const driven = wraps ? Math.max(fraction, fraction + 1 - from) : fraction - from;
    if (driven < 0 && driven > -JITTER_FRACTION) return;
    car.fraction = fraction;
    car.timeMs = timeMs;
    const stepMs = timeMs - fromMs;
    if (losesTrack(stepMs, driven, wraps)) {
      car.lapStartMs = null;
      car.pace = null;
      return;
    }
    if (!wraps) {
      car.pace = driven / stepMs;
      return this.passBoundaries(car, from, fraction, (at) => fromMs + (stepMs * (at - from)) / driven);
    }
    // Distance restarts at the line itself, so the distance since then says when the car crossed it, whatever the length of the lap.
    const sinceLineMs = fraction === 0 ? 0 : Math.min(stepMs, fraction / (pace ?? driven / stepMs));
    const lineMs = timeMs - sinceLineMs;
    this.passBoundaries(car, from, 1, (at) => fromMs + ((lineMs - fromMs) * (at - from)) / (1 - from));
    this.finish(car, lineMs);
    startLap(car, interrupted ? null : lineMs);
    this.passBoundaries(car, 0, fraction, (at) => lineMs + (sinceLineMs * at) / fraction);
  }

  private passBoundaries(car: CarProgress, from: number, to: number, timeAt: (fraction: number) => number): void {
    if (car.lapStartMs === null) return;
    this.segments.forEach(({ startFrac, endFrac }, index) => {
      if (startFrac > from && startFrac <= to) car.startTimes[index] = timeAt(startFrac) - car.lapStartMs!;
      if (endFrac > from && endFrac <= to) car.endTimes[index] = timeAt(endFrac) - car.lapStartMs!;
    });
  }

  private noteSpeed(car: CarProgress, fraction: number, speedMps: number | null): void {
    if (speedMps === null || car.lapStartMs === null) return;
    this.segments.forEach(({ startFrac, endFrac }, index) => {
      const inside = startFrac > endFrac ? fraction >= startFrac || fraction <= endFrac : fraction >= startFrac && fraction <= endFrac;
      if (inside && !(car.minSpeeds[index]! <= speedMps)) car.minSpeeds[index] = speedMps;
    });
  }

  private finish(car: CarProgress, lineMs: number): void {
    if (car.lapStartMs === null) return;
    const lapMs = lineMs - car.lapStartMs;
    const segmentTimes = this.segments.map(({ startFrac, endFrac }, index) => {
      const start = startFrac <= 0 ? 0 : car.startTimes[index]!;
      const end = endFrac >= LAP_END_FRACTION ? lapMs : car.endTimes[index]!;
      return orNull((startFrac > endFrac ? lapMs - start + end : end - start) / 1000);
    });
    car.laps.push({ lap: car.lap, lapTimeS: lapMs / 1000, valid: null, segmentTimes, minSpeeds: Array.from(car.minSpeeds, orNull), endedAtMs: lineMs });
    if (car.laps.length > LAPS_KEPT) car.laps.splice(car.laps[0] === fastest(car.laps) ? 1 : 0, 1);
  }

  private rewindTo(timeMs: number): void {
    for (const car of this.cars.values()) {
      car.lapStartMs = null;
      car.laps = car.laps.filter(({ endedAtMs }) => endedAtMs <= timeMs);
    }
  }

  private blank(): Float64Array {
    return new Float64Array(this.segments.length).fill(NaN);
  }
}

/** Null when the game does not say which row is the player's. */
function acEvoPlayerRow({ carPositionX: xs, competitorCarIndexes: ids, playerCarIndex, playerSlot }: AcEvoField): number | null {
  if (ids && ids.length !== xs.length) return null;
  const row = ids ? ids.indexOf(playerCarIndex ?? -1) : playerSlot ?? -1;
  return row < 0 || row >= xs.length ? null : row;
}

/** Whether a step is too long, or goes the wrong way, to time the car across it. */
function losesTrack(stepMs: number, driven: number, wraps: boolean): boolean {
  return stepMs <= 0 || stepMs > MAX_STEP_MS || (driven <= 0 && !wraps) || driven > MAX_STEP_FRACTION;
}

function startLap(car: CarProgress, lapStartMs: number | null): void {
  car.lapStartMs = lapStartMs;
  car.lap = null;
  for (const values of [car.startTimes, car.endTimes, car.minSpeeds]) values.fill(NaN);
}

function noteLapNumber(car: CarProgress, fraction: number, lapsComplete: number | null): void {
  if (fraction > 0.25 && fraction < 0.75) car.lap = lapsComplete === null ? null : lapsComplete + 1;
}

/** Validity describes the last completed lap, and can arrive a moment after the car crosses the line. */
function confirm(lap: KeptLap | undefined, lapsComplete: number | null, lastLapValid: boolean | null): void {
  if (lap && lap.lap !== null && lapsComplete === lap.lap && lastLapValid !== null) lap.valid = lastLapValid;
}

function nativeFraction({ lapFraction, lapDistanceM }: RaceCar, trackLengthM: number): number | null {
  if (lapFraction !== null) return lapFraction;
  // The distance is negative before the line at the start of a race.
  return lapDistanceM === null || lapDistanceM < 0 || trackLengthM <= 0 ? null : lapDistanceM / trackLengthM;
}
