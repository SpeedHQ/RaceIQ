import { type LiveTrackIncident, type LiveTrafficHazard } from "@raceiq/shared/telemetry/live/gap-trend";
import type { NamedSegment } from "@raceiq/shared/racing/tracks/named-segments";
import type { StoppedCar, TrackCorridorIndex } from "./track-corridor";
import { CUT_ACTIVE, CUT_INSIDE, nextCutState } from "./track-cut";

const CELL_M = 8;
const CELL_OFFSET = 1 << 20;
const CELL_STRIDE = 1 << 21;
const MAX_CARS = 64;
const MAX_AHEAD = 3;
const HEAVY_TRAFFIC_GAP_MS = 2000;
const MAX_TRAFFIC = 3;
const MAX_GAP_MS = 1_800_000;
const MIN_GAP_S = 0.02;
// Shorter than any lap, longer than a slow car needs to cross neighbouring cells.
const PREVIOUS_LAP_PASS_MS = 30_000;
const FIELD_RADIUS_CELLS = 3;
const RASTER_STEP_M = CELL_M / 2;
const MAX_JUMP_M = 150;
const MIN_SAMPLE_MS = 50;
const SPEED_SMOOTHING = 0.25;
const MAX_SPEED_MPS = 150;
const MOVED_M = 2;
const HEADING_STEP_M = 3;
const HEADING_SMOOTHING = 0.4;
const MIN_RECOMPUTE_MS = 100;
const TRAFFIC_LOOKAHEAD_S = 8;
const TRAFFIC_RANGE_M = MAX_SPEED_MPS * TRAFFIC_LOOKAHEAD_S;
const TRAFFIC_LATERAL_M = 30;
const STOPPED_MPS = 3;
const STOPPED_CONFIRM_MS = 500;
// A car cannot stop dead between two samples: online, its position updates have paused. Past the limit it really is parked there.
const PAUSED_UPDATE_MIN_MPS = 8;
const PAUSED_UPDATE_MAX_MS = 3000;
// Pit lanes run alongside the track; only cars right at the boundary count as on track.
const STOP_BOUNDARY_MARGIN_M = 4;
const SLOW_PLAYER_MIN_MPS = 20;
const SLOW_DELTA_MPS = 15;
const SLOW_RATIO = 0.6;
const SLOW_WITHOUT_REFERENCE_MPS = 11;
const REJOIN_CLOSING_MPS = 5;
// Drivers brake at different points, so a car is only slow against the slowest speed the player carries through this stretch.
const SLOW_REFERENCE_BEHIND_M = 30;
const SLOW_REFERENCE_AHEAD_M = 150;
const PROFILE_BINS = 1024;
const PROFILE_SEARCH_BINS = 2;
const PROFILE_MIN_MPS = 5;
const CORNER_BRAKE_SECONDS = 2;
const CORNER_BRAKE_MIN_M = 20;
const CRASH_FAST_MPS = 15;
const CRASH_STOP_MPS = 3;
const CRASH_RUNOFF_M = 80;
const CRASH_WINDOW_MS = 4000;
const RESUME_MPS = 10;
// A pit limiter holds one speed for seconds; a car that crashes does not.
const LIMITER_MIN_MPS = 10;
const LIMITER_MAX_MPS = 25;
const LIMITER_TOLERANCE_MPS = 1.5;
const LIMITER_HOLD_MS = 2_500;
const LIMITER_RELEASE_MS = 1_500;
const PILEUP_CARS = 2;
const PILEUP_RADIUS_M = 150;
const PILEUP_WINDOW_MS = 30_000;
const INCIDENT_MAX_MS = 60_000;
const RACING_SURFACE_MPS = 30;
const STOP_SURFACE_CELLS = 3;
const PATH_SURFACE_CELLS = 2;
// Crashed cars stop in run-off up to CRASH_RUNOFF_M from the line the player's fractions were learned on.
const FRACTION_SEARCH_CELLS = Math.ceil(CRASH_RUNOFF_M / CELL_M);
const CLUSTER_RADIUS_M = 30;
const HEADING_MIN_RUN_M = 3;

interface AcEvoGapInputs {
  playerRow: number;
  carIndexes: readonly unknown[] | null;
  xs: readonly unknown[];
  zs: readonly unknown[];
  skip: (row: number) => boolean;
  timeMs: number;
  playerLapFraction: number | null;
  /** Race time is up: cars stop after the finish all over the track. */
  raceTimeUp?: boolean;
}

interface AcEvoGapCar {
  carId: string;
  gapS: number;
}

export interface AcEvoGapReading {
  ahead: readonly AcEvoGapCar[];
  behind: AcEvoGapCar | null;
  traffic: readonly LiveTrafficHazard[];
  incidents: readonly AcEvoIncident[];
  riskyCarIds: readonly string[];
  carsCloseAhead: number;
}

interface AcEvoIncident {
  id: string;
  kind: "crash" | "pileup";
  carCount: number;
  fraction: number | null;
  distanceM: number | null;
  startedAtMs: number;
  onTrack: LiveTrackIncident["onTrack"];
  side: LiveTrackIncident["side"];
  coverage: number | null;
  clearSide: LiveTrackIncident["clearSide"];
}

interface PlayerAlongTrack {
  fraction: number;
  direction: 1 | -1;
  lengthM: number;
}

interface PlayerContext {
  playerRow: number;
  playerX: number;
  playerZ: number;
  playerSpeed: number;
  playerAlong: PlayerAlongTrack | null;
  hasHeading: boolean;
}

interface GapAccumulator {
  aheadRows: number[];
  aheadGaps: number[];
  behindRow: number;
  behindGap: number;
  carsCloseAhead: number;
}

interface RowGaps {
  corridorAhead: boolean | null;
  ahead: number;
  behind: number;
}

interface CornerSpan {
  startFrac: number;
  endFrac: number;
}

interface IncidentState {
  id: string;
  kind: "crash" | "pileup";
  rows: number[];
  involved: Set<string>;
  fraction: number | null;
  startedAtMs: number;
}

const NO_RISKY: readonly string[] = [];
const NO_CORNERS: readonly CornerSpan[] = [];
const EMPTY: AcEvoGapReading = { ahead: [], behind: null, traffic: [], incidents: [], riskyCarIds: NO_RISKY, carsCloseAhead: 0 };

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const wrapFraction = (fraction: number): number => ((fraction % 1) + 1) % 1;

