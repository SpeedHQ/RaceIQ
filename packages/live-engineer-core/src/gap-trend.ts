import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";
import {
  GAP_TREND_JUMP_S,
  GAP_TREND_MIN_SPAN_MS,
  GAP_TREND_STABLE_S_PER_S,
  GAP_TREND_WINDOW_MS,
  type GapTrendDirection,
  type LiveGapTrendCarAhead,
  type LiveGapTrendData,
  type LiveGapTrendNeighbour,
  type LiveFastestLap,
  type LiveRiskyCar,
  type LiveTrackedCar,
  riskLevelFor,
  type LiveTrackIncident,
  type LiveTrafficHazard,
} from "@raceiq/shared/telemetry/live/gap-trend";
import type { NamedSegment } from "@raceiq/shared/racing/tracks/named-segments";
import type { Point } from "@raceiq/shared/racing/tracks/geometry/types";
import { toVehicleOffset } from "@raceiq/shared/telemetry/world-frame";
import { TrackCutCounter } from "./track-cut";
import { TrackCorridorIndex } from "./track-corridor";
import { AcEvoGapDeriver, type AcEvoGapReading } from "./ac-evo-gap-source";
import { AcEvoLapTimer } from "./ac-evo-lap-timer";
import { validBestLap, fastestLapOf, lapSeconds, paceOf, type LapPaceRow } from "./lap-pace";
import { createTimedRaceClock, stepTimedRaceClock } from "./race-events/detectors/timed-race-clock";
import { isPitStatus } from "./race-events/status";

const SAMPLE_SPACING_MS = 250;
interface TrendLimits { windowMs: number; minSpanMs: number; stableSPerS: number; minRangeS: number }
const TELEMETRY_LIMITS: TrendLimits = { windowMs: GAP_TREND_WINDOW_MS, minSpanMs: GAP_TREND_MIN_SPAN_MS, stableSPerS: GAP_TREND_STABLE_S_PER_S, minRangeS: 0 };
/** The board shows tenths, so a constant gap between two of them can still step once. */
const SCREEN_LIMITS: TrendLimits = { windowMs: 60_000, minSpanMs: 30_000, stableSPerS: 0.004, minRangeS: 0.15 };
const MAX_GAP_S = 1800;
const MAX_CARS = 64;
const MAX_CARS_AHEAD = 3;
const NO_CARS: readonly LiveGapTrendCarAhead[] = [];
const NO_INCIDENTS: readonly LiveTrackIncident[] = [];
const NO_RISKY: readonly LiveRiskyCar[] = [];
const NO_TRAFFIC: readonly LiveTrafficHazard[] = [];
const CAR_IDS: readonly string[] = Array.from({ length: MAX_CARS }, (_, index) => String(index));
const LMU_TRAFFIC_RANGE_M = 400;
const LMU_TRAFFIC_LATERAL_M = 30;
const LMU_TRAFFIC_STOPPED_MPS = 3;
const LMU_TRAFFIC_SLOW_MIN_MPS = 20;
const LMU_TRAFFIC_SLOW_DELTA_MPS = 15;
const LMU_TRAFFIC_SLOW_RATIO = 0.6;
const LMU_TRAFFIC_MAX = 3;
const LMU_SIDE_SHARE = 1 / 3;
const LMU_NEIGHBOUR_TOLERANCE_S = 0.75;
const LMU_NEIGHBOUR_KEEP_S = 0.2;

interface LmuTrafficInputs {
  player: number;
  cars: readonly unknown[];
  xs: readonly unknown[];
  zs: readonly unknown[];
  speeds: readonly unknown[];
  inPits: readonly unknown[] | undefined;
  laterals: readonly unknown[] | undefined;
  edges: readonly unknown[] | undefined;
  playerX: number;
  playerZ: number;
  playerSpeed: number;
}

const lmuTrafficArrays = (
  cars: readonly unknown[] | undefined, xs: readonly unknown[] | undefined,
  zs: readonly unknown[] | undefined, speeds: readonly unknown[] | undefined,
): readonly [readonly unknown[], readonly unknown[], readonly unknown[], readonly unknown[]] | undefined => {
  if (!cars || !xs || !zs || !speeds || cars.length === 0) return undefined;
  const lengthsMatch = xs.length === cars.length && zs.length === cars.length && speeds.length === cars.length;
  return lengthsMatch ? [cars, xs, zs, speeds] : undefined;
};

// LMU's path lateral is positive to the right of the direction of travel.
const lmuTrackSide = (lateral: unknown, edge: unknown): LiveTrafficHazard["side"] => {
  if (!finite(lateral) || !finite(edge) || edge === 0) return null;
  const share = lateral / Math.abs(edge);
  return share < -LMU_SIDE_SHARE ? "left" : share > LMU_SIDE_SHARE ? "right" : "centre";
};

const lmuTrafficHazard = (car: number, distanceM: number, speedMps: number, playerSpeed: number, side: LiveTrafficHazard["side"]): LiveTrafficHazard | undefined => {
  if (distanceM > LMU_TRAFFIC_RANGE_M) return undefined;
  const stopped = speedMps < LMU_TRAFFIC_STOPPED_MPS;
  const slow = playerSpeed > LMU_TRAFFIC_SLOW_MIN_MPS &&
    playerSpeed - speedMps >= LMU_TRAFFIC_SLOW_DELTA_MPS &&
    speedMps < LMU_TRAFFIC_SLOW_RATIO * playerSpeed;
  if (!stopped && !slow) return undefined;
  return {
    carId: String(car), distanceM, speedMps, kind: stopped ? "stopped" : "slow",
    side, blocking: null, coverage: null, clearSide: null,
  };
};

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** F1 25 sends this for every online driver who hides their name. */
const HIDDEN_DRIVER_NAME = "Player";

function labelOf(value: unknown): string | null {
  if (typeof value === "string") return value.trim() || null;
  return finite(value) ? String(value) : null;
}
const carIdOf = (index: number): string => CAR_IDS[index] ?? String(index);

type Source = "none" | "relative-gap" | "neighbour-ms" | "gap-to-ahead" | "ac-evo-derived" | "lmu-native";

