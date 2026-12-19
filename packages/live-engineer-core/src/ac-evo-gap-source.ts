import type { LiveTrafficHazard } from "@raceiq/shared/telemetry/live/gap-trend";

const CELL_M = 8;
const CELL_OFFSET = 1 << 20;
const CELL_STRIDE = 1 << 21;
const MAX_CARS = 64;
const MAX_AHEAD = 3;
const HEAVY_TRAFFIC_GAP_MS = 2000;
const MAX_TRAFFIC = 3;
const MAX_GAP_MS = 90_000;
const MIN_GAP_S = 0.02;
const FIELD_RADIUS_CELLS = 3;
const RASTER_STEP_M = CELL_M / 2;
const MAX_JUMP_M = 150;
const MIN_SAMPLE_MS = 50;
const SPEED_SMOOTHING = 0.25;
const MAX_SPEED_MPS = 150;
const MOVED_M = 2;
const SEEN_MOVING_MPS = 8;
const HEADING_STEP_M = 3;
const HEADING_SMOOTHING = 0.4;
const MIN_RECOMPUTE_MS = 100;
const TRAFFIC_RANGE_M = 400;
const TRAFFIC_LATERAL_M = 30;
const STOPPED_MPS = 3;
const SLOW_PLAYER_MIN_MPS = 20;
const SLOW_DELTA_MPS = 15;
const SLOW_RATIO = 0.6;
const CRASH_FAST_MPS = 15;
const CRASH_STOP_MPS = 3;
const CRASH_RUNOFF_M = 80;
const CRASH_WINDOW_MS = 4000;
const RESUME_MPS = 10;
const PILEUP_CARS = 2;
const PILEUP_RADIUS_M = 150;
const PILEUP_WINDOW_MS = 30_000;
const INCIDENT_MAX_MS = 60_000;
const RISKY_INCIDENT_COUNT = 2;
const RACING_SURFACE_MPS = 30;
const STOP_SURFACE_CELLS = 3;
const PATH_SURFACE_CELLS = 2;
const FRACTION_SEARCH_CELLS = 2;

export interface AcEvoGapInputs {
  playerRow: number;
  carIndexes: readonly unknown[] | null;
  xs: readonly unknown[];
  zs: readonly unknown[];
  skip: (row: number) => boolean;
  timeMs: number;
  playerLapFraction: number | null;
}

export interface AcEvoGapCar {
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

export interface AcEvoIncident {
  id: string;
  kind: "crash" | "pileup";
  carCount: number;
  fraction: number | null;
  startedAtMs: number;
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
const EMPTY: AcEvoGapReading = { ahead: [], behind: null, traffic: [], incidents: [], riskyCarIds: NO_RISKY, carsCloseAhead: 0 };

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

const cellKey = (ix: number, iz: number): number => (ix + CELL_OFFSET) * CELL_STRIDE + (iz + CELL_OFFSET);

/**
 * AC Evo reports no gaps and no car order, only world positions. Every car
 * stamps the grid cells it drives through with the session time; the gap to a
 * car is the time between it and the player occupying the same cell.
 */
export class AcEvoGapDeriver {
  private readonly cells = new Map<number, Float64Array>();
  private readonly prevX = new Float64Array(MAX_CARS);
  private readonly prevZ = new Float64Array(MAX_CARS);
  private readonly prevMs = new Float64Array(MAX_CARS);
  private readonly speed = new Float64Array(MAX_CARS);
  private readonly firstX = new Float64Array(MAX_CARS);
  private readonly firstZ = new Float64Array(MAX_CARS);
  private readonly seen = new Uint8Array(MAX_CARS);
  private readonly moved = new Uint8Array(MAX_CARS);
  private readonly seenMoving = new Uint8Array(MAX_CARS);
  private readonly cellTopSpeed = new Map<number, number>();
  private readonly pitCells = new Set<number>();
  private readonly lastFastX = new Float64Array(MAX_CARS);
  private readonly lastFastZ = new Float64Array(MAX_CARS);
  private readonly onTrack = new Uint8Array(MAX_CARS);
  private readonly lastFastMs = new Float64Array(MAX_CARS).fill(Number.NEGATIVE_INFINITY);
  private readonly stopMs = new Float64Array(MAX_CARS);
  private readonly stopped = new Uint8Array(MAX_CARS);
  private readonly fractions = new Map<number, number>();
  private stationaryCallouts = true;
  private incidents: IncidentState[] = [];
  private incidentCounter = 0;
  private incidentSignature = "";
  private incidentSnapshot: readonly AcEvoIncident[] = [];
  private readonly incidentCounts = new Map<string, number>();
  private riskySnapshot: readonly string[] = NO_RISKY;
  private headingX = 0;
  private headingZ = 0;
  private headingFromX = Number.NaN;
  private headingFromZ = Number.NaN;
  private lastComputeMs = Number.NEGATIVE_INFINITY;
  private last: AcEvoGapReading = EMPTY;