const cellKey = (ix: number, iz: number): number => (ix + CELL_OFFSET) * CELL_STRIDE + (iz + CELL_OFFSET);

/**
 * AC Evo reports no gaps and no car order, only world positions. Every car
 * stamps the grid cells it drives through with the session time; the gap to a
 * car is the time between it and the player occupying the same cell.
 */
export class AcEvoGapDeriver {
  /** The game's car list closes up when a car leaves, so every car keeps its own slot in the arrays below. */
  private readonly slots = new Map<number, number>();
  private readonly slotRows = new Int32Array(MAX_CARS);
  private readonly slotXs: unknown[] = [];
  private readonly slotZs: unknown[] = [];
  private readonly slotCars: unknown[] = [];
  private readonly cells = new Map<number, Float64Array>();
  private readonly prevX = new Float64Array(MAX_CARS);
  private readonly prevZ = new Float64Array(MAX_CARS);
  private readonly prevMs = new Float64Array(MAX_CARS);
  private readonly speed = new Float64Array(MAX_CARS);
  private readonly firstX = new Float64Array(MAX_CARS);
  private readonly firstZ = new Float64Array(MAX_CARS);
  private readonly seen = new Uint8Array(MAX_CARS);
  private readonly moved = new Uint8Array(MAX_CARS);
  private readonly stillMs = new Float64Array(MAX_CARS);
  private readonly sampleSpeed = new Float64Array(MAX_CARS);
  private readonly cellTopSpeed = new Map<number, number>();
  private readonly pitCells = new Set<number>();
  private readonly lastFastX = new Float64Array(MAX_CARS);
  private readonly lastFastZ = new Float64Array(MAX_CARS);
  private readonly onTrack = new Uint8Array(MAX_CARS);
  private readonly lastFastMs = new Float64Array(MAX_CARS).fill(Number.NEGATIVE_INFINITY);
  private readonly stopMs = new Float64Array(MAX_CARS);
  private readonly heldMps = new Float64Array(MAX_CARS).fill(Number.NaN);
  private readonly heldSinceMs = new Float64Array(MAX_CARS);
  private readonly lastLimiterMs = new Float64Array(MAX_CARS).fill(Number.NEGATIVE_INFINITY);
  private readonly stopped = new Uint8Array(MAX_CARS);
  private readonly fractions = new Map<number, number>();
  private readonly playerProfile = new Float64Array(PROFILE_BINS).fill(Number.NaN);
  private corners: readonly CornerSpan[] = NO_CORNERS;
  private stationaryCallouts = true;
  private incidents: IncidentState[] = [];
  private incidentCounter = 0;
  private incidentSignature = "";
  private incidentSnapshot: readonly AcEvoIncident[] = [];
  private readonly incidentCounts = new Map<string, number>();
  private readonly trackCutCounts = new Map<string, number>();
  private readonly cutState = new Uint8Array(MAX_CARS);
  private readonly cutStartMs = new Float64Array(MAX_CARS);
  private readonly offTrackBeyond = new Float64Array(MAX_CARS);
  private riskySnapshot: readonly string[] = NO_RISKY;
  private headingX = 0;
  private headingZ = 0;
  /** After a position jump the old heading may point the wrong way, so a car already passed would look ahead. */
  private headingStale = false;
  private headingFromX = Number.NaN;
  private headingFromZ = Number.NaN;
  private lastComputeMs = Number.NEGATIVE_INFINITY;
  private last: AcEvoGapReading = EMPTY;
  /** Signed gap to every car by row: positive when the car is ahead of the player. */
  private readonly rowGapS = new Float64Array(MAX_CARS).fill(Number.NaN);
  private rowCarIds: readonly string[] = [];
  private corridor: TrackCorridorIndex | null = null;
  private mirrored: boolean | null = null;
  private corridorLapOffset: number | null = null;

  setTrackCorridor(corridor: TrackCorridorIndex | null): void {
    this.corridor = corridor;
    this.corridorLapOffset = null;
    this.playerProfile.fill(Number.NaN);
    this.cutState.fill(CUT_INSIDE);
  }

  setTrackSegments(segments: readonly NamedSegment[] | null): void {
    this.corners = segments
      ? segments
        .filter((segment) => segment.type === "corner")
        .sort((a, b) => a.startFrac - b.startFrac)
        .map((segment) => ({ startFrac: segment.startFrac, endFrac: segment.endFrac }))
      : NO_CORNERS;
  }

  setStationaryCallouts(enabled: boolean): void {
    this.stationaryCallouts = enabled;
  }

  reset(): void {
    this.slots.clear();
    this.cells.clear();
    this.cellTopSpeed.clear();
    this.pitCells.clear();
    this.fractions.clear();
    this.playerProfile.fill(Number.NaN);
    this.corridorLapOffset = null;
    this.incidents = [];
    this.incidentCounts.clear();
    this.trackCutCounts.clear();
    this.cutState.fill(CUT_INSIDE);
    this.offTrackBeyond.fill(0);
    this.riskySnapshot = NO_RISKY;
    this.lastFastMs.fill(Number.NEGATIVE_INFINITY);
    this.heldMps.fill(Number.NaN);
    this.lastLimiterMs.fill(Number.NEGATIVE_INFINITY);
    this.stopped.fill(0);
    this.onTrack.fill(0);
    this.seen.fill(0);
    this.moved.fill(0);
    this.stillMs.fill(0);
    this.sampleSpeed.fill(0);
    this.speed.fill(0);
    this.headingX = 0;
    this.headingZ = 0;
    this.headingStale = false;
    this.headingFromX = Number.NaN;
    this.headingFromZ = Number.NaN;
    this.lastComputeMs = Number.NEGATIVE_INFINITY;
    this.last = EMPTY;
    this.rowGapS.fill(Number.NaN);
  }