/** A gap read from the in-game standings board, to a tenth of a second. */
interface ScreenGap { carId: string; gapS: number }
export interface ScreenGaps { ahead: ScreenGap | null; behind: ScreenGap | null }

class SideWindow {
  private readonly capacity: number;
  private readonly times: Float64Array;
  private readonly gaps: Float64Array;
  private head = 0;
  private count = 0;
  private carId: string | null = null;
  private lastGap = 0;
  private slope: number | null = null;

  private readonly limits: TrendLimits;

  constructor(limits: TrendLimits) {
    this.limits = limits;
    this.capacity = Math.ceil(limits.windowMs / SAMPLE_SPACING_MS) + 8;
    this.times = new Float64Array(this.capacity);
    this.gaps = new Float64Array(this.capacity);
  }

  clear(): void {
    this.count = 0;
    this.head = 0;
    this.slope = null;
    this.carId = null;
  }

  update(carId: string | null, gap: number, timeMs: number, blocked: boolean, referenceLapS: number | null): LiveGapTrendNeighbour | null {
    if (!finite(gap) || gap < 0 || gap > MAX_GAP_S) {
      this.clear();
      return null;
    }
    if (blocked) {
      this.clear();
      return { carId, gapS: gap, direction: null, closingSPerLap: null, closingSPerS: null, pace: null };
    }
    if (this.count > 0 && (carId !== this.carId || Math.abs(gap - this.lastGap) > GAP_TREND_JUMP_S || timeMs < this.lastTime())) this.clear();
    this.carId = carId;
    this.lastGap = gap;
    this.push(gap, timeMs);
    const direction = this.direction();
    const closing = direction === null || this.slope === null || referenceLapS === null ? null : -this.slope * referenceLapS;
    const closingPerS = direction === null || this.slope === null ? null : -this.slope;
    return { carId, gapS: gap, direction, closingSPerLap: closing, closingSPerS: closingPerS, pace: null };
  }

  private lastTime(): number {
    return this.times[(this.head + this.count - 1) % this.capacity]!;
  }

  private push(gap: number, timeMs: number): void {
    if (this.count > 0 && timeMs - this.lastTime() < SAMPLE_SPACING_MS) return;
    while (this.count > 0 && this.times[this.head]! < timeMs - this.limits.windowMs) {
      this.head = (this.head + 1) % this.capacity;
      this.count -= 1;
    }
    if (this.count === this.capacity) {
      this.head = (this.head + 1) % this.capacity;
      this.count -= 1;
    }
    const slot = (this.head + this.count) % this.capacity;
    this.times[slot] = timeMs;
    this.gaps[slot] = gap;
    this.count += 1;
    this.slope = this.fit();
  }

  private fit(): number | null {
    if (this.count < 2) return null;
    const origin = this.times[this.head]!;
    if (this.lastTime() - origin < this.limits.minSpanMs) return null;
    let sumT = 0;
    let sumG = 0;
    let sumTT = 0;
    let sumTG = 0;
    let smallest = Infinity;
    let largest = -Infinity;
    for (let offset = 0; offset < this.count; offset += 1) {
      const slot = (this.head + offset) % this.capacity;
      const t = (this.times[slot]! - origin) / 1000;
      const g = this.gaps[slot]!;
      sumT += t;
      sumG += g;
      sumTT += t * t;
      sumTG += t * g;
      if (g < smallest) smallest = g;
      if (g > largest) largest = g;
    }
    if (largest - smallest < this.limits.minRangeS) return 0;
    const denominator = this.count * sumTT - sumT * sumT;
    return denominator > 0 ? (this.count * sumTG - sumT * sumG) / denominator : null;
  }

  private direction(): GapTrendDirection | null {
    const slope = this.slope;
    if (slope === null) return null;
    if (Math.abs(slope) < this.limits.stableSPerS) return "stable";
    return slope < 0 ? "closing" : "opening";
  }
}

const MAX_CLOCK_CORRECTION_MS = 1000;

export class GapTrendTracker {
  private readonly ahead = new SideWindow(TELEMETRY_LIMITS);
  private readonly behind = new SideWindow(TELEMETRY_LIMITS);
  private readonly screenAhead = new SideWindow(SCREEN_LIMITS);
  private readonly screenBehind = new SideWindow(SCREEN_LIMITS);
  private readonly acEvoGaps = new AcEvoGapDeriver();
  private readonly acEvoLaps = new AcEvoLapTimer();
  private raceClock = createTimedRaceClock();
  private readonly validBestLaps = new Map<string, number>();
  private readonly acEvoKeys: string[] = [];
  private readonly paceRows = new Map<string, LapPaceRow>();
  private readonly paceRowPool = new Map<string, LapPaceRow>();
  private acEvoPlayerKey: string | null = null;
  private clockShiftMs = 0;
  private acEvoNumbers: readonly unknown[] | undefined;
  private acEvoConnected: readonly unknown[] | undefined;
  private aheadPaceId: string | null = null;
  private behindPaceId: string | null = null;
  private readonly slots = new Map<string, number>();
  private slotIds: readonly string[] | null = null;
  private source: Source = "none";
  private streamKey = "";
  private lastTimeMs = Number.NEGATIVE_INFINITY;
  private aheadId: string | null = null;
  private aheadGap = Number.NaN;
  private aheadBlocked = false;
  private behindId: string | null = null;
  private behindGap = Number.NaN;
  private behindBlocked = false;
  private carsAhead: readonly LiveGapTrendCarAhead[] = NO_CARS;
  private trafficAhead: readonly LiveTrafficHazard[] = NO_TRAFFIC;
  private carsCloseAhead = 0;
  private incidents: readonly LiveTrackIncident[] = NO_INCIDENTS;
  private riskyCars: readonly LiveRiskyCar[] = NO_RISKY;
  private lmuAheadId: string | null = null;
  private lmuBehindId: string | null = null;
  private mappedFrom: readonly unknown[] | null = null;
  private trackCorners: readonly LabelledCorner[] | null = null;
  private readonly lmuCuts = new TrackCutCounter();
  private lmuTrackLimitsKnown = false;
  private lmuPlayerX = Number.NaN;
  private lmuPlayerZ = Number.NaN;
  private lmuHeading: { x: number; z: number } | null = null;

