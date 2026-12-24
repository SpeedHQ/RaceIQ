import { isPitStatus } from "./race-events/status";

const SAMPLE_MS = 200;
const MAX_SAMPLE_GAP_MS = 2_000;
const MAX_SPEED_MPS = 150;
const MIN_SPEED_MPS = 3;
/** Slower than this next to the player means a spun, limping or pit-lane car, not one that was raced past. */
const MIN_SPEED_RATIO = 0.5;
const SAME_DIRECTION_COS = 0.5;
const NEARBY_M = 40;
const LATERAL_M = 15;
const NEARBY_GAP_S = 5;
/** Positions can update a while after the pass itself. */
const WORLD_PASS_MEMORY_MS = 30_000;
/** iRacing only updates positions at the start/finish line. */
const GAP_PASS_MEMORY_MS = 120_000;

type ReadFresh = (semanticId: string) => unknown;
type Side = "ahead" | "behind";
interface CarTrace { x: number; z: number; side: Side | null; sideAtMs: number; seenAtMs: number }
interface Motion { x: number; z: number; dirX: number; dirZ: number; speed: number }

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const list = (value: unknown): readonly unknown[] | undefined => (Array.isArray(value) ? value : undefined);

const motionOf = (trace: CarTrace, x: number, z: number, elapsedMs: number): Motion | null => {
  const dx = x - trace.x;
  const dz = z - trace.z;
  const distance = Math.hypot(dx, dz);
  const speed = distance / (elapsedMs / 1000);
  return speed < MIN_SPEED_MPS || speed > MAX_SPEED_MPS ? null : { x, z, dirX: dx / distance, dirZ: dz / distance, speed };
};

const isNearbyGap = (gap: unknown): gap is number => finite(gap) && gap !== 0 && Math.abs(gap) <= NEARBY_GAP_S;

const sideOf = (player: Motion, car: Motion): Side | null => {
  if (car.speed < player.speed * MIN_SPEED_RATIO || car.dirX * player.dirX + car.dirZ * player.dirZ < SAME_DIRECTION_COS) return null;
  const dx = car.x - player.x;
  const dz = car.z - player.z;
  const along = dx * player.dirX + dz * player.dirZ;
  const lateral = Math.abs(dx * player.dirZ - dz * player.dirX);
  if (Math.abs(along) > NEARBY_M || lateral > LATERAL_M) return null;
  return along > 0 ? "ahead" : "behind";
};

/** Cars the player drove past on track, so a place gained because someone left the race is not praised as a pass. */
export class PassTracker {
  private readonly traces = new Map<number, CarTrace>();
  private readonly passedAtMs = new Map<number, number>();
  private lastSampleMs = Number.NEGATIVE_INFINITY;
  private memoryMs = WORLD_PASS_MEMORY_MS;

  reset(): void {
    this.traces.clear();
    this.passedAtMs.clear();
    this.lastSampleMs = Number.NEGATIVE_INFINITY;
  }

  /** Counts recent passes and forgets them, so one pass backs one callout. */
  take(nowMs: number): number {
    let count = 0;
    for (const passedAt of this.passedAtMs.values()) if (nowMs - passedAt <= this.memoryMs) count += 1;
    this.passedAtMs.clear();
    return count;
  }

  feed(read: ReadFresh, nowMs: number): void {
    if (nowMs < this.lastSampleMs) this.reset();
    const elapsedMs = nowMs - this.lastSampleMs;
    if (elapsedMs < SAMPLE_MS) return;
    const player = read("identity.player-car-index");
    if (!finite(player)) return;
    const gaps = list(read("timing.competitor.relative-gap"));
    const xs = list(read("motion.competitor.position-x"));
    const zs = list(read("motion.competitor.position-z"));
    if (!gaps && !(xs && zs)) return;
    this.beginSample(nowMs, elapsedMs);

    const cars = list(read("race.competitor.car-index"));
    const pits = list(read("race.competitor.pit-status")) ?? list(read("race.competitor.in-pits"));
    const connected = list(read("race.competitor.connected"));
    const paceCars = list(read("race.competitor.is-pace-car"));
    const excluded = (row: number): boolean => isPitStatus(pits?.[row]) || connected?.[row] === false;
    if (gaps) {
      this.feedGaps(gaps, cars, paceCars, player, excluded, nowMs);
      return;
    }
    this.memoryMs = WORLD_PASS_MEMORY_MS;
    this.feedWorld(xs!, zs!, cars, player, excluded, nowMs, elapsedMs);
  }

