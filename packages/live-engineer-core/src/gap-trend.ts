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
  type LiveRiskyCar,
  type LiveTrackIncident,
  type LiveTrafficHazard,
} from "@raceiq/shared/telemetry/live/gap-trend";
import type { NamedSegment } from "@raceiq/shared/racing/tracks/named-segments";
import type { Point } from "@raceiq/shared/racing/tracks/geometry/types";
import { TrackCorridorIndex } from "./track-corridor";
import { AcEvoGapDeriver, type AcEvoGapReading } from "./ac-evo-gap-source";
import { isPitStatus } from "./race-events/status";

const SAMPLE_SPACING_MS = 250;
const CAPACITY = Math.ceil(GAP_TREND_WINDOW_MS / SAMPLE_SPACING_MS) + 8;
const MAX_GAP_S = 120;
const MAX_CARS = 64;
const MAX_CARS_AHEAD = 3;
const NO_CARS: readonly LiveGapTrendCarAhead[] = [];
const NO_INCIDENTS: readonly LiveTrackIncident[] = [];
const NO_RISKY: readonly LiveRiskyCar[] = [];
const NO_TRAFFIC: readonly LiveTrafficHazard[] = [];
const CAR_IDS: readonly string[] = Array.from({ length: MAX_CARS }, (_, index) => String(index));

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function labelOf(value: unknown): string | null {
  if (typeof value === "string") return value.trim() || null;
  return finite(value) ? String(value) : null;
}
const carIdOf = (index: number): string => CAR_IDS[index] ?? String(index);

type Source = "none" | "relative-gap" | "neighbour-ms" | "gap-to-ahead" | "ac-evo-derived" | "lmu-native";

class SideWindow {
  private readonly times = new Float64Array(CAPACITY);
  private readonly gaps = new Float64Array(CAPACITY);
  private head = 0;
  private count = 0;
  private carId: string | null = null;
  private lastGap = 0;
  private slope: number | null = null;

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
      return { carId, gapS: gap, direction: null, closingSPerLap: null, closingSPerS: null };
    }
    if (this.count > 0 && (carId !== this.carId || Math.abs(gap - this.lastGap) > GAP_TREND_JUMP_S || timeMs < this.lastTime())) this.clear();
    this.carId = carId;
    this.lastGap = gap;
    this.push(gap, timeMs);
    const direction = this.direction();
    const closing = direction === null || this.slope === null || referenceLapS === null ? null : -this.slope * referenceLapS;
    const closingPerS = direction === null || this.slope === null ? null : -this.slope;
    return { carId, gapS: gap, direction, closingSPerLap: closing, closingSPerS: closingPerS };
  }

  private lastTime(): number {
    return this.times[(this.head + this.count - 1) % CAPACITY]!;
  }

  private push(gap: number, timeMs: number): void {
    if (this.count > 0 && timeMs - this.lastTime() < SAMPLE_SPACING_MS) return;
    while (this.count > 0 && this.times[this.head]! < timeMs - GAP_TREND_WINDOW_MS) {
      this.head = (this.head + 1) % CAPACITY;
      this.count -= 1;
    }
    if (this.count === CAPACITY) {
      this.head = (this.head + 1) % CAPACITY;
      this.count -= 1;
    }
    const slot = (this.head + this.count) % CAPACITY;
    this.times[slot] = timeMs;
    this.gaps[slot] = gap;
    this.count += 1;
    this.slope = this.fit();
  }

  private fit(): number | null {
    if (this.count < 2) return null;
    const origin = this.times[this.head]!;
    if (this.lastTime() - origin < GAP_TREND_MIN_SPAN_MS) return null;
    let sumT = 0;
    let sumG = 0;
    let sumTT = 0;
    let sumTG = 0;
    for (let offset = 0; offset < this.count; offset += 1) {
      const slot = (this.head + offset) % CAPACITY;
      const t = (this.times[slot]! - origin) / 1000;
      const g = this.gaps[slot]!;
      sumT += t;
      sumG += g;
      sumTT += t * t;
      sumTG += t * g;
    }
    const denominator = this.count * sumTT - sumT * sumT;
    return denominator > 0 ? (this.count * sumTG - sumT * sumG) / denominator : null;
  }

  private direction(): GapTrendDirection | null {
    const slope = this.slope;
    if (slope === null) return null;
    if (Math.abs(slope) < GAP_TREND_STABLE_S_PER_S) return "stable";
    return slope < 0 ? "closing" : "opening";
  }
}

export class GapTrendTracker {
  private readonly ahead = new SideWindow();
  private readonly behind = new SideWindow();
  private readonly acEvoGaps = new AcEvoGapDeriver();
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
  private mappedFrom: readonly unknown[] | null = null;
  private trackCorners: readonly LabelledCorner[] | null = null;

  setStationaryCallouts(enabled: boolean): void {
    this.acEvoGaps.setStationaryCallouts(enabled);
  }

  setTrackCorridor(corridor: { leftEdge: readonly Point[]; rightEdge: readonly Point[] } | null): void {
    this.acEvoGaps.setTrackCorridor(corridor && TrackCorridorIndex.build(corridor.leftEdge, corridor.rightEdge));
  }

  setTrackSegments(segments: readonly NamedSegment[] | null): void {
    this.trackCorners = segments && labelCorners(segments);
    this.mappedFrom = null;
  }

  reset(): void {
    this.mappedFrom = null;
    this.incidents = NO_INCIDENTS;
    this.riskyCars = NO_RISKY;
    this.acEvoGaps.reset();
    this.ahead.clear();
    this.behind.clear();
    this.lastTimeMs = Number.NEGATIVE_INFINITY;
  }