  setStationaryCallouts(enabled: boolean): void {
    this.acEvoGaps.setStationaryCallouts(enabled);
  }

  setTrackCorridor(corridor: { leftEdge: readonly Point[]; rightEdge: readonly Point[] } | null): void {
    this.acEvoGaps.setTrackCorridor(corridor && TrackCorridorIndex.build(corridor.leftEdge, corridor.rightEdge));
  }

  setTrackSegments(segments: readonly NamedSegment[] | null): void {
    this.trackCorners = segments && labelCorners(segments);
    this.acEvoGaps.setTrackSegments(segments);
    this.mappedFrom = null;
  }

  reset(): void {
    this.mappedFrom = null;
    this.incidents = NO_INCIDENTS;
    this.riskyCars = NO_RISKY;
    this.acEvoGaps.reset();
    this.acEvoLaps.reset();
    this.raceClock = createTimedRaceClock();
    this.validBestLaps.clear();
    this.acEvoKeys.length = 0;
    this.paceRows.clear();
    this.paceRowPool.clear();
    this.acEvoPlayerKey = null;
    this.ahead.clear();
    this.behind.clear();
    this.screenAhead.clear();
    this.screenBehind.clear();
    this.lastTimeMs = Number.NEGATIVE_INFINITY;
    this.clockShiftMs = 0;
    this.lmuCuts.reset();
    this.lmuTrackLimitsKnown = false;
    this.lmuPlayerX = Number.NaN;
    this.lmuPlayerZ = Number.NaN;
    this.lmuHeading = null;
  }

  /** Windows corrects its clock by some milliseconds now and then. Only a longer step back is a new session. */
  private steadyTime(timeMs: number): number {
    const stepBackMs = this.lastTimeMs - (timeMs + this.clockShiftMs);
    if (stepBackMs > MAX_CLOCK_CORRECTION_MS) this.reset();
    else if (stepBackMs > 0) this.clockShiftMs += stepBackMs;
    this.lastTimeMs = timeMs + this.clockShiftMs;
    return this.lastTimeMs;
  }

  feed(frame: LiveResolvedSemanticFrame, frameTimeMs: number): LiveGapTrendData | null {
    const key = `${frame.simulator}/${frame.sessionId ?? "none"}/${frame.streamId}`;
    if (key !== this.streamKey) {
      this.reset();
      this.streamKey = key;
      this.slotIds = null;
    }
    this.syncSlots(frame.ids, frame.simulator);
    if (this.source === "none") return null;
    if (!finite(frameTimeMs)) return null;
    const sessionTimeMs = this.steadyTime(frameTimeMs);
    this.clearReading();
    const playerPit = isPitStatus(this.fresh(frame, "race.pit-status")) || isPitStatus(this.fresh(frame, "race.on-pit-road"));
    if (this.source === "relative-gap") this.readRelativeGap(frame);
    else if (this.source === "ac-evo-derived") this.readAcEvoDerived(frame, sessionTimeMs);
    else if (this.source === "neighbour-ms") this.readNeighbourMs(frame);
    else if (this.source === "lmu-native") this.readLmuNative(frame, sessionTimeMs);
    else this.readGapToAhead(frame);
    if (this.source !== "ac-evo-derived" && this.source !== "lmu-native" && this.hasAcEvoPositionInputs()) this.carsCloseAhead = this.acEvoReading(frame, sessionTimeMs)?.carsCloseAhead ?? 0;
    const lastLap = this.fresh(frame, "timing.last-lap");
    const referenceLapS = finite(lastLap) && lastLap > 0 ? lastLap : null;
    const ahead = this.ahead.update(this.aheadId, this.aheadGap, sessionTimeMs, playerPit || this.aheadBlocked, referenceLapS);
    const behind = this.behind.update(this.behindId, this.behindGap, sessionTimeMs, playerPit || this.behindBlocked, referenceLapS);
    const book = this.paceBook(frame);
    const rivalOf = (id: string | null): Pick<LiveGapTrendNeighbour, "pace" | "driverName"> => {
      const row = id === null ? undefined : book?.rows.get(id);
      return { pace: book && id !== null ? paceOf(row, book.player) : null, driverName: row?.name === HIDDEN_DRIVER_NAME ? null : row?.name ?? null };
    };
    return {
      version: 1,
      state: ahead || behind ? "live" : "waiting",
      ahead: ahead && { ...ahead, ...rivalOf(this.aheadId ?? this.aheadPaceId) },
      behind: behind && { ...behind, ...rivalOf(this.behindId ?? this.behindPaceId) },
      carsAhead: ahead ? this.carsAhead : NO_CARS,
      trafficAhead: this.trafficAhead,
      carsCloseAhead: this.carsCloseAhead,
      incidents: this.incidents,
      riskyCars: this.riskyCars,
      riskTracked: this.source === "ac-evo-derived" || (this.source === "lmu-native" && this.lmuTrackLimitsKnown),
      playerPace: book ? paceOf(book.player ?? undefined, book.player, true) : null,
      fastestLap: book ? book.fastestLap : null,
    };
  }

  /** For games without a telemetry gap source; null while the board shows no gap. */
  feedScreen(screen: ScreenGaps | null, frameTimeMs: number, lastLapS: number): LiveGapTrendData | null {
    if (!finite(frameTimeMs)) return null;
    const sessionTimeMs = this.steadyTime(frameTimeMs);
    const referenceLapS = lapSeconds(lastLapS);
    const trendOf = (window: SideWindow, gap: ScreenGap | null | undefined): LiveGapTrendNeighbour | null =>
      window.update(gap?.carId ?? null, gap?.gapS ?? Number.NaN, sessionTimeMs, false, referenceLapS);
    const ahead = trendOf(this.screenAhead, screen?.ahead);
    const behind = trendOf(this.screenBehind, screen?.behind);
    if (!ahead && !behind) return null;
    return {
      version: 1, state: "live", ahead, behind,
      carsAhead: NO_CARS, trafficAhead: NO_TRAFFIC, carsCloseAhead: 0, incidents: NO_INCIDENTS, riskyCars: NO_RISKY, riskTracked: false,
      playerPace: null, fastestLap: null,
    };
  }