  private beginSample(nowMs: number, elapsedMs: number): void {
    this.lastSampleMs = nowMs;
    if (elapsedMs > MAX_SAMPLE_GAP_MS) this.traces.clear();
  }

  private feedGaps(
    gaps: readonly unknown[], cars: readonly unknown[] | undefined, paceCars: readonly unknown[] | undefined, player: number,
    excluded: (row: number) => boolean, nowMs: number,
  ): void {
    this.memoryMs = GAP_PASS_MEMORY_MS;
    // Gap rows are car indexes; the other lists are aligned to the competitor car indexes.
    gaps.forEach((gap, car) => {
      if (car === player || !isNearbyGap(gap) || paceCars?.[car] === true || excluded(cars?.indexOf(car) ?? car)) return;
      this.observeSide(car, this.trace(car, 0, 0, nowMs), gap < 0 ? "ahead" : "behind", nowMs);
    });
  }

  private feedWorld(
    xs: readonly unknown[], zs: readonly unknown[], cars: readonly unknown[] | undefined, player: number,
    excluded: (row: number) => boolean, nowMs: number, elapsedMs: number,
  ): void {
    const playerRow = cars ? cars.indexOf(player) : player;
    const playerMotion = this.move(player, xs[playerRow], zs[playerRow], nowMs, elapsedMs);
    const rows = Math.min(xs.length, zs.length);
    for (let row = 0; row < rows; row += 1) {
      const car = cars ? cars[row] : row;
      if (row === playerRow || !finite(car)) continue;
      const motion = this.move(car, xs[row], zs[row], nowMs, elapsedMs);
      if (!playerMotion || !motion || excluded(row)) continue;
      this.observeRelative(car, playerMotion, motion, nowMs);
    }
  }

  private observeRelative(car: number, player: Motion, motion: Motion, nowMs: number): void {
    const side = sideOf(player, motion);
    if (side) this.observeSide(car, this.traces.get(car)!, side, nowMs);
  }

  private trace(car: number, x: number, z: number, nowMs: number): CarTrace {
    let trace = this.traces.get(car);
    if (!trace) {
      trace = { x, z, side: null, sideAtMs: nowMs, seenAtMs: nowMs };
      this.traces.set(car, trace);
    }
    return trace;
  }

  private move(car: number, x: unknown, z: unknown, nowMs: number, elapsedMs: number): Motion | null {
    if (!finite(x) || !finite(z)) {
      this.traces.delete(car);
      return null;
    }
    const known = this.traces.get(car);
    const motion = known && nowMs - known.seenAtMs === elapsedMs ? motionOf(known, x, z, elapsedMs) : null;
    const trace = known ?? this.trace(car, x, z, nowMs);
    trace.x = x;
    trace.z = z;
    trace.seenAtMs = nowMs;
    return motion;
  }

  private observeSide(car: number, trace: CarTrace, side: Side, nowMs: number): void {
    const flipped = trace.side !== null && trace.side !== side && nowMs - trace.sideAtMs <= MAX_SAMPLE_GAP_MS;
    if (flipped && side === "behind") this.passedAtMs.set(car, nowMs);
    else if (side === "ahead") this.passedAtMs.delete(car);
    trace.side = side;
    trace.sideAtMs = nowMs;
  }
}