  setStationaryCallouts(enabled: boolean): void {
    this.stationaryCallouts = enabled;
  }

  reset(): void {
    this.cells.clear();
    this.cellTopSpeed.clear();
    this.pitCells.clear();
    this.fractions.clear();
    this.incidents = [];
    this.incidentCounts.clear();
    this.riskySnapshot = NO_RISKY;
    this.lastFastMs.fill(Number.NEGATIVE_INFINITY);
    this.stopped.fill(0);
    this.onTrack.fill(0);
    this.seen.fill(0);
    this.moved.fill(0);
    this.seenMoving.fill(0);
    this.speed.fill(0);
    this.headingX = 0;
    this.headingZ = 0;
    this.headingFromX = Number.NaN;
    this.headingFromZ = Number.NaN;
    this.lastComputeMs = Number.NEGATIVE_INFINITY;
    this.last = EMPTY;
  }

  update(input: AcEvoGapInputs): AcEvoGapReading {
    const { playerRow, xs, zs, timeMs } = input;
    if (!finite(timeMs)) return EMPTY;
    if (timeMs < this.lastComputeMs) this.reset();
    const count = Math.min(xs.length, zs.length, MAX_CARS);
    if (playerRow < 0 || playerRow >= count) return EMPTY;
    for (let row = 0; row < count; row += 1) this.observe(row, xs[row], zs[row], timeMs, input.skip(row));
    const playerSkipped = input.skip(playerRow);
    this.stampFraction(xs[playerRow], zs[playerRow], input.playerLapFraction, playerSkipped);
    if (playerSkipped && finite(xs[playerRow]) && finite(zs[playerRow])) this.pitCells.add(cellKey(Math.floor((xs[playerRow] as number) / CELL_M), Math.floor((zs[playerRow] as number) / CELL_M)));
    this.updateHeading(xs[playerRow] as number, zs[playerRow] as number);
    if (timeMs - this.lastComputeMs < MIN_RECOMPUTE_MS) return this.last;
    this.lastComputeMs = timeMs;
    this.last = this.compute(input, count);
    return this.last;
  }

  private observe(row: number, x: unknown, z: unknown, timeMs: number, skipped: boolean): void {
    if (!finite(x) || !finite(z)) {
      this.seen[row] = 0;
      return;
    }
    if (this.seen[row] === 0) {
      this.seen[row] = 1;
      this.firstX[row] = x;
      this.firstZ[row] = z;
      this.prevX[row] = x;
      this.prevZ[row] = z;
      this.prevMs[row] = timeMs;
      this.speed[row] = 0;
      if (!skipped) this.stamp(row, x, z, timeMs);
      return;
    }
    const dtMs = timeMs - this.prevMs[row]!;
    if (dtMs < MIN_SAMPLE_MS) return;
    const dx = x - this.prevX[row]!;
    const dz = z - this.prevZ[row]!;
    const distance = Math.hypot(dx, dz);
    if (distance <= MAX_JUMP_M && distance / (dtMs / 1000) <= MAX_SPEED_MPS) {
      const instant = distance / (dtMs / 1000);
      this.speed[row] = this.speed[row]! + (instant - this.speed[row]!) * SPEED_SMOOTHING;
      if (this.speed[row]! >= SEEN_MOVING_MPS) this.seenMoving[row] = 1;
      if (this.speed[row]! >= CRASH_FAST_MPS && this.onRacingSurface(x, z, PATH_SURFACE_CELLS)) {
        this.lastFastMs[row] = timeMs;
        this.lastFastX[row] = x;
        this.lastFastZ[row] = z;
      }
      if (!skipped) this.rasterize(row, this.prevX[row]!, this.prevZ[row]!, x, z, this.prevMs[row]!, timeMs, distance, instant);
    } else {
      this.speed[row] = 0;
      this.lastFastMs[row] = Number.NEGATIVE_INFINITY;
      this.seenMoving[row] = 0;
      this.stopped[row] = 0;
      if (!skipped) this.stamp(row, x, z, timeMs);
    }
    this.prevX[row] = x;
    this.prevZ[row] = z;
    this.prevMs[row] = timeMs;
    if (this.moved[row] === 0) {
      const mx = x - this.firstX[row]!;
      const mz = z - this.firstZ[row]!;
      if (mx * mx + mz * mz >= MOVED_M * MOVED_M) this.moved[row] = 1;
    }
  }