  private paceBook(frame: LiveResolvedSemanticFrame): { rows: Map<string, LapPaceRow>; player: LapPaceRow | null; fastestLap: LiveFastestLap | null } | null {
    const rows = this.source === "ac-evo-derived" ? this.derivedPaceRows(frame) : this.nativePaceRows(frame);
    const playerValue = this.fresh(frame, "identity.player-car-index");
    const playerKey = this.source === "ac-evo-derived" ? this.acEvoPlayerKey : finite(playerValue) ? carIdOf(playerValue) : null;
    const nativeLast = lapSeconds(this.fresh(frame, "timing.last-lap"));
    const nativeBest = lapSeconds(this.fresh(frame, "timing.best-lap"));
    const row = playerKey === null ? undefined : rows.get(playerKey);
    let othersTimed = false;
    for (const other of rows.values()) {
      if (other.carId !== playerKey && (other.lastLapS !== null || other.bestLapS !== null)) {
        othersTimed = true;
        break;
      }
    }
    if (!row && nativeLast === null && nativeBest === null) return othersTimed ? { rows, player: null, fastestLap: fastestLapOf(rows.values(), null, null) } : null;
    const player = this.pooledRow(playerKey ?? "player");
    const playerClassFromRow = row?.classId ?? null;
    const playerNameFromRow = row?.name ?? null;
    const rowLast = row?.lastLapS ?? null;
    const rowBest = row?.bestLapS ?? null;
    const rowSource = row?.source;
    player.lastLapS = nativeLast ?? rowLast;
    player.bestLapS = nativeBest ?? rowBest;
    player.classId = playerClassFromRow;
    player.name = playerNameFromRow;
    player.source = nativeLast !== null || nativeBest !== null || this.source !== "ac-evo-derived" ? "native" : (rowSource ?? "derived");
    rows.set(player.carId, player);
    const playerClass = this.fresh(frame, "identity.player-car-class-id");
    const playerClassId = typeof playerClass === "string" && playerClass.trim() !== "" ? playerClass : player.classId;
    if (!othersTimed && nativeLast === null && nativeBest === null) return null;
    return { rows, player, fastestLap: othersTimed ? fastestLapOf(rows.values(), player, playerClassId) : null };
  }

  private pooledRow(carId: string): LapPaceRow {
    let row = this.paceRowPool.get(carId);
    if (!row) {
      row = { carId, lastLapS: null, bestLapS: null, classId: null, name: null, source: "native" };
      this.paceRowPool.set(carId, row);
    }
    return row;
  }

  private nativePaceRows(frame: LiveResolvedSemanticFrame): Map<string, LapPaceRow> {
    const rows = this.paceRows;
    rows.clear();
    const keys = this.array(frame, "race.competitor.car-index");
    const lasts = this.array(frame, "timing.competitor.last-lap-time");
    const bests = this.array(frame, "timing.competitor.best-lap-time");
    const count = keys?.length ?? lasts?.length ?? bests?.length ?? 0;
    const aligned = (list: readonly unknown[] | undefined): readonly unknown[] | undefined => list?.length === count ? list : undefined;
    const lastList = aligned(lasts);
    const bestList = aligned(bests);
    const validList = aligned(this.array(frame, "timing.competitor.last-lap-valid"));
    const classList = aligned(this.array(frame, "race.competitor.car-class-id"));
    const nameList = aligned(this.array(frame, "race.competitor.driver-name"));
    for (let i = 0; i < count; i += 1) {
      const key = keys ? keys[i] : i;
      if (!finite(key)) continue;
      const carId = carIdOf(key);
      const last = lapSeconds(lastList?.[i]);
      const best = validBestLap(lapSeconds(bestList?.[i]), last, validList?.[i], this.validBestLaps.get(carId) ?? null);
      if (best !== null) this.validBestLaps.set(carId, best);
      const row = this.pooledRow(carId);
      row.lastLapS = last;
      row.bestLapS = best;
      row.classId = labelOf(classList?.[i]);
      row.name = labelOf(nameList?.[i]);
      row.source = "native";
      rows.set(carId, row);
    }
    return rows;
  }

  /** Every other car that RaceIQ follows from its positions, because the game does not report these values. */
  trackedCars(): LiveTrackedCar[] {
    return this.acEvoKeys.flatMap((carId, row) => {
      if (carId === this.acEvoPlayerKey || this.acEvoConnected?.[row] === false) return [];
      const lap = this.acEvoLaps.lapOf(carId);
      return [{
        carId,
        number: labelOf(this.acEvoNumbers?.[row]),
        gapS: this.acEvoGaps.signedGapOf(carId),
        lastLapS: lap?.lastLapS ?? null,
        bestLapS: lap?.bestLapS ?? null,
        incidents: this.acEvoGaps.incidentCountOf(carId),
        trackCuts: this.acEvoGaps.trackCutCountOf(carId),
      }];
    });
  }

  private derivedPaceRows(frame: LiveResolvedSemanticFrame): Map<string, LapPaceRow> {
    const rows = this.paceRows;
    rows.clear();
    const names = this.array(frame, "race.competitor.driver-name");
    for (let index = 0; index < this.acEvoKeys.length; index += 1) {
      const carId = this.acEvoKeys[index]!;
      const lap = this.acEvoLaps.lapOf(carId);
      const row = this.pooledRow(carId);
      row.lastLapS = lap?.lastLapS ?? null;
      row.bestLapS = lap?.bestLapS ?? null;
      row.classId = null;
      row.name = labelOf(names?.[index]);
      row.source = "derived";
      rows.set(carId, row);
    }
    return rows;
  }

  private clearReading(): void {
    this.aheadId = null;
    this.aheadGap = Number.NaN;
    this.aheadBlocked = false;
    this.aheadPaceId = null;
    this.behindPaceId = null;
    this.behindId = null;
    this.behindGap = Number.NaN;
    this.behindBlocked = false;
    this.carsAhead = NO_CARS;
    this.trafficAhead = NO_TRAFFIC;
    this.carsCloseAhead = 0;
  }