  update(frame: AcEvoGapInputs): AcEvoGapReading {
    const { timeMs } = frame;
    if (!finite(timeMs)) return EMPTY;
    if (timeMs < this.lastComputeMs) this.reset();
    const input = frame.carIndexes ? this.bySlot(frame, frame.carIndexes) : frame;
    const { playerRow, xs, zs } = input;
    const count = Math.min(xs.length, zs.length, MAX_CARS);
    if (playerRow < 0 || playerRow >= count) return EMPTY;
    for (let row = 0; row < count; row += 1) this.observe(row, xs[row], zs[row], timeMs, input.skip(row));
    const playerSkipped = input.skip(playerRow);
    this.stampFraction(xs[playerRow], zs[playerRow], input.playerLapFraction, playerSkipped);
    if (playerSkipped && finite(xs[playerRow]) && finite(zs[playerRow])) this.pitCells.add(cellKey(Math.floor((xs[playerRow] as number) / CELL_M), Math.floor((zs[playerRow] as number) / CELL_M)));
    this.updateHeading(xs[playerRow] as number, zs[playerRow] as number);
    if (timeMs - this.lastComputeMs < MIN_RECOMPUTE_MS) return this.last;
    this.lastComputeMs = timeMs;
    this.rowGapS.fill(Number.NaN);
    this.last = this.compute(input, count);
    this.rowCarIds = Array.from({ length: count }, (_, row) => carIdOf(input, row));
    return this.last;
  }

  private bySlot(frame: AcEvoGapInputs, carIndexes: readonly unknown[]): AcEvoGapInputs {
    this.assignSlotRows(carIndexes, Math.min(frame.xs.length, frame.zs.length, MAX_CARS));
    return this.projectSlots(frame, carIndexes);
  }

  private assignSlotRows(carIndexes: readonly unknown[], count: number): void {
    const { slotRows } = this;
    const joining: number[] = [];
    slotRows.fill(-1);
    for (let row = 0; row < count; row += 1) {
      const index = carIndexes[row];
      const slot = this.slots.get(finite(index) ? index : row);
      if (slot === undefined) joining.push(row);
      else slotRows[slot] = row;
    }
    for (const row of joining) {
      const index = carIndexes[row];
      slotRows[this.claimSlot(finite(index) ? index : row)] = row;
    }
  }

  private projectSlots(frame: AcEvoGapInputs, carIndexes: readonly unknown[]): AcEvoGapInputs {
    const { slotRows, slotXs, slotZs, slotCars } = this;
    for (let slot = 0; slot < MAX_CARS; slot += 1) {
      const row = slotRows[slot]!;
      if (row < 0) this.stopped[slot] = 0;
      slotXs[slot] = row < 0 ? undefined : frame.xs[row];
      slotZs[slot] = row < 0 ? undefined : frame.zs[row];
      slotCars[slot] = row < 0 ? undefined : finite(carIndexes[row]) ? carIndexes[row] : row;
    }
    return {
      ...frame, xs: slotXs, zs: slotZs, carIndexes: slotCars,
      playerRow: slotRows.indexOf(frame.playerRow),
      skip: (slot) => slotRows[slot]! < 0 || frame.skip(slotRows[slot]!),
    };
  }

  private claimSlot(car: number): number {
    let slot = this.slots.size;
    if (slot === MAX_CARS) {
      const [gone, freed] = [...this.slots].find(([, taken]) => this.slotRows[taken]! < 0)!;
      this.slots.delete(gone);
      slot = freed;
      for (const cell of this.cells.values()) cell[slot] = -1;
      this.seen[slot] = 0;
      this.moved[slot] = 0;
      this.onTrack[slot] = 0;
      this.stopped[slot] = 0;
      this.lastFastMs[slot] = Number.NEGATIVE_INFINITY;
      this.heldMps[slot] = Number.NaN;
      this.lastLimiterMs[slot] = Number.NEGATIVE_INFINITY;
      this.cutState[slot] = CUT_INSIDE;
      this.offTrackBeyond[slot] = 0;
    }
    this.slots.set(car, slot);
    return slot;
  }

  private observe(row: number, x: unknown, z: unknown, timeMs: number, skipped: boolean): void {
    if (!finite(x) || !finite(z)) {
      this.seen[row] = 0;
      return;
    }
    if (this.seen[row] === 0) {
      this.firstSample(row, x, z, timeMs, skipped);
      return;
    }
    const dtMs = timeMs - this.prevMs[row]!;
    if (dtMs < MIN_SAMPLE_MS) return;
    const distance = Math.hypot(x - this.prevX[row]!, z - this.prevZ[row]!);
    if (this.awaitsPositionUpdate(row, distance, dtMs)) return;
    this.sampleSpeed[row] = distance / (dtMs / 1000);
    if (distance <= MAX_JUMP_M && distance / (dtMs / 1000) <= MAX_SPEED_MPS) this.trackMotion(row, x, z, timeMs, dtMs, distance, skipped);
    else this.resetMotion(row, x, z, timeMs, skipped);
    this.prevX[row] = x;
    this.prevZ[row] = z;
    this.prevMs[row] = timeMs;
    this.markMoved(row, x, z);
  }

  private firstSample(row: number, x: number, z: number, timeMs: number, skipped: boolean): void {
    this.seen[row] = 1;
    this.firstX[row] = x;
    this.firstZ[row] = z;
    this.prevX[row] = x;
    this.prevZ[row] = z;
    this.prevMs[row] = timeMs;
    this.speed[row] = Number.NaN;
    this.sampleSpeed[row] = 0;
    this.stillMs[row] = 0;
    if (!skipped) this.stamp(row, x, z, timeMs);
  }

  private awaitsPositionUpdate(row: number, distance: number, dtMs: number): boolean {
    if (distance === 0 && this.sampleSpeed[row]! >= PAUSED_UPDATE_MIN_MPS) {
      if (dtMs < PAUSED_UPDATE_MAX_MS) return true;
      this.speed[row] = 0;
    }
    return false;
  }

  private trackMotion(row: number, x: number, z: number, timeMs: number, dtMs: number, distance: number, skipped: boolean): void {
    const instant = distance / (dtMs / 1000);
    const known = this.speed[row]!;
    this.speed[row] = Number.isNaN(known) ? instant : known + (instant - known) * SPEED_SMOOTHING;
    this.trackLimiter(row, timeMs);
    this.stillMs[row] = this.speed[row]! < STOPPED_MPS ? this.stillMs[row]! + dtMs : 0;
    if (this.speed[row]! >= CRASH_FAST_MPS && this.onRacingSurface(x, z, PATH_SURFACE_CELLS)) {
      this.lastFastMs[row] = timeMs;
      this.lastFastX[row] = x;
      this.lastFastZ[row] = z;
    }
    if (!skipped) this.rasterize(row, this.prevX[row]!, this.prevZ[row]!, x, z, this.prevMs[row]!, timeMs, distance, instant);
  }

