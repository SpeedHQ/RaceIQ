import { useCallback, useMemo, useState } from "react";
import { useTracksCatalogueHost } from "../../host";
import { LapManagement } from "./LapManagement";
import type { TrackLap, TrackLapSessionType, TrackLapSortKey } from "../../../contracts/laps";
import type { TrackInfo } from "@raceiq/shared/racing/tracks/track-info";

interface LapTypeLabels {
  track_detail_race(): string;
  track_detail_quali(): string;
}
type ParseUtcTimestamp = (value: string) => Date;

export interface LapFilters {
  selectedCars: Set<string>;
  selectedDivision: string | null;
  selectedClass: string | null;
  selectedTyre: string | null;
  sessionType: TrackLapSessionType | null;
}

function toggled<T>(set: Set<T>, value: T): Set<T> {
  const next = new Set(set);
  if (next.has(value)) next.delete(value);
  else next.add(value);
  return next;
}

function uniqueCarsOf(laps: TrackLap[]) {
  const map = new Map<string, { carId: string; carName: string; carClass: string }>();
  for (const l of laps) {
    if (!map.has(l.carId)) map.set(l.carId, { carId: l.carId, carName: l.carName, carClass: l.carClass });
  }
  return Array.from(map.values()).sort((a, b) => a.carName.localeCompare(b.carName));
}

export function sessionLapCountsOf(laps: TrackLap[]): Map<number, number> {
  const counts = new Map<number, number>();
  for (const l of laps) {
    if (l.sessionId != null) counts.set(l.sessionId, (counts.get(l.sessionId) ?? 0) + 1);
  }
  return counts;
}

export function classOptionsOf(laps: TrackLap[]): string[] {
  const topPi = new Map<string, number>();
  for (const l of laps) {
    if (l.carClass) topPi.set(l.carClass, Math.max(topPi.get(l.carClass) ?? 0, l.pi));
  }
  return [...topPi.keys()].sort((a, b) => topPi.get(b)! - topPi.get(a)!);
}

export function tyreOptionsOf(laps: TrackLap[]): string[] {
  // Laps without any compound mean the game reports none, which is nothing to filter by.
  if (!laps.some((l) => l.tyreCompound)) return [];
  return [...new Set(laps.map((l) => l.tyreCompound ?? ""))].sort();
}

function isRaceLap(lap: TrackLap, sessionLapCounts: Map<number, number>): boolean {
  return lap.sessionId != null && (sessionLapCounts.get(lap.sessionId) ?? 0) > 1;
}

export function lapMatchesFilters(l: TrackLap, f: LapFilters, sessionLapCounts: Map<number, number>): boolean {
  if (f.selectedCars.size > 0 && !f.selectedCars.has(l.carId)) return false;
  if (f.selectedDivision && l.division !== f.selectedDivision) return false;
  if (f.selectedClass != null && l.carClass !== f.selectedClass) return false;
  if (f.selectedTyre != null && (l.tyreCompound ?? "") !== f.selectedTyre) return false;
  if (f.sessionType == null) return true;
  return (f.sessionType === "race") === isRaceLap(l, sessionLapCounts);
}

function compareBySector(a: TrackLap, b: TrackLap, sector: number, nativeSplitsShown: boolean, sortAsc: boolean): number {
  const aTime = (nativeSplitsShown ? a.nativeSectorTimes : a.sectorTimes)?.[sector] ?? 0;
  const bTime = (nativeSplitsShown ? b.nativeSectorTimes : b.sectorTimes)?.[sector] ?? 0;
  // Laps without a time for this sector always sort last, whatever the direction.
  if (aTime <= 0 || bTime <= 0) return (aTime <= 0 ? 1 : 0) - (bTime <= 0 ? 1 : 0);
  return sortAsc ? aTime - bTime : bTime - aTime;
}

function compareByColumn(a: TrackLap, b: TrackLap, column: Exclude<TrackLapSortKey, number>, sessionLapCounts: Map<number, number>, m: LapTypeLabels, parseUtcTimestamp: ParseUtcTimestamp): number {
  const typeLabel = (lap: TrackLap) => (isRaceLap(lap, sessionLapCounts) ? m.track_detail_race() : m.track_detail_quali());
  const time = (lap: TrackLap) => (lap.createdAt ? parseUtcTimestamp(lap.createdAt).getTime() : 0);
  switch (column) {
    case "car": return a.carName.localeCompare(b.carName);
    case "class": return a.carClass.localeCompare(b.carClass) || a.pi - b.pi;
    case "type": return typeLabel(a).localeCompare(typeLabel(b));
    case "notes": return (a.notes ?? "").localeCompare(b.notes ?? "");
    case "date": return time(a) - time(b);
    case "lap": return a.lapNumber - b.lapNumber;
    case "time": return a.lapTime - b.lapTime;
  }
}