  private syncSlots(ids: readonly string[], simulator: string): void {
    const cached = this.slotIds;
    if (cached === ids) return;
    if (cached !== null && cached.length === ids.length && ids.every((id, index) => cached[index] === id)) {
      this.slotIds = ids;
      return;
    }
    this.slotIds = ids;
    this.slots.clear();
    for (let index = 0; index < ids.length; index += 1) this.slots.set(ids[index]!, index);
    this.source = this.detectSource(simulator);
  }

  private detectSource(simulator: string): Source {
    const has = (id: string): boolean => this.slots.has(id);
    if (simulator === "lmu" && (has("timing.gap.car-ahead") || has("timing.gap.car-behind"))) return "lmu-native";
    if (simulator === "ac-evo" && this.hasAcEvoPositionInputs()) return "ac-evo-derived";
    if (has("timing.competitor.relative-gap")) return "relative-gap";
    if (has("timing.gap-ahead-ms") || has("timing.gap-behind-ms")) return "neighbour-ms";
    if (has("race.competitor.position") && has("timing.competitor.gap-to-ahead")) return "gap-to-ahead";
    return "none";
  }

  private fresh(frame: LiveResolvedSemanticFrame, id: string): unknown {
    const index = this.slots.get(id);
    const value = index === undefined ? undefined : frame.values[index];
    return value?.state === "ok" && value.freshness === "fresh" ? value.value : undefined;
  }

  private array(frame: LiveResolvedSemanticFrame, id: string): readonly unknown[] | undefined {
    const value = this.fresh(frame, id);
    return Array.isArray(value) ? value : undefined;
  }

  private readRelativeGap(frame: LiveResolvedSemanticFrame): void {
    const gaps = this.array(frame, "timing.competitor.relative-gap");
    if (!gaps) return;
    const paceCars = this.array(frame, "race.competitor.is-pace-car");
    const pits = this.array(frame, "race.competitor.pit-status");
    // Gap rows are CarIdx; pit status is compact and aligned to competitor car indexes.
    const carIndexes = this.array(frame, "race.competitor.car-index");
    const inPit = (carIdx: number): boolean => isPitStatus(pits?.[carIndexes?.indexOf(carIdx) ?? -1]);
    let aheadRow = -1;
    let behindRow = -1;
    const cars: LiveGapTrendCarAhead[] = [];
    for (let row = 0; row < gaps.length; row += 1) {
      const gap = gaps[row];
      if (!finite(gap) || gap === 0 || paceCars?.[row] === true) continue;
      if (gap < 0) {
        if (!inPit(row)) insertCarAhead(cars, carIdOf(row), -gap);
        if (aheadRow < 0 || gap > (gaps[aheadRow] as number)) aheadRow = row;
      } else if (behindRow < 0 || gap < (gaps[behindRow] as number)) behindRow = row;
    }
    this.carsAhead = cars.length > 0 ? cars : NO_CARS;
    if (aheadRow >= 0) {
      this.aheadId = carIdOf(aheadRow);
      this.aheadGap = -(gaps[aheadRow] as number);
      this.aheadBlocked = inPit(aheadRow);
    }
    if (behindRow >= 0) {
      this.behindId = carIdOf(behindRow);
      this.behindGap = gaps[behindRow] as number;
      this.behindBlocked = inPit(behindRow);
    }
  }

  private hasAcEvoPositionInputs(): boolean {
    return ["motion.competitor.position-x", "motion.competitor.position-z", "identity.player-car-index"]
      .every((id) => this.slots.has(id));
  }

  private acEvoReading(frame: LiveResolvedSemanticFrame, sessionTimeMs: number): AcEvoGapReading | undefined {
    const xs = this.array(frame, "motion.competitor.position-x");
    const zs = this.array(frame, "motion.competitor.position-z");
    const player = this.fresh(frame, "identity.player-car-index");
    if (!xs || !zs || !finite(player)) return;
    const indexes = this.array(frame, "race.competitor.car-index");
    const rowCount = Math.min(xs.length, zs.length);
    if (indexes && indexes.length !== rowCount) return;
    const playerRow = indexes ? indexes.indexOf(player) : player;
    if (!Number.isInteger(playerRow) || playerRow < 0 || playerRow >= rowCount) return;
    const connected = this.array(frame, "race.competitor.connected");
    const paceCars = this.array(frame, "race.competitor.is-pace-car");
    const pits = this.array(frame, "race.competitor.pit-status");
    const playerPit = isPitStatus(this.fresh(frame, "race.pit-status")) || isPitStatus(this.fresh(frame, "race.on-pit-road"));
    const lapFraction = this.fresh(frame, "timing.lap-fraction");
    const skip = (row: number): boolean => row === playerRow ? playerPit : connected?.[row] === false || paceCars?.[row] === true || isPitStatus(pits?.[row]);
    if (this.source === "ac-evo-derived") {
      this.acEvoKeys.length = rowCount;
      for (let row = 0; row < rowCount; row += 1) this.acEvoKeys[row] = carIdOf(finite(indexes?.[row]) ? indexes?.[row] as number : row);
      this.acEvoPlayerKey = this.acEvoKeys[playerRow] ?? null;
      this.acEvoNumbers = this.array(frame, "race.competitor.car-number");
      this.acEvoConnected = connected;
      this.acEvoLaps.update({ keys: this.acEvoKeys, stableKeys: Boolean(indexes), playerRow, xs, zs, timeMs: sessionTimeMs, playerLapFraction: finite(lapFraction) ? lapFraction : null, skip });
    }
    return this.acEvoGaps.update({
      playerRow,
      carIndexes: indexes ?? null,
      xs,
      zs,
      skip,
      timeMs: sessionTimeMs,
      playerLapFraction: finite(lapFraction) ? lapFraction : null,
      raceTimeUp: this.raceClock.expired,
    });
  }

