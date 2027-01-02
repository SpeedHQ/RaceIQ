import { isDrivenPaceLap, type LapClassification } from "@raceiq/shared/racing/lap-classification";
import type { NamedSegment } from "@raceiq/shared/racing/tracks/named-segments";
import type { LapReferenceTrace } from "./sector-tracker";
import type { CompletedLapSections } from "./segment-tracker";
import { appendWithCap, interpolateMonotonic } from "./tracker-math";

const RECENT_LAPS = 5;
const MIN_COMPARABLE_LAPS = 2;
const MAX_CLOSEST_OPTIONS = 4;
const DEFAULT_SECTOR_COUNT = 3;
const LAP_END_FRACTION = 1 - 1e-9;

export function sampleStandardDeviation(values: readonly number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const squares = values.reduce((sum, value) => sum + (value - mean) ** 2, 0);
  return Math.sqrt(squares / (values.length - 1));
}

/** Lower-case words without accents or punctuation, so spoken and written names compare equal. */
export function normaliseLabel(text: string): string {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function letterPairs(text: string): Map<string, number> {
  const pairs = new Map<string, number>();
  for (let index = 0; index < text.length - 1; index++) {
    const pair = text.slice(index, index + 2);
    pairs.set(pair, (pairs.get(pair) ?? 0) + 1);
  }
  return pairs;
}

function similarity(a: string, b: string): number {
  const first = letterPairs(a);
  const second = letterPairs(b);
  let shared = 0;
  for (const [pair, count] of first) shared += Math.min(count, second.get(pair) ?? 0);
  return (2 * shared) / Math.max(1, a.length + b.length - 2);
}

/** The labels most like the query, best first; equally similar labels keep their order. */
function closestLabels(query: string, labels: readonly string[], limit = MAX_CLOSEST_OPTIONS): string[] {
  const wanted = normaliseLabel(query);
  return labels
    .map((label) => ({ label, score: similarity(wanted, normaliseLabel(label)) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ label }) => label);
}

/** Labels that contain every word of the query; an exact label wins over partial ones. */
export function matchLabels<T>(query: string, items: readonly T[], labelsOf: (item: T) => readonly string[]): T[] {
  const wanted = normaliseLabel(query);
  if (!wanted) return [];
  const exact = items.filter((item) => labelsOf(item).some((label) => normaliseLabel(label) === wanted));
  if (exact.length > 0) return exact;
  const words = wanted.split(" ");
  return items.filter((item) => labelsOf(item).some((label) => {
    const labelWords = normaliseLabel(label).split(" ");
    return words.every((word) => labelWords.includes(word));
  }));
}

export interface LapSection {
  kind: "corner" | "straight" | "sector";
  /** Unique on this track. */
  label: string;
  /** Position in the lap's segment times, or in its sector times for a sector. */
  index: number;
  /** Null for sectors, which only have times. */
  segment: NamedSegment | null;
}

type SectionLookup =
  | { status: "ok"; section: LapSection }
  | { status: "unavailable"; reason: string }
  | { status: "ambiguous"; options: string[] };

export interface LapSectionTimes {
  lapTimeS: number;
  segmentTimes: readonly (number | null)[];
  sectorTimes: readonly (number | null)[];
}

interface SegmentHistoryLap extends LapSectionTimes {
  lap: number;
  isValid: boolean;
}

export interface SectionLapReport {
  /** Native lap counter of the lap's own packets, as the segment tracker sees it. */
  lap: number;
  lapTimeS: number;
  isValid: boolean;
  invalidReason?: string | null;
  isPartial?: boolean;
  classification: LapClassification | null;
  sectors: readonly number[] | null;
}

export interface SectionLoss {
  section: LapSection;
  lapsMeasured: number;
  lastS: number;
  averageS: number;
  referenceS: number;
  /** Positive when the recent laps are slower than the reference. */
  lossS: number;
  /** Sample standard deviation of the recent laps. */
  spreadS: number;
}

function segmentLabels(segments: readonly NamedSegment[]): string[] {
  const names = segments.map((segment) => segment.name.trim() || (segment.number === undefined ? segment.type : `Turn ${segment.number}`));
  const isRepeated = (label: string, labels: readonly string[]): boolean => labels.filter((other) => normaliseLabel(other) === normaliseLabel(label)).length > 1;
  const numbered = names.map((name, index) => {
    const number = segments[index]!.number;
    return isRepeated(name, names) && number !== undefined ? `${name} (turn ${number})` : name;
  });
  return numbered.map((label, index) => isRepeated(label, numbered) ? `${label} (${Math.round(segments[index]!.startFrac * 100)}% of the lap)` : label);
}

/** Section times of any lap trace, such as a stored all-time best. */
export function sectionTimesFromTrace(trace: LapReferenceTrace, segments: readonly NamedSegment[], trackLengthM: number): (number | null)[] {
  const timeAt = (fraction: number): number | null =>
    fraction >= LAP_END_FRACTION ? trace.lapTimeS : interpolateMonotonic(trace.timesS, trace.distancesM, fraction * trackLengthM);
  return segments.map(({ startFrac, endFrac }) => {
    const start = timeAt(startFrac);
    const end = timeAt(endFrac);
    if (start === null || end === null) return null;
    return startFrac > endFrac ? trace.lapTimeS - start + end : end - start;
  });
}

/** Section times of confirmed laps: the last five clean ones and the session best. */
export class SegmentLapHistory {
  private segments: readonly NamedSegment[] = [];
  private segmentSections: readonly LapSection[] = [];
  private recent: SegmentHistoryLap[] = [];
  private best: SegmentHistoryLap | null = null;
  private report: SectionLapReport | null = null;
  private observed: CompletedLapSections | null = null;

  reset(segments: readonly NamedSegment[]): void {
    this.segments = segments;
    const labels = segmentLabels(segments);
    this.segmentSections = segments.map((segment, index) => ({ kind: segment.type, label: labels[index]!, index, segment }));
    this.recent = [];
    this.best = null;
    this.report = null;
    this.observed = null;
  }

  get laps(): readonly SegmentHistoryLap[] {
    return this.recent;
  }

  get sessionBest(): SegmentHistoryLap | null {
    return this.best;
  }

  get sections(): readonly LapSection[] {
    return [...this.segmentSections, ...this.sectorSections()];
  }

  /** Latest section times of the segment tracker; unconfirmed ones stay pending. */
  observe(completed: CompletedLapSections | null): void {
    if (completed === this.observed) return;
    this.observed = completed;
    this.commitMatched();
  }

  /** The lap detector confirmed a lap, before or after the tracker rolled it over. */
  onLapReport(report: SectionLapReport): void {
    // A trace with holes never gets section times, but the lap's sector times are still good.
    if (this.report) this.commit(this.report, []);
    this.report = report;
    if (this.segments.length === 0) {
      this.commit(report, []);
      this.report = null;
      return;
    }
    this.commitMatched();
  }

  private commitMatched(): void {
    const { report, observed } = this;
    if (!report || !observed?.confirmed || observed.lap !== report.lap) return;
    this.report = null;
    this.commit(report, observed.segmentTimes);
  }

  private commit(report: SectionLapReport, segmentTimes: readonly (number | null)[]): void {
    if (report.isPartial || !isDrivenPaceLap(report) || !(report.lapTimeS > 0)) return;
    const lap: SegmentHistoryLap = {
      lap: report.lap,
      isValid: report.isValid,
      lapTimeS: report.lapTimeS,
      segmentTimes,
      sectorTimes: (report.sectors ?? []).map((time) => time > 0 ? time : null),
    };
    appendWithCap(this.recent, lap, RECENT_LAPS);
    if (!this.best || (lap.isValid === this.best.isValid ? lap.lapTimeS < this.best.lapTimeS : lap.isValid)) this.best = lap;
  }

  /** Finds a section by corner name, turn number, sector or `last-corner`. */
  lookup(query: string, lapFraction: number | null): SectionLookup {
    const wanted = normaliseLabel(query);
    if (/^(the )?last corner$/.test(wanted)) return this.lastCorner(lapFraction);
    const sector = /^(?:sector|s) ?(\d+)$/.exec(wanted);
    if (sector) {
      const section = this.sectorSections()[Number(sector[1]) - 1];
      return section ? { status: "ok", section } : this.ask(query);
    }
    const turn = /^(?:turn|corner|t)? ?(\d+)$/.exec(wanted);
    const matches = turn ? this.turnsNumbered(Number(turn[1])) : matchLabels(query, this.segmentSections, ({ label, segment }) => [label, segment!.name]);
    if (matches.length === 1) return { status: "ok", section: matches[0]! };
    return matches.length > 1 ? { status: "ambiguous", options: matches.map(({ label }) => label) } : this.ask(query);
  }

  private turnsNumbered(number: number): LapSection[] {
    return this.segmentSections.filter(({ segment }) => segment!.type === "corner" && (segment!.number === number || segment!.covers?.includes(number) === true));
  }

  private ask(query: string): SectionLookup {
    const options = closestLabels(query, this.sections.map(({ label }) => label));
    return options.length > 0 ? { status: "ambiguous", options } : { status: "unavailable", reason: "This track has no known sections." };
  }

  private lastCorner(lapFraction: number | null): SectionLookup {
    if (lapFraction === null) return { status: "unavailable", reason: "The position on the lap is not known." };
    const corners = this.segmentSections.filter(({ kind }) => kind === "corner");
    let passed: LapSection | null = null;
    let finalCorner: LapSection | null = null;
    for (const corner of corners) {
      const end = corner.segment!.endFrac;
      if (!finalCorner || end > finalCorner.segment!.endFrac) finalCorner = corner;
      if (end <= lapFraction && (!passed || end > passed.segment!.endFrac)) passed = corner;
    }
    const section = passed ?? finalCorner;
    return section ? { status: "ok", section } : { status: "unavailable", reason: "This track has no known corners." };
  }

  private sectorSections(): LapSection[] {
    const count = this.recent.reduce((most, lap) => Math.max(most, lap.sectorTimes.length), 0) || DEFAULT_SECTOR_COUNT;
    return Array.from({ length: count }, (_, index) => ({ kind: "sector", label: `Sector ${index + 1}`, index, segment: null }));
  }

  /** Mean loss of the recent laps in one section, or null with fewer than two comparable laps. */
  lossIn(section: LapSection, reference: LapSectionTimes | null = this.best): SectionLoss | null {
    if (!reference) return null;
    const timeIn = (lap: LapSectionTimes): number | null => (section.kind === "sector" ? lap.sectorTimes : lap.segmentTimes)[section.index] ?? null;
    const referenceS = timeIn(reference);
    const times = this.recent.map(timeIn).filter((time) => time !== null);
    if (referenceS === null || times.length < MIN_COMPARABLE_LAPS) return null;
    const averageS = times.reduce((sum, time) => sum + time, 0) / times.length;
    return {
      section,
      lapsMeasured: times.length,
      lastS: times.at(-1)!,
      averageS,
      referenceS,
      lossS: averageS - referenceS,
      spreadS: sampleStandardDeviation(times),
    };
  }

  /** Biggest losses first. Ranks named sections, or sectors on a track without them. */
  rankLosses(reference: LapSectionTimes | null = this.best): SectionLoss[] {
    const sections = this.segmentSections.length > 0 ? this.segmentSections : this.sectorSections();
    return sections
      .map((section) => this.lossIn(section, reference))
      .filter((loss) => loss !== null)
      .sort((a, b) => b.lossS - a.lossS);
  }
}