  feed(frame: LiveResolvedSemanticFrame, sessionTimeMs: number): LiveGapTrendData | null {
    const key = `${frame.simulator}/${frame.sessionId ?? "none"}/${frame.streamId}`;
    if (key !== this.streamKey) {
      this.reset();
      this.streamKey = key;
      this.slotIds = null;
    }
    this.syncSlots(frame.ids, frame.simulator);
    if (this.source === "none") return null;
    if (!finite(sessionTimeMs)) return null;
    if (sessionTimeMs < this.lastTimeMs) this.reset();
    this.lastTimeMs = sessionTimeMs;
    this.clearReading();
    const playerPit = isPitStatus(this.fresh(frame, "race.pit-status")) || isPitStatus(this.fresh(frame, "race.on-pit-road"));
    if (this.source === "relative-gap") this.readRelativeGap(frame);
    else if (this.source === "ac-evo-derived") this.readAcEvoDerived(frame, sessionTimeMs);
    else if (this.source === "neighbour-ms") this.readNeighbourMs(frame);
    else if (this.source === "lmu-native") this.readLmuNative(frame);
    else this.readGapToAhead(frame);
    if (this.source !== "ac-evo-derived" && this.hasAcEvoPositionInputs()) this.carsCloseAhead = this.acEvoReading(frame, sessionTimeMs)?.carsCloseAhead ?? 0;
    const lastLap = this.fresh(frame, "timing.last-lap");
    const referenceLapS = finite(lastLap) && lastLap > 0 ? lastLap : null;
    const ahead = this.ahead.update(this.aheadId, this.aheadGap, sessionTimeMs, playerPit || this.aheadBlocked, referenceLapS);
    const behind = this.behind.update(this.behindId, this.behindGap, sessionTimeMs, playerPit || this.behindBlocked, referenceLapS);
    return { version: 1, state: ahead || behind ? "live" : "waiting", ahead, behind, carsAhead: ahead ? this.carsAhead : NO_CARS, trafficAhead: this.trafficAhead, carsCloseAhead: this.carsCloseAhead, incidents: this.incidents, riskyCars: this.riskyCars };
  }

  private clearReading(): void {
    this.aheadId = null;
    this.aheadGap = Number.NaN;
    this.aheadBlocked = false;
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
    let aheadRow = -1;
    let behindRow = -1;
    const cars: LiveGapTrendCarAhead[] = [];
    for (let row = 0; row < gaps.length; row += 1) {
      const gap = gaps[row];
      if (!finite(gap) || gap === 0 || paceCars?.[row] === true) continue;
      if (gap < 0) {
        if (!isPitStatus(pits?.[row])) insertCarAhead(cars, carIdOf(row), -gap);
        if (aheadRow < 0 || gap > (gaps[aheadRow] as number)) aheadRow = row;
      } else if (behindRow < 0 || gap < (gaps[behindRow] as number)) behindRow = row;
    }
    this.carsAhead = cars.length > 0 ? cars : NO_CARS;
    if (aheadRow >= 0) {
      this.aheadId = carIdOf(aheadRow);
      this.aheadGap = -(gaps[aheadRow] as number);
      this.aheadBlocked = isPitStatus(pits?.[aheadRow]);
    }
    if (behindRow >= 0) {
      this.behindId = carIdOf(behindRow);
      this.behindGap = gaps[behindRow] as number;
      this.behindBlocked = isPitStatus(pits?.[behindRow]);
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
    return this.acEvoGaps.update({
      playerRow,
      carIndexes: indexes ?? null,
      xs,
      zs,
      skip,
      timeMs: sessionTimeMs,
      playerLapFraction: finite(lapFraction) ? lapFraction : null,
    });
  }

  private describeRiskyCars(frame: LiveResolvedSemanticFrame, carIds: readonly string[]): readonly LiveRiskyCar[] {
    const indexes = this.array(frame, "race.competitor.car-index");
    const names = this.array(frame, "race.competitor.driver-name");
    const numbers = this.array(frame, "race.competitor.car-number");
    return carIds.map((carId) => {
      const row = indexes ? indexes.indexOf(Number(carId)) : Number(carId);
      return {
        carId,
        incidentCount: this.acEvoGaps.incidentCountOf(carId),
        trackCutCount: this.acEvoGaps.trackCutCountOf(carId),
        driverName: labelOf(names?.[row]),
        carNumber: labelOf(numbers?.[row]),
      };
    });
  }

  private readAcEvoDerived(frame: LiveResolvedSemanticFrame, sessionTimeMs: number): void {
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
      startedAtMs: incident.startedAtMs,
      onTrack: incident.onTrack,
      side: incident.side,
      coverage: incident.coverage,
      clearSide: incident.clearSide,
      }));
    }
    this.trafficAhead = reading.traffic.length > 0 ? reading.traffic : NO_TRAFFIC;
    this.riskyCars = reading.riskyCarIds.length === 0 ? NO_RISKY : this.describeRiskyCars(frame, reading.riskyCarIds);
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

  private readLmuNative(frame: LiveResolvedSemanticFrame): void {
    const ahead = this.fresh(frame, "timing.gap.car-ahead");
    const behind = this.fresh(frame, "timing.gap.car-behind");
    if (finite(ahead) && ahead > 0) {
      this.aheadGap = ahead;
      this.carsAhead = [{ carId: null, gapS: ahead }];
    }
    if (finite(behind) && behind > 0) this.behindGap = behind;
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