  private describeRiskyCars(
    frame: LiveResolvedSemanticFrame, carIds: readonly string[], countsOf: (carId: string) => { incidentCount: number; trackCutCount: number },
  ): readonly LiveRiskyCar[] {
    const indexes = this.array(frame, "race.competitor.car-index");
    const names = this.array(frame, "race.competitor.driver-name");
    const numbers = this.array(frame, "race.competitor.car-number");
    return carIds.flatMap((carId) => {
      const row = indexes ? indexes.indexOf(Number(carId)) : Number(carId);
      const { incidentCount, trackCutCount } = countsOf(carId);
      const level = riskLevelFor({ incidentCount, trackCutCount });
      if (level === "clean") return [];
      return [{ carId, level, incidentCount, trackCutCount, driverName: labelOf(names?.[row]), carNumber: labelOf(numbers?.[row]) }];
    });
  }

  private readAcEvoDerived(frame: LiveResolvedSemanticFrame, sessionTimeMs: number): void {
    stepTimedRaceClock(this.raceClock, { ok: <T,>(id: string) => this.fresh(frame, id) as T | undefined });
    const reading = this.acEvoReading(frame, sessionTimeMs);
    if (!reading) return;
    this.carsCloseAhead = reading.carsCloseAhead;
    if (reading.incidents !== this.mappedFrom) {
      this.mappedFrom = reading.incidents;
      this.incidents = reading.incidents.length === 0 ? NO_INCIDENTS : reading.incidents.map((incident) => ({
      id: incident.id,
      kind: incident.kind,
      carCount: incident.carCount,
      ...cornerLocationAt(this.trackCorners, incident.fraction),
      lapFraction: incident.fraction,
      distanceM: incident.distanceM,
      startedAtMs: incident.startedAtMs,
      onTrack: incident.onTrack,
      side: incident.side,
      coverage: incident.coverage,
      clearSide: incident.clearSide,
      }));
    }
    this.trafficAhead = reading.traffic.length > 0 ? reading.traffic : NO_TRAFFIC;
    this.riskyCars = reading.riskyCarIds.length === 0 ? NO_RISKY : this.describeRiskyCars(frame, reading.riskyCarIds, (carId) => ({
      incidentCount: this.acEvoGaps.incidentCountOf(carId), trackCutCount: this.acEvoGaps.trackCutCountOf(carId),
    }));
    const nearest = reading.ahead[0];
    if (nearest) {
      this.aheadId = nearest.carId;
      this.aheadGap = nearest.gapS;
      this.carsAhead = reading.ahead;
    }
    if (reading.behind) {
      this.behindId = reading.behind.carId;
      this.behindGap = reading.behind.gapS;
    }
  }

  private readLmuTrackCuts(frame: LiveResolvedSemanticFrame, timeMs: number): void {
    const cars = this.array(frame, "race.competitor.car-index");
    const laterals = this.array(frame, "motion.competitor.path-lateral");
    const edges = this.array(frame, "motion.competitor.track-edge");
    const speeds = this.array(frame, "motion.competitor.speed");
    const pits = this.array(frame, "race.competitor.in-pits");
    const player = this.fresh(frame, "identity.player-car-index");
    if (!cars || ![laterals, edges, speeds, pits].every((column) => column?.length === cars.length)) return;
    const risky: string[] = [];
    for (let row = 0; row < cars.length; row += 1) {
      const car = cars[row];
      const lateral = laterals![row];
      const edge = edges![row];
      const speedMps = speeds![row];
      if (!finite(car) || car === player || !finite(lateral) || !finite(edge) || !finite(speedMps)) continue;
      this.lmuTrackLimitsKnown = true;
      const carId = carIdOf(car);
      this.lmuCuts.observe(carId, { beyondM: Math.abs(lateral) - Math.abs(edge), speedMps, eligible: pits![row] === false, timeMs });
      if (this.lmuCuts.countOf(carId) > 0) risky.push(carId);
    }
    this.riskyCars = risky.length === 0 ? NO_RISKY : this.describeRiskyCars(frame, risky, (carId) => ({ incidentCount: 0, trackCutCount: this.lmuCuts.countOf(carId) }));
  }

  /** LMU reports neighbour gaps without a car: they equal the difference in estimated lap time between the two cars. */
  private lmuCarAtGap(frame: LiveResolvedSemanticFrame, gapS: number, current: string | null): string | null {
    const cars = this.array(frame, "race.competitor.car-index");
    const times = this.array(frame, "timing.competitor.estimated-time");
    const pits = this.array(frame, "race.competitor.in-pits");
    const player = this.fresh(frame, "identity.player-car-index");
    if (!cars || times?.length !== cars.length || pits?.length !== cars.length || !finite(player)) return null;
    const playerTime = times[cars.indexOf(player)];
    if (!finite(playerTime)) return null;
    const lap = [this.fresh(frame, "timing.last-lap"), this.fresh(frame, "timing.best-lap")].find((value): value is number => finite(value) && value > 0);
    let nearest: string | null = null;
    let nearestError = LMU_NEIGHBOUR_TOLERANCE_S;
    let currentError = Number.POSITIVE_INFINITY;
    for (let row = 0; row < cars.length; row += 1) {
      const car = cars[row];
      const time = times[row];
      if (!finite(car) || car === player || !finite(time) || pits[row] !== false) continue;
      const delta = playerTime - time - gapS;
      const error = Math.min(Math.abs(delta), lap === undefined ? Number.POSITIVE_INFINITY : Math.abs(Math.abs(delta) - lap));
      const carId = carIdOf(car);
      if (carId === current) currentError = error;
      if (error < nearestError) {
        nearest = carId;
        nearestError = error;
      }
    }
    return currentError <= nearestError + LMU_NEIGHBOUR_KEEP_S && currentError <= LMU_NEIGHBOUR_TOLERANCE_S ? current : nearest;
  }