  private stampFraction(x: unknown, z: unknown, fraction: number | null, skipped: boolean): void {
    if (skipped || !finite(x) || !finite(z) || fraction === null || !(fraction >= 0 && fraction <= 1)) return;
    this.fractions.set(cellKey(Math.floor(x / CELL_M), Math.floor(z / CELL_M)), fraction);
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
    return null;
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
      this.headingFromX = x;
      this.headingFromZ = z;
      return;
    }
    const nx = dx / distance;
    const nz = dz / distance;
    const hx = this.headingX === 0 && this.headingZ === 0 ? nx : this.headingX * (1 - HEADING_SMOOTHING) + nx * HEADING_SMOOTHING;
    const hz = this.headingX === 0 && this.headingZ === 0 ? nz : this.headingZ * (1 - HEADING_SMOOTHING) + nz * HEADING_SMOOTHING;
    const norm = Math.hypot(hx, hz) || 1;
    this.headingX = hx / norm;
    this.headingZ = hz / norm;
    this.headingFromX = x;
    this.headingFromZ = z;
  }

  private compute(input: AcEvoGapInputs, count: number): AcEvoGapReading {
    const { playerRow, xs, zs, timeMs } = input;
    const playerX = xs[playerRow] as number;
    const playerZ = zs[playerRow] as number;
    if (!finite(playerX) || !finite(playerZ) || (!this.stationaryCallouts && this.moved[playerRow] === 0)) return EMPTY;
    const aheadRows: number[] = [];
    const aheadGaps: number[] = [];
    let behindRow = -1;
    let behindGap = Number.POSITIVE_INFINITY;
    const traffic: LiveTrafficHazard[] = [];
    let carsCloseAhead = 0;
    const playerSpeed = this.speed[playerRow]!;
    const hasHeading = this.headingX !== 0 || this.headingZ !== 0;
    for (let row = 0; row < count; row += 1) {
      if (row === playerRow || this.moved[row] === 0 || input.skip(row)) continue;
      const x = xs[row];
      const z = zs[row];
      if (!finite(x) || !finite(z)) continue;
      const ix = Math.floor(x / CELL_M);
      const iz = Math.floor(z / CELL_M);
      if (this.onTrack[row] === 0 && this.onFieldPath(row, ix, iz)) this.onTrack[row] = 1;
      const toCar = this.latestPass(playerX, playerZ, row, timeMs);
      const toPlayer = this.latestPass(x, z, playerRow, timeMs);
      const ahead = toCar < 0 ? Number.POSITIVE_INFINITY : timeMs - toCar;
      const behind = toPlayer < 0 ? Number.POSITIVE_INFINITY : timeMs - toPlayer;
      const racing = this.onTrack[row] === 1 && this.onRacingSurface(x, z, STOP_SURFACE_CELLS);
      if (ahead <= MAX_GAP_MS && ahead <= behind) {
        insertNearest(aheadRows, aheadGaps, row, Math.max(ahead / 1000, MIN_GAP_S));
        if (racing && ahead <= HEAVY_TRAFFIC_GAP_MS) carsCloseAhead += 1;
      }
      else if (behind <= MAX_GAP_MS && behind < behindGap) {
        behindGap = behind;
        behindRow = row;
      }
      if (hasHeading && racing) this.classifyTraffic(traffic, row, x - playerX, z - playerZ, playerSpeed, input);
    }
    this.trackIncidents(input, count);
    traffic.sort((a, b) => a.distanceM - b.distanceM);
    if (traffic.length > MAX_TRAFFIC) traffic.length = MAX_TRAFFIC;
    return {
      ahead: aheadRows.map((row, index) => ({ carId: carIdOf(input, row), gapS: aheadGaps[index]! })),
      behind: behindRow < 0 ? null : { carId: carIdOf(input, behindRow), gapS: Math.max(behindGap / 1000, MIN_GAP_S) },
      traffic,
      incidents: this.snapshotIncidents(),
      riskyCarIds: this.riskySnapshot,
      carsCloseAhead,
    };
  }

