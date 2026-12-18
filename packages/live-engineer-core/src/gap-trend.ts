import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";
import {
  GAP_TREND_JUMP_S,
  GAP_TREND_MIN_SPAN_MS,
  GAP_TREND_STABLE_S_PER_S,
  GAP_TREND_WINDOW_MS,
  type GapTrendDirection,
  type LiveGapTrendData,
  type LiveGapTrendNeighbour,
} from "@raceiq/shared/telemetry/live/gap-trend";
import { isPitStatus } from "./race-engineer-triggers/status";

const SAMPLE_SPACING_MS = 250;
const CAPACITY = Math.ceil(GAP_TREND_WINDOW_MS / SAMPLE_SPACING_MS) + 8;
const MAX_GAP_S = 120;
const MAX_CARS = 64;
const CAR_IDS: readonly string[] = Array.from({ length: MAX_CARS }, (_, index) => String(index));

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const carIdOf = (index: number): string => CAR_IDS[index] ?? String(index);

type Source = "none" | "relative-gap" | "neighbour-ms" | "gap-to-ahead";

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
      return { carId, gapS: gap, direction: null, closingSPerLap: null };
    }
    if (this.count > 0 && (carId !== this.carId || Math.abs(gap - this.lastGap) > GAP_TREND_JUMP_S || timeMs < this.lastTime())) this.clear();
    this.carId = carId;
    this.lastGap = gap;
    this.push(gap, timeMs);
    const direction = this.direction();
    const closing = direction === null || this.slope === null || referenceLapS === null ? null : -this.slope * referenceLapS;
    return { carId, gapS: gap, direction, closingSPerLap: closing };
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

  reset(): void {
    this.ahead.clear();
    this.behind.clear();
    this.lastTimeMs = Number.NEGATIVE_INFINITY;
  }

  feed(frame: LiveResolvedSemanticFrame, sessionTimeMs: number): LiveGapTrendData | null {
    const key = `${frame.simulator}/${frame.sessionId ?? "none"}/${frame.streamId}`;
    if (key !== this.streamKey) {
      this.reset();
      this.streamKey = key;
    }
    this.syncSlots(frame.ids);
    if (this.source === "none") return null;
    if (!finite(sessionTimeMs)) return null;
    if (sessionTimeMs < this.lastTimeMs) this.reset();
    this.lastTimeMs = sessionTimeMs;
    this.clearReading();
    const playerPit = isPitStatus(this.fresh(frame, "race.pit-status")) || isPitStatus(this.fresh(frame, "race.on-pit-road"));
    if (this.source === "relative-gap") this.readRelativeGap(frame);
    else if (this.source === "neighbour-ms") this.readNeighbourMs(frame);
    else this.readGapToAhead(frame);
    const lastLap = this.fresh(frame, "timing.last-lap");
    const referenceLapS = finite(lastLap) && lastLap > 0 ? lastLap : null;
    const ahead = this.ahead.update(this.aheadId, this.aheadGap, sessionTimeMs, playerPit || this.aheadBlocked, referenceLapS);
    const behind = this.behind.update(this.behindId, this.behindGap, sessionTimeMs, playerPit || this.behindBlocked, referenceLapS);
    return { version: 1, state: ahead || behind ? "live" : "waiting", ahead, behind };
  }

  private clearReading(): void {
    this.aheadId = null;
    this.aheadGap = Number.NaN;
    this.aheadBlocked = false;
    this.behindId = null;
    this.behindGap = Number.NaN;
    this.behindBlocked = false;
  }

  private syncSlots(ids: readonly string[]): void {
    const cached = this.slotIds;
    if (cached === ids) return;
    let same = cached !== null && cached.length === ids.length;
    for (let index = 0; same && index < ids.length; index += 1) same = cached![index] === ids[index];
    this.slotIds = ids;
    if (same) return;
    this.slots.clear();
    for (let index = 0; index < ids.length; index += 1) this.slots.set(ids[index]!, index);
    if (this.slots.has("timing.competitor.relative-gap")) this.source = "relative-gap";
    else if (this.slots.has("timing.gap-ahead-ms") || this.slots.has("timing.gap-behind-ms")) this.source = "neighbour-ms";
    else if (this.slots.has("race.competitor.position") && this.slots.has("timing.competitor.gap-to-ahead")) this.source = "gap-to-ahead";
    else this.source = "none";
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
    for (let row = 0; row < gaps.length; row += 1) {
      const gap = gaps[row];
      if (!finite(gap) || gap === 0 || paceCars?.[row] === true) continue;
      if (gap < 0) {
        if (aheadRow < 0 || gap > (gaps[aheadRow] as number)) aheadRow = row;
      } else if (behindRow < 0 || gap < (gaps[behindRow] as number)) behindRow = row;
    }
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

function uniqueRow(positions: readonly unknown[], position: number): number {
  let found = -1;
  for (let row = 0; row < positions.length; row += 1) {
    if (positions[row] !== position) continue;
    if (found >= 0) return -1;
    found = row;
  }
  return found;
}