  private trackLimiter(row: number, timeMs: number): void {
    const speed = this.speed[row]!;
    if (!(Math.abs(speed - this.heldMps[row]!) <= LIMITER_TOLERANCE_MPS)) {
      this.heldMps[row] = speed;
      this.heldSinceMs[row] = timeMs;
    } else if (speed >= LIMITER_MIN_MPS && speed <= LIMITER_MAX_MPS && timeMs - this.heldSinceMs[row]! >= LIMITER_HOLD_MS) {
      this.lastLimiterMs[row] = timeMs;
    }
  }

  private resetMotion(row: number, x: number, z: number, timeMs: number, skipped: boolean): void {
    // Unknown until the next sample; counting up from zero would make a fast car look slow.
    this.speed[row] = Number.NaN;
    this.lastFastMs[row] = Number.NEGATIVE_INFINITY;
    this.stillMs[row] = 0;
    this.stopped[row] = 0;
    if (!skipped) this.stamp(row, x, z, timeMs);
  }

  private markMoved(row: number, x: number, z: number): void {
    if (this.moved[row] === 0) {
      const mx = x - this.firstX[row]!;
      const mz = z - this.firstZ[row]!;
      if (mx * mx + mz * mz >= MOVED_M * MOVED_M) this.moved[row] = 1;
    }
  }

  private stampFraction(x: unknown, z: unknown, fraction: number | null, skipped: boolean): void {
    if (skipped || !finite(x) || !finite(z) || fraction === null || !(fraction >= 0 && fraction <= 1)) return;
    this.fractions.set(cellKey(Math.floor(x / CELL_M), Math.floor(z / CELL_M)), fraction);
    const along = this.corridor?.fractionAt(x, z, CRASH_RUNOFF_M);
    if (along != null) this.corridorLapOffset = wrapFraction(fraction - along);
  }

  private incidentDistance(
    incident: IncidentState,
    xs: readonly unknown[],
    zs: readonly unknown[],
    playerLapFraction: number | null,
    lengthM: number | null,
  ): number | null {
    if (lengthM === null || playerLapFraction === null) return null;
    const fraction = incident.fraction ?? this.incidentFraction(incident.rows, xs, zs);
    if (fraction === null) return null;
    const ahead = wrapFraction(fraction - playerLapFraction);
    return (ahead <= 0.5 ? ahead : ahead - 1) * lengthM;
  }

  private incidentFraction(rows: readonly number[], xs: readonly unknown[], zs: readonly unknown[]): number | null {
    for (const row of rows) {
      const x = xs[row];
      const z = zs[row];
      const fraction = finite(x) && finite(z) ? this.fractionNear(x, z) : null;
      if (fraction !== null) return fraction;
    }
    return null;
  }