function compareLaps(a: TrackLap, b: TrackLap, sortBy: TrackLapSortKey, sortAsc: boolean, nativeSplitsShown: boolean, sessionLapCounts: Map<number, number>, m: LapTypeLabels, parseUtcTimestamp: ParseUtcTimestamp): number {
  if (typeof sortBy === "number") return compareBySector(a, b, sortBy, nativeSplitsShown, sortAsc);
  const cmp = compareByColumn(a, b, sortBy, sessionLapCounts, m, parseUtcTimestamp);
  return sortAsc ? cmp : -cmp;
}

function hasMixedSessionTypes(sessionLapCounts: Map<number, number>): boolean {
  const vals = [...sessionLapCounts.values()];
  return vals.some((c) => c > 1) && vals.some((c) => c === 1);
}

/** Facts derived from the laps alone, before any filter is applied. */
function useLapFacts(laps: TrackLap[], isF125: boolean) {
  const uniqueCars = useMemo(() => uniqueCarsOf(laps), [laps]);
  const uniqueDivisions = useMemo(() => {
    const divs = new Set(laps.map((l) => l.division).filter((d): d is string => !!d));
    return [...divs].sort();
  }, [laps]);
  const sessionLapCounts = useMemo(() => (isF125 ? sessionLapCountsOf(laps) : new Map<number, number>()), [isF125, laps]);
  const hasNativeSplits = useMemo(() => laps.some((lap) => lap.nativeSectorTimes?.length), [laps]);
  const classOptions = useMemo(() => classOptionsOf(laps), [laps]);
  const tyreOptions = useMemo(() => tyreOptionsOf(laps), [laps]);
  const hasSessionTypes = useMemo(() => isF125 && hasMixedSessionTypes(sessionLapCounts), [isF125, sessionLapCounts]);
  const hasRaceSession = useMemo(() => isF125 && [...sessionLapCounts.values()].some((count) => count > 1), [isF125, sessionLapCounts]);
  return { uniqueCars, uniqueDivisions, sessionLapCounts, hasNativeSplits, classOptions, tyreOptions, hasSessionTypes, hasRaceSession };
}

function splitCountOf(nativeSplitsShown: boolean, filteredLaps: TrackLap[], sectorCount: number): number {
  if (!nativeSplitsShown) return sectorCount;
  return Math.max(0, ...filteredLaps.map((lap) => lap.nativeSectorTimes?.length ?? 0));
}

function selectionAfterToggleAll(selectedCount: number, filteredLaps: TrackLap[]): Set<number> {
  return selectedCount === filteredLaps.length ? new Set() : new Set(filteredLaps.map((l) => l.lapId));
}

function useFilteredLaps(laps: TrackLap[], filters: LapFilters, sortBy: TrackLapSortKey, sortAsc: boolean, nativeSplitsShown: boolean, sessionLapCounts: Map<number, number>) {
  const { m, parseUtcTimestamp } = useTracksCatalogueHost();
  const { selectedCars, selectedDivision, selectedClass, selectedTyre, sessionType } = filters;
  return useMemo(
    () => laps.filter((l) => lapMatchesFilters(l, filters, sessionLapCounts)).sort((a, b) => compareLaps(a, b, sortBy, sortAsc, nativeSplitsShown, sessionLapCounts, m, parseUtcTimestamp)),
    [laps, selectedCars, selectedDivision, selectedClass, selectedTyre, sessionType, sortBy, sortAsc, sessionLapCounts, nativeSplitsShown],
  );
}

function useLapSort() {
  const [sortBy, setSortBy] = useState<TrackLapSortKey>("time");
  const [sortAsc, setSortAsc] = useState(true);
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
  const resetSectorSort = () => {
    if (typeof sortBy === "number") setSortBy("time");
  };
  return { sortBy, sortAsc, handleSort, resetSectorSort };
}

function useBulkDeleteSelection(selectedLaps: Set<number>, setSelectedLaps: (laps: Set<number>) => void, onRefresh: () => void) {
  const { useBulkDeleteLaps } = useTracksCatalogueHost();
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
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
  return { deleting, confirmDelete, setConfirmDelete, handleBulkDelete };
}

