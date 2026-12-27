import { useMemo } from "react";
import type { ReplaySession, SpectateSegment, SpectateSnapshot } from "@raceiq/lap-replay-contracts";
import { sharedReadings, sharedWindows, type LapReadings } from "./readings";

/** Both laps' readings on the section windows every section widget shares. */
export function useLapAnalytics(pair: ReplaySession, segments: readonly SpectateSegment[]): { windows: ReturnType<typeof sharedWindows>; a: LapReadings; b: LapReadings | null } {
  const windows = useMemo(() => sharedWindows(pair.a.trackLengthM ?? pair.comparison.traces?.distance.at(-1) ?? pair.a.distance, segments), [pair, segments]);
  const a = useMemo(() => sharedReadings(pair.a, windows, pair.gameId), [pair.a, windows, pair.gameId]);
  const b = useMemo(() => pair.b ? sharedReadings(pair.b, windows, pair.gameId) : null, [pair.b, windows, pair.gameId]);
  return { windows, a, b };
}

/** Each lap's replay progress and circuit distance at the cursor; lap B follows lap A while it has no sample of its own. */
export function cursorDistances(snapshot: SpectateSnapshot, a: { origin: number }, b: { origin: number } | null) {
  const cursorA = snapshot.a?.distance ?? null, cursorB = snapshot.b?.distance ?? cursorA;
  return {
    cursor: cursorA,
    distanceA: cursorA === null ? null : cursorA + a.origin,
    distanceB: !b || cursorB === null ? null : cursorB + b.origin,
  };
}
