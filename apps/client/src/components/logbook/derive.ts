import type { LogbookLap, LogbookVisit } from "@raceiq/shared/racing/laps/logbook";

interface BestVisit {
  visit: LogbookVisit;
  lap: LogbookLap;
  /** Seconds gained on the best of earlier visits; `null` when no earlier visit has a valid lap. */
  gain: number | null;
}

export interface LogbookGroup {
  id: string;
  /** Newest first. */
  visits: LogbookVisit[];
  lapCount: number;
  drivenSeconds: number;
}

/** A car left standing on track records one endless lap, which would outrank every car really driven. */
const LONGEST_DRIVEN_LAP_SECONDS = 3600;

interface PaceSeries {
  /** Lap times in driving order, oldest first. */
  times: number[];
  /** Index of the first lap of every visit after the first. */
  cuts: number[];
  bestIndex: number | null;
}

interface PaceGeometry {
  points: { x: number; y: number }[];
  cuts: number[];
  best: { x: number; y: number } | null;
}

interface VenueLayout {
  id: string;
  name: string;
  variant: string;
  location: string;
  country: string;
  lengthKm: number;
  cornerCount: number | null;
}

export interface Venue<T extends VenueLayout> {
  name: string;
  location: string;
  country: string;
  layouts: T[];
  /** Longest layout that is not a reverse one. */
  main: T;
}

export function newestFirst(visits: readonly LogbookVisit[]): LogbookVisit[] {
  return visits.toSorted((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.sessionId - a.sessionId);
}

export function bestLap(laps: readonly LogbookLap[]): LogbookLap | null {
  let best: LogbookLap | null = null;
  for (const lap of laps) if (lap.valid && (!best || lap.time < best.time)) best = lap;
  return best;
}

/** Groups are ordered by time driven, longest first; on equal times the latest visit leads. */
export function groupVisits(visits: readonly LogbookVisit[], key: "trackId" | "carId"): LogbookGroup[] {
  const groups = new Map<string, LogbookGroup>();
  for (const visit of newestFirst(visits)) {
    const group = groups.get(visit[key]) ?? { id: visit[key], visits: [], lapCount: 0, drivenSeconds: 0 };
    group.visits.push(visit);
    group.lapCount += visit.laps.length;
    for (const { time } of visit.laps) if (time <= LONGEST_DRIVEN_LAP_SECONDS) group.drivenSeconds += time;
    groups.set(visit[key], group);
  }
  return [...groups.values()].sort((a, b) => b.drivenSeconds - a.drivenSeconds);
}

/** `visits` must be newest first. On equal times the earliest visit holds the record. */
export function bestVisit(visits: readonly LogbookVisit[], trackId: string, carId: string): BestVisit | null {
  let best: BestVisit | null = null;
  let earlierBest: number | null = null;
  for (const visit of visits.toReversed()) {
    if (visit.trackId !== trackId || visit.carId !== carId) continue;
    const lap = bestLap(visit.laps);
    if (!lap || (earlierBest !== null && lap.time >= earlierBest)) continue;
    best = { visit, lap, gain: earlierBest === null ? null : earlierBest - lap.time };
    earlierBest = lap.time;
  }
  return best;
}

export function drivenIds(visits: readonly LogbookVisit[], key: "trackId" | "carId"): string[] {
  return [...new Set(visits.map((visit) => visit[key]))];
}

/** Laps x track length; `null` when any track's length is unknown. */
export function distanceKm(visits: readonly LogbookVisit[], lengthKmOf: (trackId: string) => number | undefined): number | null {
  let total = 0;
  for (const visit of visits) {
    const lengthKm = lengthKmOf(visit.trackId);
    if (!lengthKm) return null;
    total += visit.laps.length * lengthKm;
  }
  return total;
}

/** Whole local calendar days between a visit and now. */
export function daysAgo(createdAt: string, now: Date): number {
  const date = new Date(createdAt);
  const visitDay = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return Math.max(0, Math.round((today - visitDay) / 86_400_000));
}

/** `visits` must be newest first. */
export function paceSeries(visits: readonly LogbookVisit[]): PaceSeries {
  const times: number[] = [];
  const cuts: number[] = [];
  let bestIndex: number | null = null;
  for (const visit of visits.toReversed()) {
    if (times.length > 0) cuts.push(times.length);
    for (const lap of visit.laps) {
      if (lap.valid && (bestIndex === null || lap.time < times[bestIndex])) bestIndex = times.length;
      times.push(lap.time);
    }
  }
  return { times, cuts, bestIndex };
}

/** Faster laps sit lower. A single lap, or laps of one identical time, stay centred. */
export function paceGeometry({ times, cuts, bestIndex }: PaceSeries, width: number, height: number): PaceGeometry {
  let fastest = Infinity;
  let slowest = -Infinity;
  for (const time of times) {
    fastest = Math.min(fastest, time);
    slowest = Math.max(slowest, time);
  }
  const x = (index: number) => (times.length === 1 ? width / 2 : 6 + (index / (times.length - 1)) * (width - 12));
  const y = (time: number) => (slowest === fastest ? height / 2 : 8 + (1 - (time - fastest) / (slowest - fastest)) * (height - 16));
  const points = times.map((time, index) => ({ x: x(index), y: y(time) }));
  return { points, cuts: cuts.map((cut) => x(cut - 0.5)), best: bestIndex === null ? null : points[bestIndex] };
}

function mainLayout<T extends VenueLayout>(layouts: T[]): T {
  const forward = layouts.filter((layout) => !/Reverse/.test(layout.variant));
  return (forward.length > 0 ? forward : layouts).reduce((longest, layout) => (layout.lengthKm > longest.lengthKm ? layout : longest));
}

export function groupVenues<T extends VenueLayout>(tracks: readonly T[]): Venue<T>[] {
  const byName = new Map<string, T[]>();
  for (const track of tracks) {
    const layouts = byName.get(track.name);
    if (layouts) layouts.push(track);
    else byName.set(track.name, [track]);
  }
  return [...byName]
    .map(([name, layouts]) => ({ name, location: layouts[0].location, country: layouts[0].country, layouts, main: mainLayout(layouts) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function undrivenVenues<T extends VenueLayout>(venues: readonly Venue<T>[], visits: readonly LogbookVisit[]): Venue<T>[] {
  const driven = new Set(drivenIds(visits, "trackId"));
  return venues.filter((venue) => !venue.layouts.some((layout) => driven.has(layout.id)));
}

/** Three venues nearest in log length plus 0.35 x corners per km. Needs length and mapped corners on both sides. */
export function similarVenues<T extends VenueLayout>(track: T, venues: readonly Venue<T>[]): Venue<T>[] {
  if (!track.cornerCount || track.lengthKm <= 0) return [];
  const density = track.cornerCount / track.lengthKm;
  return venues
    .flatMap((venue) => {
      const { cornerCount, lengthKm } = venue.main;
      if (!cornerCount || lengthKm <= 0) return [];
      return [{ venue, distance: Math.abs(Math.log(lengthKm / track.lengthKm)) + Math.abs(cornerCount / lengthKm - density) * 0.35 }];
    })
    .sort((a, b) => a.distance - b.distance)
    .slice(0, 3)
    .map(({ venue }) => venue);
}

export function matchesSearch(query: string, ...fields: (string | undefined)[]): boolean {
  return fields.join(" ").toLowerCase().includes(query.trim().toLowerCase());
}
