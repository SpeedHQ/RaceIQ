import { useCallback, useMemo, useState } from "react";
import { useTracksCatalogueHost } from "../../host";
import { LapManagement } from "./LapManagement";
import type { TrackLap, TrackLapSessionType, TrackLapSortKey } from "../../../contracts/laps";
import type { TrackInfo } from "../../../contracts/types";

/**
 * The lap history of a track or route: pace statistics beside a filterable,
 * sortable lap table with compare and delete. Callers own fetching the laps.
 */
export function TrackLaps({ track, laps, onRefresh, title, showCommunity }: { track: TrackInfo; laps: TrackLap[]; onRefresh: () => void; title: string; showCommunity: boolean }) {
  const { useBulkDeleteLaps, storedLapsSectorCount, m, useGameId, parseUtcTimestamp } = useTracksCatalogueHost();
  const gameId = useGameId();
  const [selectedDivision, setSelectedDivision] = useState<string | null>(null);
  const [selectedCars, setSelectedCars] = useState<Set<string>>(new Set());
  const [selectedLaps, setSelectedLaps] = useState<Set<number>>(new Set());
  const [selectedTyre, setSelectedTyre] = useState<string | null>(null);
  const [selectedClass, setSelectedClass] = useState<string | null>(null);
  const [sessionType, setSessionType] = useState<TrackLapSessionType | null>(null);
  const [sortBy, setSortBy] = useState<TrackLapSortKey>("time");
  const [sortAsc, setSortAsc] = useState(true);
  const [showNativeSplits, setShowNativeSplits] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const isF125 = gameId === "f1-2025";
  const hasForzaTunes = gameId === "fm-2023";

  const uniqueCars = useMemo(() => {
    const map = new Map<string, { carId: string; carName: string; carClass: string }>();
    for (const l of laps) {
      if (!map.has(l.carId)) map.set(l.carId, { carId: l.carId, carName: l.carName, carClass: l.carClass });
    }
    return Array.from(map.values()).sort((a, b) => a.carName.localeCompare(b.carName));
  }, [laps]);

  const uniqueDivisions = useMemo(() => {
    const divs = new Set(laps.map((l) => l.division).filter((d): d is string => !!d));
    return [...divs].sort();
  }, [laps]);

  const sessionLapCounts = useMemo(() => {
    if (!isF125) return new Map<number, number>();
    const counts = new Map<number, number>();
    for (const l of laps) {
      if (l.sessionId != null) counts.set(l.sessionId, (counts.get(l.sessionId) ?? 0) + 1);
    }
    return counts;
  }, [isF125, laps]);
  const hasNativeSplits = useMemo(() => laps.some((lap) => lap.nativeSectorTimes?.length), [laps]);
  const nativeSplitsShown = showNativeSplits && hasNativeSplits;
  const filteredLaps = useMemo(() => {
    return laps
      .filter((l) => selectedCars.size === 0 || selectedCars.has(l.carId))
      .filter((l) => !selectedDivision || l.division === selectedDivision)
      .filter((l) => selectedClass == null || l.carClass === selectedClass)
      .filter((l) => selectedTyre == null || (l.tyreCompound ?? "") === selectedTyre)
      .filter((l) => {
        if (sessionType == null) return true;
        const isRace = l.sessionId != null && (sessionLapCounts.get(l.sessionId) ?? 0) > 1;
        return (sessionType === "race") === isRace;
      })
      .sort((a, b) => {
        let cmp: number;
        if (typeof sortBy === "number") {
          const aTime = (nativeSplitsShown ? a.nativeSectorTimes : a.sectorTimes)?.[sortBy] ?? 0;
          const bTime = (nativeSplitsShown ? b.nativeSectorTimes : b.sectorTimes)?.[sortBy] ?? 0;
          if (aTime <= 0 || bTime <= 0) return (aTime <= 0 ? 1 : 0) - (bTime <= 0 ? 1 : 0);
          cmp = aTime - bTime;
        } else {
          switch (sortBy) {
            case "car": cmp = a.carName.localeCompare(b.carName); break;
            case "class": cmp = a.carClass.localeCompare(b.carClass) || a.pi - b.pi; break;
            case "type": {
              const aType = a.sessionId != null && (sessionLapCounts.get(a.sessionId) ?? 0) > 1 ? m.track_detail_race() : m.track_detail_quali();
              const bType = b.sessionId != null && (sessionLapCounts.get(b.sessionId) ?? 0) > 1 ? m.track_detail_race() : m.track_detail_quali();
              cmp = aType.localeCompare(bType);
              break;
            }
            case "notes": cmp = (a.notes ?? "").localeCompare(b.notes ?? ""); break;
            case "date": cmp = (a.createdAt ? parseUtcTimestamp(a.createdAt).getTime() : 0) - (b.createdAt ? parseUtcTimestamp(b.createdAt).getTime() : 0); break;
            case "lap": cmp = a.lapNumber - b.lapNumber; break;
            case "time": cmp = a.lapTime - b.lapTime; break;
          }
        }
        return sortAsc ? cmp : -cmp;
      });
  }, [laps, selectedCars, selectedDivision, selectedClass, selectedTyre, sessionType, sortBy, sortAsc, sessionLapCounts, nativeSplitsShown]);
  const classOptions = useMemo(() => {
    const topPi = new Map<string, number>();
    for (const l of laps) {
      if (l.carClass) topPi.set(l.carClass, Math.max(topPi.get(l.carClass) ?? 0, l.pi));
    }
    return [...topPi.keys()].sort((a, b) => topPi.get(b)! - topPi.get(a)!);
  }, [laps]);
  const tyreOptions = useMemo(() => {
    // Laps without any compound mean the game reports none, which is nothing to filter by.
    if (!laps.some((l) => l.tyreCompound)) return [];
    return [...new Set(laps.map((l) => l.tyreCompound ?? ""))].sort();
  }, [laps]);
  const sectorCount = storedLapsSectorCount(filteredLaps);
  const splitCount = nativeSplitsShown ? Math.max(0, ...filteredLaps.map((lap) => lap.nativeSectorTimes?.length ?? 0)) : sectorCount;

  const hasSessionTypes = useMemo(() => {
    if (!isF125) return false;
    const vals = [...sessionLapCounts.values()];
    return vals.some((c) => c > 1) && vals.some((c) => c === 1);
  }, [isF125, sessionLapCounts]);

  const toggleCar = useCallback((ord: string) => {
    setSelectedCars((prev) => {
      const next = new Set(prev);
      if (next.has(ord)) next.delete(ord);
      else next.add(ord);
      return next;
    });
    setSelectedLaps(new Set());
  }, []);

  const toggleLapSelect = useCallback((lapId: number) => {
    setSelectedLaps((prev) => {
      const next = new Set(prev);
      if (next.has(lapId)) next.delete(lapId);
      else next.add(lapId);
      return next;
    });
  }, []);

  const toggleAllLaps = useCallback(() => {
    if (selectedLaps.size === filteredLaps.length) setSelectedLaps(new Set());
    else setSelectedLaps(new Set(filteredLaps.map((l) => l.lapId)));
  }, [selectedLaps.size, filteredLaps]);

  const bulkDelete = useBulkDeleteLaps();
  const handleBulkDelete = useCallback(async () => {
    if (selectedLaps.size === 0) return;
    setDeleting(true);
    try {
      await bulkDelete.mutateAsync(Array.from(selectedLaps));
      setSelectedLaps(new Set());
      setConfirmDelete(false);
      onRefresh();
    } catch {}
    setDeleting(false);
  }, [selectedLaps, onRefresh, bulkDelete]);

  const handleSort = useCallback(
    (col: TrackLapSortKey) => {
      if (sortBy === col) setSortAsc((a) => !a);
      else {
        setSortBy(col);
        setSortAsc(true);
      }
    },
    [sortBy],
  );

  return (
    <LapManagement
      track={track}
      gameId={gameId}
      trackLaps={laps}
      filteredLaps={filteredLaps}
      uniqueCars={uniqueCars}
      uniqueDivisions={uniqueDivisions}
      hasForzaTunes={hasForzaTunes}
      classOptions={classOptions}
      selectedClass={selectedClass}
      setSelectedClass={(value) => { setSelectedClass(value); setSelectedLaps(new Set()); }}
      selectedDivision={selectedDivision}
      setSelectedDivision={setSelectedDivision}
      selectedCars={selectedCars}
      setSelectedCars={setSelectedCars}
      toggleCar={toggleCar}
      tyreOptions={tyreOptions}
      selectedTyre={selectedTyre}
      setSelectedTyre={(value) => { setSelectedTyre(value); setSelectedLaps(new Set()); }}
      showSessionTypeFilter={isF125 && [...sessionLapCounts.values()].some((count) => count > 1)}
      sessionType={sessionType}
      setSessionType={(value) => { setSessionType(value); setSelectedLaps(new Set()); }}
      selectedLaps={selectedLaps}
      setSelectedLaps={setSelectedLaps}
      toggleLapSelect={toggleLapSelect}
      toggleAllLaps={toggleAllLaps}
      sectorCount={sectorCount}
      splitCount={splitCount}
      hasNativeSplits={hasNativeSplits}
      showNativeSplits={nativeSplitsShown}
      setShowNativeSplits={(value) => { setShowNativeSplits(value); if (typeof sortBy === "number") setSortBy("time"); }}
      isF125={isF125}
      hasSessionTypes={hasSessionTypes}
      sessionLapCounts={sessionLapCounts}
      confirmDelete={confirmDelete}
      setConfirmDelete={setConfirmDelete}
      deleting={deleting}
      handleBulkDelete={handleBulkDelete}
      sortBy={sortBy}
      sortAsc={sortAsc}
      handleSort={handleSort}
      title={title}
      showCommunity={showCommunity}
      onRefresh={onRefresh}
    />
  );
}