  private fractionNear(x: number, z: number): number | null {
    const ix = Math.floor(x / CELL_M);
    const iz = Math.floor(z / CELL_M);
    for (let radius = 0; radius <= FRACTION_SEARCH_CELLS; radius += 1) {
      for (let dx = -radius; dx <= radius; dx += 1) {
        for (let dz = -radius; dz <= radius; dz += 1) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== radius) continue;
          const fraction = this.fractions.get(cellKey(ix + dx, iz + dz));
          if (fraction !== undefined) return fraction;
        }
      }
    }
    // Cars ahead on a stretch the player has not driven yet are placed by the track data, aligned to the player's laps.
    if (this.corridorLapOffset === null) return null;
    const along = this.corridor?.fractionAt(x, z, CRASH_RUNOFF_M);
    return along == null ? null : wrapFraction(along + this.corridorLapOffset);
  }

  private rasterize(row: number, x0: number, z0: number, x1: number, z1: number, fromMs: number, toMs: number, distance: number, speedMps: number): void {
    const steps = Math.max(1, Math.ceil(distance / RASTER_STEP_M));
    for (let step = 1; step <= steps; step += 1) {
      const t = step / steps;
      const x = x0 + (x1 - x0) * t;
      const z = z0 + (z1 - z0) * t;
      this.stamp(row, x, z, fromMs + (toMs - fromMs) * t);
      const key = cellKey(Math.floor(x / CELL_M), Math.floor(z / CELL_M));
      if (speedMps > (this.cellTopSpeed.get(key) ?? 0)) this.cellTopSpeed.set(key, speedMps);
    }
  }

  private stamp(row: number, x: number, z: number, timeMs: number): void {
    const key = cellKey(Math.floor(x / CELL_M), Math.floor(z / CELL_M));
    let cell = this.cells.get(key);
    if (!cell) {
      cell = new Float64Array(MAX_CARS).fill(-1);
      this.cells.set(key, cell);
    }
    cell[row] = timeMs;
  }

  private updateHeading(x: number, z: number): void {
    if (!finite(x) || !finite(z)) return;
    if (!finite(this.headingFromX)) {
      this.headingFromX = x;
      this.headingFromZ = z;
      return;
    }
    const dx = x - this.headingFromX;
    const dz = z - this.headingFromZ;
    const distance = Math.hypot(dx, dz);
    if (distance < HEADING_STEP_M) return;
    if (distance > MAX_JUMP_M) {
      this.headingStale = true;
      this.headingFromX = x;
      this.headingFromZ = z;
      return;
    }
    const nx = dx / distance;
    const nz = dz / distance;
    const restart = this.headingStale || (this.headingX === 0 && this.headingZ === 0);
    const hx = restart ? nx : this.headingX * (1 - HEADING_SMOOTHING) + nx * HEADING_SMOOTHING;
    const hz = restart ? nz : this.headingZ * (1 - HEADING_SMOOTHING) + nz * HEADING_SMOOTHING;
    const norm = Math.hypot(hx, hz) || 1;
    this.headingStale = false;
    this.headingX = hx / norm;
    this.headingZ = hz / norm;
    this.headingFromX = x;
    this.headingFromZ = z;
  }

  private preparePlayerContext(input: AcEvoGapInputs, playerX: number, playerZ: number): PlayerContext {
    const { playerRow } = input;
    const hasHeading = this.headingX !== 0 || this.headingZ !== 0;
    this.mirrored = this.corridor && hasHeading
      ? this.corridor.mirroredFor(playerX, playerZ, this.headingX, this.headingZ)
      : null;
    const playerSpeed = this.speed[playerRow]!;
    const playerAlong = hasHeading ? this.playerAlongTrack(playerX, playerZ) : null;
    if (playerAlong && !input.skip(playerRow) && finite(input.playerLapFraction) && playerSpeed > PROFILE_MIN_MPS) {
      this.recordPlayerSpeed(wrapFraction(input.playerLapFraction), playerSpeed);
    }
    return { playerRow, playerX, playerZ, playerSpeed, playerAlong, hasHeading };
  }

  private passGaps(player: PlayerContext, row: number, x: number, z: number, timeMs: number): { ahead: number; behind: number } {
    const toCar = this.latestPass(player.playerX, player.playerZ, row, timeMs);
    const toPlayer = this.latestPass(x, z, player.playerRow, timeMs);
    return {
      ahead: toCar < 0 ? Number.POSITIVE_INFINITY : timeMs - toCar,
      behind: toPlayer < 0 ? Number.POSITIVE_INFINITY : timeMs - toPlayer,
    };
  }

  private rowGaps(player: PlayerContext, row: number, x: number, z: number, timeMs: number): RowGaps {
    const relative = player.playerAlong ? this.corridorRelative(player.playerAlong, x, z) : null;
    if (!relative) return { ...this.passGaps(player, row, x, z, timeMs), corridorAhead: null };
    return { ...this.passGaps(player, row, x, z, timeMs), corridorAhead: relative.ahead };
  }

  private recordAheadGap(row: number, ahead: number, racing: boolean, accumulator: GapAccumulator): void {
    if (ahead > MAX_GAP_MS) return;
    insertNearest(accumulator.aheadRows, accumulator.aheadGaps, row, Math.max(ahead / 1000, MIN_GAP_S));
    if (racing && ahead <= HEAVY_TRAFFIC_GAP_MS) accumulator.carsCloseAhead += 1;
  }

  private recordMovingRow(row: number, x: number, z: number, timeMs: number, player: PlayerContext, racing: boolean, accumulator: GapAccumulator): void {
    if ((this.corridor !== null && !racing) || this.moved[row] === 0) return;
    const gaps = this.rowGaps(player, row, x, z, timeMs);
    const preferAhead = gaps.corridorAhead === true || (gaps.corridorAhead === null && gaps.ahead <= gaps.behind);
    const gapMs = preferAhead ? gaps.ahead : gaps.behind;
    if (gapMs <= MAX_GAP_MS) this.rowGapS[row] = Math.max(gapMs / 1000, MIN_GAP_S) * (preferAhead ? 1 : -1);
    if (preferAhead) {
      this.recordAheadGap(row, gaps.ahead, racing, accumulator);
      return;
    }
    if (gaps.behind <= MAX_GAP_MS && gaps.behind < accumulator.behindGap) {
      accumulator.behindGap = gaps.behind;
      accumulator.behindRow = row;
    }
  }

  private recordTrafficRow(
    traffic: LiveTrafficHazard[],
    stoppedCars: { hazard: LiveTrafficHazard; car: StoppedCar }[],
    row: number,
    x: number,
    z: number,
    player: PlayerContext,
    input: AcEvoGapInputs,
    returning: boolean,
  ): void {
    const before = traffic.length;
    this.classifyTraffic(traffic, row, x, z, x - player.playerX, z - player.playerZ, player.playerAlong, player.playerSpeed, input, returning);
    const hazard = traffic[before];
    if (traffic.length === before || !hazard) return;
    const car = this.stoppedCar(row, x, z);
    if (hazard.kind === "stopped") stoppedCars.push({ hazard, car });
    else if (this.corridor && this.mirrored !== null) hazard.side = this.corridor.measure(this.mirrored, [car])?.side ?? null;
  }

  private updateOnTrackFlag(row: number, x: number, z: number): void {
    const ix = Math.floor(x / CELL_M);
    const iz = Math.floor(z / CELL_M);
    if (this.onTrack[row] === 0 && this.onFieldPath(row, ix, iz)) this.onTrack[row] = 1;
  }

  private processRow(
    input: AcEvoGapInputs,
    row: number,
    player: PlayerContext,
    accumulator: GapAccumulator,
    traffic: LiveTrafficHazard[],
    stoppedCars: { hazard: LiveTrafficHazard; car: StoppedCar }[],
  ): void {
    if (row === player.playerRow || input.skip(row)) return;
    const x = input.xs[row];
    const z = input.zs[row];
    if (!finite(x) || !finite(z)) return;
    const returning = this.trackCut(row, x, z, input.timeMs, input);
    this.updateOnTrackFlag(row, x, z);
    const racing = this.isOnRacingSurface(row, x, z);
    this.recordMovingRow(row, x, z, input.timeMs, player, racing, accumulator);
    if (player.hasHeading && !this.headingStale && (racing || returning)) this.recordTrafficRow(traffic, stoppedCars, row, x, z, player, input, returning);
  }

  private compute(input: AcEvoGapInputs, count: number): AcEvoGapReading {
    const { playerRow, xs, zs } = input;
    const playerX = xs[playerRow] as number;
    const playerZ = zs[playerRow] as number;
    if (!finite(playerX) || !finite(playerZ) || (!this.stationaryCallouts && this.moved[playerRow] === 0)) return EMPTY;
    const player = this.preparePlayerContext(input, playerX, playerZ);
    const accumulator: GapAccumulator = {
      aheadRows: [], aheadGaps: [], behindRow: -1, behindGap: Number.POSITIVE_INFINITY, carsCloseAhead: 0,
    };
    const traffic: LiveTrafficHazard[] = [];
    const stoppedCars: { hazard: LiveTrafficHazard; car: StoppedCar }[] = [];
    for (let row = 0; row < count; row += 1) {
      this.processRow(input, row, player, accumulator, traffic, stoppedCars);
    }
    this.measureStoppedCars(stoppedCars);
    this.trackIncidents(input, count);
    traffic.sort((a, b) => a.distanceM - b.distanceM);
    if (traffic.length > MAX_TRAFFIC) traffic.length = MAX_TRAFFIC;
    const { aheadRows, aheadGaps, behindRow, behindGap, carsCloseAhead } = accumulator;
    return {
      ahead: aheadRows.map((row, index) => ({ carId: carIdOf(input, row), gapS: aheadGaps[index]! })),
      behind: behindRow < 0 ? null : { carId: carIdOf(input, behindRow), gapS: Math.max(behindGap / 1000, MIN_GAP_S) },
      traffic,
      incidents: this.snapshotIncidents(xs, zs, input.playerLapFraction),
      riskyCarIds: this.riskySnapshot,
      carsCloseAhead,
    };
  }

  private snapshotIncidents(xs: readonly unknown[], zs: readonly unknown[], playerLapFraction: number | null): readonly AcEvoIncident[] {
    const lengthM = this.corridor?.lengthM ?? null;
    const next = this.incidents.map((incident) => ({
      id: incident.id,
      kind: incident.kind,
      carCount: incident.rows.length,
      fraction: incident.fraction,
      distanceM: this.incidentDistance(incident, xs, zs, playerLapFraction, lengthM),
      startedAtMs: incident.startedAtMs,
      ...this.measureIncident(incident, xs, zs),
    }));
    const signature = next.map((i) => `${i.id}/${i.kind}/${i.carCount}/${i.fraction}/${i.distanceM}/${i.onTrack}/${i.side}/${i.coverage?.toFixed(2)}/${i.clearSide}`).join(",");
    if (signature === this.incidentSignature) return this.incidentSnapshot;
    this.incidentSignature = signature;
    this.incidentSnapshot = next;
    return this.incidentSnapshot;
  }

  private trackIncidents(input: AcEvoGapInputs, count: number): void {
    const { playerRow, xs, zs, timeMs } = input;
    for (let row = 0; row < count; row += 1) {
      if (this.stopped[row] === 1 && this.speed[row]! > RESUME_MPS) this.stopped[row] = 0;
    }
    for (const incident of this.incidents) {
      incident.rows = incident.rows.filter((row) => this.stopped[row] === 1);
      if (incident.fraction === null) incident.fraction = this.incidentFraction(incident.rows, xs, zs);
    }
    this.incidents = this.incidents.filter((incident) => !input.raceTimeUp && incident.rows.length > 0 && timeMs - incident.startedAtMs <= INCIDENT_MAX_MS);
    for (let row = 0; row < count; row += 1) {
      if (row === playerRow || this.stopped[row] === 1 || this.moved[row] === 0 || input.skip(row)) continue;
      if (this.speed[row]! >= CRASH_STOP_MPS || timeMs - this.lastFastMs[row]! > CRASH_WINDOW_MS) continue;
      if (input.raceTimeUp || this.lastFastMs[row]! - this.lastLimiterMs[row]! <= LIMITER_RELEASE_MS) continue;
      const x = xs[row];
      const z = zs[row];
      if (!finite(x) || !finite(z)) continue;
      const nearLastFast = Math.hypot(x - this.lastFastX[row]!, z - this.lastFastZ[row]!) <= CRASH_RUNOFF_M;
      if (!nearLastFast && !this.onRacingSurface(x, z, STOP_SURFACE_CELLS)) continue;
      this.stopped[row] = 1;
      this.stopMs[row] = timeMs;
      this.joinIncident(row, x, z, timeMs, xs, zs, carIdOf(input, row));
    }
  }

  /** Null while the gap to this car is not known. */
  signedGapOf(carId: string): number | null {
    const gapS = this.rowGapS[this.rowCarIds.indexOf(carId)];
    return gapS === undefined || Number.isNaN(gapS) ? null : gapS;
  }

  incidentCountOf(carId: string): number {
    return this.incidentCounts.get(carId) ?? 0;
  }

  trackCutCountOf(carId: string): number {
    return this.trackCutCounts.get(carId) ?? 0;
  }

  private markRisky(carId: string): void {
    if (!this.riskySnapshot.includes(carId)) this.riskySnapshot = [...this.riskySnapshot, carId];
  }

  private countInvolvement(incident: IncidentState, carId: string): void {
    if (incident.involved.has(carId)) return;
    incident.involved.add(carId);
    const count = (this.incidentCounts.get(carId) ?? 0) + 1;
    this.incidentCounts.set(carId, count);
    this.markRisky(carId);
  }

  // A stop past the edge is an incident instead of a cut.
  private trackCut(row: number, x: number, z: number, timeMs: number, input: AcEvoGapInputs): boolean {
    const fix = this.corridor?.locate(x, z);
    if (fix === undefined) return false;
    const beyondM = fix === null ? Number.POSITIVE_INFINITY : Math.max(-fix.t, fix.t - 1) * fix.widthM;
    const returning = this.updateOffTrackBeyond(row, beyondM);
    const state = this.cutState[row]!;
    const next = nextCutState(state, this.cutStartMs[row]!, {
      beyondM, speedMps: this.speed[row]!, eligible: this.stopped[row] === 0 && fix !== null, timeMs,
    });
    if (state === CUT_INSIDE && next !== CUT_INSIDE) this.cutStartMs[row] = timeMs;
    if (state === CUT_ACTIVE && next === CUT_INSIDE) this.countTrackCut(carIdOf(input, row));
    this.cutState[row] = next;
    return returning;
  }

  private updateOffTrackBeyond(row: number, beyondM: number): boolean {
    const previousBeyond = this.offTrackBeyond[row]!;
    this.offTrackBeyond[row] = beyondM > 0 ? beyondM : 0;
    return beyondM > STOP_BOUNDARY_MARGIN_M && previousBeyond > beyondM && this.speed[row]! >= STOPPED_MPS;
  }

  private countTrackCut(carId: string): void {
    const count = (this.trackCutCounts.get(carId) ?? 0) + 1;
    this.trackCutCounts.set(carId, count);
    this.markRisky(carId);
  }

  private joinIncident(row: number, x: number, z: number, timeMs: number, xs: readonly unknown[], zs: readonly unknown[], carId: string): void {
    for (const incident of this.incidents) {
      const near = incident.rows.some((member) => {
        const mx = xs[member];
        const mz = zs[member];
        return finite(mx) && finite(mz) && Math.hypot(mx - x, mz - z) <= PILEUP_RADIUS_M && Math.abs(this.stopMs[member]! - timeMs) <= PILEUP_WINDOW_MS;
      });
      if (!near) continue;
      incident.rows.push(row);
      this.countInvolvement(incident, carId);
      if (incident.rows.length >= PILEUP_CARS) incident.kind = "pileup";
      return;
    }
    this.incidentCounter += 1;
    const created: IncidentState = { id: `incident-${this.incidentCounter}`, kind: "crash", rows: [row], involved: new Set(), fraction: this.incidentFraction([row], xs, zs), startedAtMs: timeMs };
    this.countInvolvement(created, carId);
    this.incidents.push(created);
  }

  private isOnRacingSurface(row: number, x: number, z: number): boolean {
    if (this.corridor) {
      const fix = this.corridor.locate(x, z);
      if (fix) return Math.max(-fix.t, fix.t - 1) * fix.widthM <= STOP_BOUNDARY_MARGIN_M;
    }
    return this.onTrack[row] === 1 && this.onRacingSurface(x, z, STOP_SURFACE_CELLS);
  }

  private onRacingSurface(x: number, z: number, radius: number): boolean {
    const ix = Math.floor(x / CELL_M);
    const iz = Math.floor(z / CELL_M);
    if (this.pitCells.has(cellKey(ix, iz))) return false;
    for (let dx = -radius; dx <= radius; dx += 1) {
      for (let dz = -radius; dz <= radius; dz += 1) {
        if ((this.cellTopSpeed.get(cellKey(ix + dx, iz + dz)) ?? 0) >= RACING_SURFACE_MPS) return true;
      }
    }
    return false;
  }

  private corridorRelative(playerAlong: PlayerAlongTrack, x: number, z: number): { ahead: boolean; delta: number } | null {
    const along = this.corridor?.fractionAt(x, z, CRASH_RUNOFF_M);
    if (along === null || along === undefined) return null;
    const delta = wrapFraction(playerAlong.direction * (along - playerAlong.fraction));
    if (delta === 0) return null;
    return { ahead: delta < 0.5, delta };
  }

  private playerAlongTrack(x: number, z: number): PlayerAlongTrack | null {
    const corridor = this.corridor;
    if (!corridor) return null;
    const fraction = corridor.fractionAt(x, z, CRASH_RUNOFF_M);
    const direction = fraction === null ? null : corridor.travelDirection(x, z, this.headingX, this.headingZ);
    return fraction === null || direction === null ? null : { fraction, direction, lengthM: corridor.lengthM };
  }

  // Measured along the track so a car beyond a bend counts as soon as it is in range, not once the player points at it.
  private distanceAhead(x: number, z: number, dx: number, dz: number, playerAlong: PlayerAlongTrack | null): number | null {
    const carFraction = playerAlong ? this.corridor!.fractionAt(x, z, CRASH_RUNOFF_M) : null;
    if (playerAlong && carFraction !== null) {
      const distance = wrapFraction(playerAlong.direction * (carFraction - playerAlong.fraction)) * playerAlong.lengthM;
      return distance > 0 && distance <= TRAFFIC_RANGE_M ? distance : null;
    }
    const forward = dx * this.headingX + dz * this.headingZ;
    if (forward <= 0) return null;
    const lateral = Math.abs(dx * this.headingZ - dz * this.headingX);
    const distance = Math.hypot(dx, dz);
    return distance > TRAFFIC_RANGE_M || lateral > TRAFFIC_LATERAL_M ? null : distance;
  }

  private classifyTraffic(
    traffic: LiveTrafficHazard[],
    row: number,
    x: number,
    z: number,
    dx: number,
    dz: number,
    playerAlong: PlayerAlongTrack | null,
    playerSpeed: number,
    input: AcEvoGapInputs,
    returning: boolean,
  ): void {
    const distance = this.distanceAhead(x, z, dx, dz, playerAlong);
    if (distance === null) return;
    const speed = this.speed[row]!;
    let kind: LiveTrafficHazard["kind"] | null = null;
    if (speed < STOPPED_MPS && this.stillMs[row]! >= STOPPED_CONFIRM_MS) kind = "stopped";
    else if ((returning && playerSpeed - speed >= REJOIN_CLOSING_MPS) || this.isSlowHazard(speed, distance, playerAlong, playerSpeed, input)) kind = "slow";
    if (kind) traffic.push({ carId: carIdOf(input, row), distanceM: distance, speedMps: speed, kind, side: null, blocking: null, coverage: null, clearSide: null });
  }

  private recordPlayerSpeed(fraction: number, speedMps: number): void {
    const index = Math.min(PROFILE_BINS - 1, Math.floor(fraction * PROFILE_BINS));
    const previous = this.playerProfile[index]!;
    if (Number.isNaN(previous) || speedMps > previous) this.playerProfile[index] = speedMps;
  }

  private slowestSpeedAround(fraction: number, playerAlong: PlayerAlongTrack): number | null {
    let slowest = this.expectedSpeedAt(fraction);
    if (slowest === null) return null;
    const stepM = playerAlong.lengthM / PROFILE_BINS;
    for (let offsetM = -SLOW_REFERENCE_BEHIND_M; offsetM <= SLOW_REFERENCE_AHEAD_M; offsetM += stepM) {
      const speed = this.expectedSpeedAt(wrapFraction(fraction + playerAlong.direction * offsetM / playerAlong.lengthM));
      if (speed !== null && speed < slowest) slowest = speed;
    }
    return slowest;
  }

  private expectedSpeedAt(fraction: number): number | null {
    const index = Math.min(PROFILE_BINS - 1, Math.floor(fraction * PROFILE_BINS));
    for (let offset = 0; offset <= PROFILE_SEARCH_BINS; offset += 1) {
      const forward = (index + offset) % PROFILE_BINS;
      const speed = this.playerProfile[forward]!;
      if (!Number.isNaN(speed)) return speed;
      if (offset === 0) continue;
      const backward = (index - offset + PROFILE_BINS) % PROFILE_BINS;
      const other = this.playerProfile[backward]!;
      if (!Number.isNaN(other)) return other;
    }
    return null;
  }

  private isSlowHazard(
    speed: number,
    distance: number,
    playerAlong: PlayerAlongTrack | null,
    playerSpeed: number,
    input: AcEvoGapInputs,
  ): boolean {
    if (!(playerSpeed > SLOW_PLAYER_MIN_MPS)) return false;
    const playerFraction = input.playerLapFraction;
    if (playerAlong && finite(playerFraction) && playerAlong.lengthM > 0) {
      const carFraction = wrapFraction(playerFraction + playerAlong.direction * distance / playerAlong.lengthM);
      const expected = this.slowestSpeedAround(carFraction, playerAlong);
      if (expected !== null) return this.isDramaticallySlower(speed, expected);
      if (this.isCornering(carFraction, speed, playerAlong)) return false;
    }
    if (this.corners.length === 0 && speed >= SLOW_WITHOUT_REFERENCE_MPS) return false;
    return this.isDramaticallySlower(speed, playerSpeed);
  }

  private isDramaticallySlower(speed: number, reference: number): boolean {
    return reference > SLOW_PLAYER_MIN_MPS && reference - speed >= SLOW_DELTA_MPS && speed < SLOW_RATIO * reference;
  }

  private isCornering(fraction: number, speedMps: number, playerAlong: PlayerAlongTrack): boolean {
    if (this.corners.length === 0) return false;
    for (const corner of this.corners) {
      const inside = corner.startFrac <= corner.endFrac
        ? fraction >= corner.startFrac && fraction < corner.endFrac
        : fraction >= corner.startFrac || fraction < corner.endFrac;
      if (inside) return true;
    }
    const lookaheadM = Math.max(CORNER_BRAKE_MIN_M, speedMps * CORNER_BRAKE_SECONDS);
    const lookaheadFrac = lookaheadM / playerAlong.lengthM;
    for (const corner of this.corners) {
      const ahead = playerAlong.direction === 1
        ? wrapFraction(corner.startFrac - fraction)
        : wrapFraction(fraction - corner.endFrac);
      if (ahead <= lookaheadFrac) return true;
    }
    return false;
  }

  private stoppedCar(row: number, x: number, z: number): StoppedCar {
    const dx = x - this.lastFastX[row]!;
    const dz = z - this.lastFastZ[row]!;
    const run = Math.hypot(dx, dz);
    if (!Number.isFinite(this.lastFastMs[row]!) || run < HEADING_MIN_RUN_M) return { x, z, headX: 0, headZ: 0 };
    return { x, z, headX: dx / run, headZ: dz / run };
  }

  private measureStoppedCars(stopped: readonly { hazard: LiveTrafficHazard; car: StoppedCar }[]): void {
    const corridor = this.corridor;
    if (!corridor || this.mirrored === null) return;
    for (const { hazard, car } of stopped) {
      const cluster = [car];
      for (const other of stopped) {
        if (other.car !== car && Math.hypot(other.car.x - car.x, other.car.z - car.z) <= CLUSTER_RADIUS_M) cluster.push(other.car);
      }
      const reading = corridor.measure(this.mirrored, cluster);
      if (!reading) continue;
      hazard.side = reading.side;
      hazard.blocking = reading.blocking;
      hazard.coverage = reading.coverage;
      hazard.clearSide = reading.clearSide;
    }
  }

  private measureIncident(incident: IncidentState, xs: readonly unknown[], zs: readonly unknown[]): Pick<AcEvoIncident, "onTrack" | "side" | "coverage" | "clearSide"> {
    const cars: StoppedCar[] = [];
    for (const row of incident.rows) {
      const x = xs[row];
      const z = zs[row];
      if (finite(x) && finite(z)) cars.push(this.stoppedCar(row, x, z));
    }
    const reading = this.corridor && this.mirrored !== null && cars.length > 0 ? this.corridor.measure(this.mirrored, cars) : null;
    return reading
      ? { onTrack: reading.anyBlocking, side: reading.side, coverage: reading.coverage, clearSide: reading.clearSide }
      : { onTrack: null, side: null, coverage: null, clearSide: null };
  }

  private latestPass(x: number, z: number, row: number, timeMs: number): number {
    const ix = Math.floor(x / CELL_M);
    const iz = Math.floor(z / CELL_M);
    const newest = this.newestPass(ix, iz, row, timeMs);
    let best = -1;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dz = -1; dz <= 1; dz += 1) {
        const pass = this.passAt(ix + dx, iz + dz, row);
        // The closest cell may hold only last lap's pass when the car took a slightly different line this lap.
        if (pass < 0 || pass > timeMs || newest - pass > PREVIOUS_LAP_PASS_MS) continue;
        const distance = Math.hypot(x - (ix + dx + 0.5) * CELL_M, z - (iz + dz + 0.5) * CELL_M);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = pass;
        }
      }
    }
    return best;
  }

  private newestPass(ix: number, iz: number, row: number, timeMs: number): number {
    let newest = -1;
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dz = -1; dz <= 1; dz += 1) {
        const pass = this.passAt(ix + dx, iz + dz, row);
        if (pass <= timeMs && pass > newest) newest = pass;
      }
    }
    return newest;
  }

  private passAt(ix: number, iz: number, row: number): number {
    return this.cells.get(cellKey(ix, iz))?.[row] ?? -1;
  }

  private onFieldPath(row: number, ix: number, iz: number): boolean {
    for (let dx = -FIELD_RADIUS_CELLS; dx <= FIELD_RADIUS_CELLS; dx += 1) {
      for (let dz = -FIELD_RADIUS_CELLS; dz <= FIELD_RADIUS_CELLS; dz += 1) {
        const cell = this.cells.get(cellKey(ix + dx, iz + dz));
        if (!cell) continue;
        for (let other = 0; other < MAX_CARS; other += 1) if (other !== row && cell[other]! >= 0) return true;
      }
    }
    return false;
  }
}

function carIdOf(input: AcEvoGapInputs, row: number): string {
  const index = input.carIndexes?.[row];
  return String(finite(index) ? index : row);
}

function insertNearest(rows: number[], gaps: number[], row: number, gap: number): void {
  let index = gaps.length;
  while (index > 0 && gaps[index - 1]! > gap) index -= 1;
  if (index >= MAX_AHEAD) return;
  rows.splice(index, 0, row);
  gaps.splice(index, 0, gap);
  if (rows.length > MAX_AHEAD) {
    rows.pop();
    gaps.pop();
  }
}