/** The filter selections; changing a filter that narrows the table also drops the lap selection. */
function useLapFilters(clearSelection: () => void) {
  const [selectedDivision, setSelectedDivision] = useState<string | null>(null);
  const [selectedCars, setSelectedCars] = useState<Set<string>>(new Set());
  const [selectedTyre, setSelectedTyre] = useState<string | null>(null);
  const [selectedClass, setSelectedClass] = useState<string | null>(null);
  const [sessionType, setSessionType] = useState<TrackLapSessionType | null>(null);
  const toggleCar = useCallback((ord: string) => {
    setSelectedCars((prev) => toggled(prev, ord));
    clearSelection();
  }, []);
  const filters: LapFilters = { selectedCars, selectedDivision, selectedClass, selectedTyre, sessionType };
  return {
    filters,
    setSelectedDivision,
    setSelectedCars,
    toggleCar,
    changeClass: (value: string | null) => { setSelectedClass(value); clearSelection(); },
    changeTyre: (value: string | null) => { setSelectedTyre(value); clearSelection(); },
    changeSessionType: (value: TrackLapSessionType | null) => { setSessionType(value); clearSelection(); },
  };
}

/**
 * The lap history of a track or route: pace statistics beside a filterable,
 * sortable lap table with compare and delete. Callers own fetching the laps.
 */
export function TrackLaps({ track, laps, onRefresh, title, showCommunity, freeRoamRuns = false }: { track: TrackInfo; laps: TrackLap[]; onRefresh: () => void; title: string; showCommunity: boolean; freeRoamRuns?: boolean }) {
  const { storedLapsSectorCount, useGameId } = useTracksCatalogueHost();
  const gameId = useGameId();
  const [selectedLaps, setSelectedLaps] = useState<Set<number>>(new Set());
  const clearSelection = useCallback(() => setSelectedLaps(new Set()), []);
  const { filters, setSelectedDivision, setSelectedCars, toggleCar, changeClass, changeTyre, changeSessionType } = useLapFilters(clearSelection);
  const { sortBy, sortAsc, handleSort, resetSectorSort } = useLapSort();
  const [showNativeSplits, setShowNativeSplits] = useState(false);
  const isF125 = gameId === "f1-2025";
  const { uniqueCars, uniqueDivisions, sessionLapCounts, hasNativeSplits, classOptions, tyreOptions, hasSessionTypes, hasRaceSession } = useLapFacts(laps, isF125);

  const nativeSplitsShown = showNativeSplits && hasNativeSplits;
  const filteredLaps = useFilteredLaps(laps, filters, sortBy, sortAsc, nativeSplitsShown, sessionLapCounts);
  const sectorCount = storedLapsSectorCount(filteredLaps);
  const splitCount = splitCountOf(nativeSplitsShown, filteredLaps, sectorCount);

  const toggleLapSelect = useCallback((lapId: number) => {
    setSelectedLaps((prev) => toggled(prev, lapId));
  }, []);

  const toggleAllLaps = useCallback(() => {
    setSelectedLaps(selectionAfterToggleAll(selectedLaps.size, filteredLaps));
  }, [selectedLaps.size, filteredLaps]);

  const { deleting, confirmDelete, setConfirmDelete, handleBulkDelete } = useBulkDeleteSelection(selectedLaps, setSelectedLaps, onRefresh);

  return (
    <LapManagement
      track={track}
      gameId={gameId}
      trackLaps={laps}
      filteredLaps={filteredLaps}
      uniqueCars={uniqueCars}
      uniqueDivisions={uniqueDivisions}
      hasForzaTunes={gameId === "fm-2023"}
      classOptions={classOptions}
      selectedClass={filters.selectedClass}
      setSelectedClass={changeClass}
      selectedDivision={filters.selectedDivision}
      setSelectedDivision={setSelectedDivision}
      selectedCars={filters.selectedCars}
      setSelectedCars={setSelectedCars}
      toggleCar={toggleCar}
      tyreOptions={tyreOptions}
      selectedTyre={filters.selectedTyre}
      setSelectedTyre={changeTyre}
      showSessionTypeFilter={hasRaceSession}
      sessionType={filters.sessionType}
      setSessionType={changeSessionType}
      selectedLaps={selectedLaps}
      setSelectedLaps={setSelectedLaps}
      toggleLapSelect={toggleLapSelect}
      toggleAllLaps={toggleAllLaps}
      sectorCount={sectorCount}
      splitCount={splitCount}
      hasNativeSplits={hasNativeSplits}
      showNativeSplits={nativeSplitsShown}
      setShowNativeSplits={(value) => { setShowNativeSplits(value); resetSectorSort(); }}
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
      freeRoamRuns={freeRoamRuns}
      onRefresh={onRefresh}
    />
  );
}