  private readLmuNative(frame: LiveResolvedSemanticFrame, timeMs: number): void {
    this.readLmuTrackCuts(frame, timeMs);
    const ahead = this.fresh(frame, "timing.gap.car-ahead");
    const behind = this.fresh(frame, "timing.gap.car-behind");
    // LMU signs the gap to the car ahead negative; 0 means no car.
    if (finite(ahead) && ahead !== 0) {
      this.aheadGap = Math.abs(ahead);
      this.lmuAheadId = this.lmuCarAtGap(frame, -this.aheadGap, this.lmuAheadId);
      this.aheadId = this.lmuAheadId;
      this.carsAhead = [{ carId: this.aheadId, gapS: this.aheadGap }];
    }
    if (finite(behind) && behind > 0) {
      this.behindGap = behind;
      this.lmuBehindId = this.lmuCarAtGap(frame, behind, this.lmuBehindId);
      this.behindId = this.lmuBehindId;
    }
    this.readLmuTraffic(frame);
    const cars = this.array(frame, "race.competitor.car-index");
    const positions = this.array(frame, "race.competitor.position");
    const player = this.fresh(frame, "identity.player-car-index");
    if (!cars || !positions || !finite(player) || cars.length !== positions.length) return;
    const position = positions[cars.indexOf(player)];
    if (!finite(position)) return;
    const aheadRow = uniqueRow(positions, position - 1);
    const behindRow = uniqueRow(positions, position + 1);
    if (aheadRow >= 0 && finite(cars[aheadRow])) this.aheadPaceId = carIdOf(cars[aheadRow] as number);
    if (behindRow >= 0 && finite(cars[behindRow])) this.behindPaceId = carIdOf(cars[behindRow] as number);
  }

  private lmuTrafficInputs(frame: LiveResolvedSemanticFrame): LmuTrafficInputs | undefined {
    const player = this.fresh(frame, "identity.player-car-index");
    const arrays = lmuTrafficArrays(
      this.array(frame, "race.competitor.car-index"),
      this.array(frame, "motion.competitor.position-x"),
      this.array(frame, "motion.competitor.position-z"),
      this.array(frame, "motion.competitor.speed"),
    );
    if (!finite(player) || !arrays) return undefined;
    const playerX = this.fresh(frame, "motion.position-x");
    const playerZ = this.fresh(frame, "motion.position-z");
    const playerSpeed = this.fresh(frame, "motion.speed");
    if (!finite(playerX) || !finite(playerZ) || !finite(playerSpeed)) return undefined;
    const [cars, xs, zs, speeds] = arrays;
    const pits = this.array(frame, "race.competitor.in-pits");
    const inPits = pits?.length === cars.length ? pits : undefined;
    const lateralColumn = this.array(frame, "motion.competitor.path-lateral");
    const edgeColumn = this.array(frame, "motion.competitor.track-edge");
    const laterals = lateralColumn?.length === cars.length ? lateralColumn : undefined;
    const edges = edgeColumn?.length === cars.length ? edgeColumn : undefined;
    return { player, cars, xs, zs, speeds, inPits, laterals, edges, playerX, playerZ, playerSpeed };
  }

  private lmuHeadingFromMovement(playerX: number, playerZ: number): { x: number; z: number } | undefined {
    if (!finite(this.lmuPlayerX) || !finite(this.lmuPlayerZ)) return undefined;
    const dx = playerX - this.lmuPlayerX;
    const dz = playerZ - this.lmuPlayerZ;
    const distance = Math.hypot(dx, dz);
    return distance >= 0.5 && distance <= 150 ? { x: dx / distance, z: dz / distance } : undefined;
  }

  private updateLmuHeading(frame: LiveResolvedSemanticFrame, playerX: number, playerZ: number): { x: number; z: number } | null {
    const yaw = this.fresh(frame, "motion.yaw");
    if (finite(yaw)) {
      this.lmuHeading = { x: Math.sin(yaw), z: Math.cos(yaw) };
      return this.lmuHeading;
    }
    this.lmuHeading = this.lmuHeadingFromMovement(playerX, playerZ) ?? this.lmuHeading;
    this.lmuPlayerX = playerX;
    this.lmuPlayerZ = playerZ;
    return this.lmuHeading;
  }

  private lmuTrafficRow(
    row: number, inputs: LmuTrafficInputs, heading: { x: number; z: number }, closeRange: number,
  ): { hazard?: LiveTrafficHazard; close: boolean } {
    const car = inputs.cars[row];
    if (!finite(car) || car === inputs.player || inputs.inPits?.[row] === true) return { close: false };
    const x = inputs.xs[row];
    const z = inputs.zs[row];
    const speed = inputs.speeds[row];
    if (!finite(x) || !finite(z) || !finite(speed)) return { close: false };
    const offset = toVehicleOffset(x - inputs.playerX, z - inputs.playerZ, heading);
    if (offset.forwardM <= 0 || Math.abs(offset.rightM) > LMU_TRAFFIC_LATERAL_M) return { close: false };
    return { close: offset.forwardM <= closeRange, hazard: lmuTrafficHazard(car, offset.forwardM, speed, inputs.playerSpeed, lmuTrackSide(inputs.laterals?.[row], inputs.edges?.[row])) };
  }

  private readLmuTraffic(frame: LiveResolvedSemanticFrame): void {
    const inputs = this.lmuTrafficInputs(frame);
    if (!inputs) return;
    const heading = this.updateLmuHeading(frame, inputs.playerX, inputs.playerZ);
    if (!heading) return;
    const hazards: LiveTrafficHazard[] = [];
    let carsCloseAhead = 0;
    const closeRange = Math.max(20, inputs.playerSpeed * 2);
    for (let row = 0; row < inputs.cars.length; row += 1) {
      const { hazard, close } = this.lmuTrafficRow(row, inputs, heading, closeRange);
      if (close) carsCloseAhead += 1;
      if (hazard) hazards.push(hazard);
    }
    hazards.sort((left, right) => left.distanceM - right.distanceM);
    this.trafficAhead = hazards.length > 0 ? hazards.slice(0, LMU_TRAFFIC_MAX) : NO_TRAFFIC;
    this.carsCloseAhead = carsCloseAhead;
  }