  private snapshotIncidents(): readonly AcEvoIncident[] {
    const signature = this.incidents.map((incident) => `${incident.id}/${incident.kind}/${incident.rows.length}/${incident.fraction}`).join(",");
    if (signature === this.incidentSignature) return this.incidentSnapshot;
    this.incidentSignature = signature;
    this.incidentSnapshot = this.incidents.map((incident) => ({
      id: incident.id,
      kind: incident.kind,
      carCount: incident.rows.length,
      fraction: incident.fraction,
      startedAtMs: incident.startedAtMs,
    }));
    return this.incidentSnapshot;
  }

  private trackIncidents(input: AcEvoGapInputs, count: number): void {
    const { playerRow, xs, zs, timeMs } = input;
    for (let row = 0; row < count; row += 1) {
      if (this.stopped[row] === 1 && this.speed[row]! > RESUME_MPS) this.stopped[row] = 0;
    }
    for (const incident of this.incidents) {
      incident.rows = incident.rows.filter((row) => this.stopped[row] === 1);
      if (incident.fraction === null && incident.rows.length > 0) incident.fraction = this.fractionNear(xs[incident.rows[0]!] as number, zs[incident.rows[0]!] as number);
    }
    this.incidents = this.incidents.filter((incident) => incident.rows.length > 0 && timeMs - incident.startedAtMs <= INCIDENT_MAX_MS);
    for (let row = 0; row < count; row += 1) {
      if (row === playerRow || this.stopped[row] === 1 || this.moved[row] === 0 || input.skip(row)) continue;
      if (this.speed[row]! >= CRASH_STOP_MPS || timeMs - this.lastFastMs[row]! > CRASH_WINDOW_MS) continue;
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

  incidentCountOf(carId: string): number {
    return this.incidentCounts.get(carId) ?? 0;
  }

  private countInvolvement(incident: IncidentState, carId: string): void {
    if (incident.involved.has(carId)) return;
    incident.involved.add(carId);
    const count = (this.incidentCounts.get(carId) ?? 0) + 1;
    this.incidentCounts.set(carId, count);
    if (count === RISKY_INCIDENT_COUNT) this.riskySnapshot = [...this.riskySnapshot, carId];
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
    const created: IncidentState = { id: `incident-${this.incidentCounter}`, kind: "crash", rows: [row], involved: new Set(), fraction: this.fractionNear(x, z), startedAtMs: timeMs };
    this.countInvolvement(created, carId);
    this.incidents.push(created);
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

  private classifyTraffic(
    traffic: LiveTrafficHazard[],
    row: number,
    dx: number,
    dz: number,
    playerSpeed: number,
    input: AcEvoGapInputs,
  ): void {
    const forward = dx * this.headingX + dz * this.headingZ;
    if (forward <= 0) return;
    const lateral = Math.abs(dx * this.headingZ - dz * this.headingX);
    const distance = Math.hypot(dx, dz);
    if (distance > TRAFFIC_RANGE_M || lateral > TRAFFIC_LATERAL_M) return;
    const speed = this.speed[row]!;
    let kind: LiveTrafficHazard["kind"] | null = null;
    if (speed < STOPPED_MPS && this.seenMoving[row] === 1) kind = "stopped";
    else if (playerSpeed > SLOW_PLAYER_MIN_MPS && playerSpeed - speed >= SLOW_DELTA_MPS && speed < SLOW_RATIO * playerSpeed) kind = "slow";
    if (kind) traffic.push({ carId: carIdOf(input, row), distanceM: distance, speedMps: speed, kind });
  }

  private latestPass(x: number, z: number, row: number, timeMs: number): number {
    const ix = Math.floor(x / CELL_M);
    const iz = Math.floor(z / CELL_M);
    let best = -1;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dz = -1; dz <= 1; dz += 1) {
        const pass = this.cells.get(cellKey(ix + dx, iz + dz))?.[row] ?? -1;
        if (pass < 0 || pass > timeMs) continue;
        const distance = Math.hypot(x - (ix + dx + 0.5) * CELL_M, z - (iz + dz + 0.5) * CELL_M);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = pass;
        }
      }
    }
    return best;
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
