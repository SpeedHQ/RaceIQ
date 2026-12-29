import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { useEffect, useState } from "react";
import { client } from "@/lib/rpc";
import type { CompareSelection } from "./compare-selection";

interface TrackGroup {
  trackId: string;
  trackName: string;
  laps: LapMeta[];
}

async function readTrackName(trackId: string, gameId: GameId | null): Promise<string> {
  try {
    const response = await client.api["track-name"][":trackId"].$get({ param: { trackId: encodeURIComponent(trackId) }, query: { gameId: gameId! } });
    return response.ok ? await response.text() : trackId;
  } catch {
    return trackId;
  }
}

async function groupLapsByTrack(laps: LapMeta[], gameId: GameId | null): Promise<TrackGroup[]> {
  const byTrack = new Map<string, LapMeta[]>();
  for (const lap of laps) {
    const trackId = lap.trackId!;
    const trackLaps = byTrack.get(trackId);
    if (trackLaps) trackLaps.push(lap);
    else byTrack.set(trackId, [lap]);
  }
  const groups = await Promise.all(
    Array.from(byTrack, async ([trackId, trackLaps]) => ({ trackId, trackName: await readTrackName(trackId, gameId), laps: trackLaps })),
  );
  return groups.sort((a, b) => a.trackName.localeCompare(b.trackName));
}

async function readCarNames(laps: LapMeta[], gameId: GameId | null): Promise<Map<string, string>> {
  const carIds = new Set(laps.map((lap) => lap.carId!));
  const names = new Map<string, string>();
  await Promise.all(
    Array.from(carIds, async (carId) => {
      try {
        const response = await client.api["car-name"][":carId"].$get({ param: { carId: encodeURIComponent(carId) }, query: { gameId: gameId! } });
        names.set(carId, response.ok ? await response.text() : "");
      } catch {}
    }),
  );
  return names;
}

/** The laps grouped by track in order of track name, and the names of their cars. */
export function useTrackGroups(laps: LapMeta[], gameId: GameId | null) {
  const [trackGroups, setTrackGroups] = useState<TrackGroup[]>([]);
  const [carNames, setCarNames] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    if (laps.length === 0) return;
    let cancelled = false;
    async function load() {
      const groups = await groupLapsByTrack(laps, gameId);
      const names = await readCarNames(laps, gameId);
      if (!cancelled) {
        setTrackGroups(groups);
        setCarNames(names);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [laps, gameId]);
  return { trackGroups, carNames };
}

/** What the selectors offer for the chosen track and cars. */
export function selectionChoices({ trackGroups, carNames }: ReturnType<typeof useTrackGroups>, { selectedTrack, carAId, carBId }: CompareSelection) {
  const group = trackGroups.find((candidate) => candidate.trackId === selectedTrack);
  const trackLaps = group?.laps ?? [];
  const carName = (carId: string | null) => carId == null ? undefined : carNames.get(carId);
  return {
    trackGroups,
    carNames,
    trackCars: Array.from(new Set(trackLaps.map((lap) => lap.carId).filter((carId): carId is string => carId != null))),
    carALaps: trackLaps.filter((lap) => lap.carId === carAId),
    carBLaps: trackLaps.filter((lap) => lap.carId === carBId),
    chatKeyTerms: [group?.trackName, carName(carAId), carName(carBId)].filter((name): name is string => !!name),
  };
}

export type SelectionChoices = ReturnType<typeof selectionChoices>;