  private readNeighbourMs(frame: LiveResolvedSemanticFrame): void {
    const ahead = this.fresh(frame, "timing.gap-ahead-ms");
    const behind = this.fresh(frame, "timing.gap-behind-ms");
    if (finite(ahead)) this.aheadGap = ahead / 1000;
    if (finite(behind)) this.behindGap = behind / 1000;
    const cars = this.array(frame, "race.competitor.car-index");
    const positions = this.array(frame, "race.competitor.position");
    const player = this.fresh(frame, "identity.player-car-index");
    if (!cars || !positions || !finite(player)) return;
    const pits = this.array(frame, "race.competitor.pit-status");
    const playerRow = cars.indexOf(player);
    const position = playerRow < 0 ? undefined : positions[playerRow];
    if (!finite(position)) return;
    const aheadRow = uniqueRow(positions, position - 1);
    const behindRow = uniqueRow(positions, position + 1);
    if (aheadRow >= 0 && finite(cars[aheadRow])) {
      this.aheadId = carIdOf(cars[aheadRow] as number);
      this.aheadBlocked = isPitStatus(pits?.[aheadRow]);
      if (!this.aheadBlocked && finite(this.aheadGap) && this.aheadGap > 0) this.carsAhead = [{ carId: this.aheadId, gapS: this.aheadGap }];
    }
    if (behindRow >= 0 && finite(cars[behindRow])) {
      this.behindId = carIdOf(cars[behindRow] as number);
      this.behindBlocked = isPitStatus(pits?.[behindRow]);
    }
  }

  private readGapToAhead(frame: LiveResolvedSemanticFrame): void {
    const positions = this.array(frame, "race.competitor.position");
    const gaps = this.array(frame, "timing.competitor.gap-to-ahead");
    const racePosition = this.fresh(frame, "race.race-position");
    if (!positions || !gaps || !finite(racePosition) || racePosition < 1) return;
    const playerRow = uniqueRow(positions, racePosition);
    if (playerRow < 0) return;
    const pits = this.array(frame, "race.competitor.pit-status");
    const aheadRow = racePosition > 1 ? uniqueRow(positions, racePosition - 1) : -1;
    const behindRow = uniqueRow(positions, racePosition + 1);
    const aheadGap = gaps[playerRow];
    this.carsAhead = cumulativeCarsAhead(positions, gaps, pits, playerRow, racePosition);
    if (aheadRow >= 0 && finite(aheadGap)) {
      this.aheadId = carIdOf(aheadRow);
      this.aheadGap = aheadGap;
      this.aheadBlocked = isPitStatus(pits?.[aheadRow]);
    }
    const behindGap = behindRow >= 0 ? gaps[behindRow] : undefined;
    if (behindRow >= 0 && finite(behindGap)) {
      this.behindId = carIdOf(behindRow);
      this.behindGap = behindGap;
      this.behindBlocked = isPitStatus(pits?.[behindRow]);
    }
  }
}

const GENERATED_CORNER_NAME = /^(?:turn|t)\s*(\d+)$/i;

interface LabelledCorner {
  startFrac: number;
  endFrac: number;
  label: string;
}

function cornerLabel(segment: NamedSegment, lapOrderNumber: number): string {
  const name = segment.name.trim();
  const generated = GENERATED_CORNER_NAME.exec(name);
  if (name !== "" && !generated) return name;
  return `turn ${segment.number ?? generated?.[1] ?? lapOrderNumber}`;
}

function labelCorners(segments: readonly NamedSegment[]): LabelledCorner[] {
  return segments
    .filter((segment) => segment.type === "corner")
    .sort((a, b) => a.startFrac - b.startFrac)
    .map((segment, index) => ({ startFrac: segment.startFrac, endFrac: segment.endFrac, label: cornerLabel(segment, index + 1) }));
}

function cornerLocationAt(corners: readonly LabelledCorner[] | null, fraction: number | null): { cornerLabel: string | null; afterCorner: boolean } {
  if (!corners || fraction === null) return { cornerLabel: null, afterCorner: false };
  let previous: LabelledCorner | undefined;
  let previousDistance = Number.POSITIVE_INFINITY;
  for (const corner of corners) {
    const inside = corner.startFrac <= corner.endFrac
      ? fraction >= corner.startFrac && fraction < corner.endFrac
      : fraction >= corner.startFrac || fraction < corner.endFrac;
    if (inside) return { cornerLabel: corner.label, afterCorner: false };
    const distance = (((fraction - corner.endFrac) % 1) + 1) % 1;
    if (distance < previousDistance) { previous = corner; previousDistance = distance; }
  }
  // Only the corner the straight leads out of; naming an earlier one would put the crash in the wrong place.
  return previous ? { cornerLabel: previous.label, afterCorner: true } : { cornerLabel: null, afterCorner: false };
}

function insertCarAhead(cars: LiveGapTrendCarAhead[], carId: string, gapS: number): void {
  if (!(gapS > 0)) return;
  let index = cars.length;
  while (index > 0 && cars[index - 1]!.gapS > gapS) index -= 1;
  if (index >= MAX_CARS_AHEAD) return;
  cars.splice(index, 0, { carId, gapS });
  if (cars.length > MAX_CARS_AHEAD) cars.pop();
}

function cumulativeCarsAhead(
  positions: readonly unknown[],
  gaps: readonly unknown[],
  pits: readonly unknown[] | undefined,
  playerRow: number,
  racePosition: number,
): readonly LiveGapTrendCarAhead[] {
  const cars: LiveGapTrendCarAhead[] = [];
  let cumulative = 0;
  let row = playerRow;
  for (let position = racePosition - 1; position >= 1 && cars.length < MAX_CARS_AHEAD; position -= 1) {
    const step = gaps[row];
    const next = uniqueRow(positions, position);
    if (!finite(step) || step < 0 || next < 0) break;
    cumulative += step;
    if (cumulative > MAX_GAP_S) break;
    if (cumulative > 0 && !isPitStatus(pits?.[next])) cars.push({ carId: carIdOf(next), gapS: cumulative });
    row = next;
  }
  return cars.length > 0 ? cars : NO_CARS;
}

function uniqueRow(positions: readonly unknown[], position: number): number {
  let found = -1;
  for (let row = 0; row < positions.length; row += 1) {
    if (positions[row] !== position) continue;
    if (found >= 0) return -1;
    found = row;
  }
  return found;
}
