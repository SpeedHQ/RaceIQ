import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTracksCatalogueHost } from "../../host";
import type { TrackInfo } from "@raceiq/shared/racing/tracks/track-info";
import { CommunityLeaderboard } from "../CommunityLeaderboard";
import { formatTyreCompound } from "@raceiq/shared/racing/laps/tyre-compound";
import { carClassColor } from "./helpers";
import { PacePanel, signedSeconds } from "./PacePanel";
import { isPaceStatLap } from "./pace-stats";
import type { TrackLap, TrackLapSessionType, TrackLapSortKey } from "../../../contracts/laps";

interface LapManagementProps {
  track: TrackInfo;
  gameId: string | null;
  trackLaps: TrackLap[];
  filteredLaps: TrackLap[];
  uniqueCars: { carId: string; carName: string; carClass: string }[];
  uniqueDivisions: string[];
  hasForzaTunes: boolean;
  /** PI classes present in the loaded laps, best first; empty when the game reports none. */
  classOptions: string[];
  selectedClass: string | null;
  setSelectedClass: (value: string | null) => void;
  selectedDivision: string | null;
  setSelectedDivision: (value: string | null) => void;
  selectedCars: Set<string>;
  setSelectedCars: (value: Set<string>) => void;
  toggleCar: (carId: string) => void;
  /** Distinct tyre compounds of the loaded laps; an empty string stands for laps with no compound. */
  tyreOptions: string[];
  selectedTyre: string | null;
  setSelectedTyre: (value: string | null) => void;
  showSessionTypeFilter: boolean;
  sessionType: TrackLapSessionType | null;
  setSessionType: (value: TrackLapSessionType | null) => void;
  selectedLaps: Set<number>;
  setSelectedLaps: (value: Set<number>) => void;
  toggleLapSelect: (lapId: number) => void;
  toggleAllLaps: () => void;
  /** RaceIQ sector count; pace stats always use these. */
  sectorCount: number;
  /** Columns shown in the table: RaceIQ sectors, or the game's own splits when toggled. */
  splitCount: number;
  hasNativeSplits: boolean;
  showNativeSplits: boolean;
  setShowNativeSplits: (value: boolean) => void;
  isF125: boolean;
  hasSessionTypes: boolean;
  sessionLapCounts: Map<number, number>;
  confirmDelete: boolean;
  setConfirmDelete: (value: boolean) => void;
  deleting: boolean;
  handleBulkDelete: () => void;
  sortBy: TrackLapSortKey;
  sortAsc: boolean;
  handleSort: (column: TrackLapSortKey) => void;
  /** Heading of the lap list, e.g. "Laps" or "Sprints". */
  title: string;
  /** Offer the community leaderboard beside the stats. */
  showCommunity: boolean;
  /** The laps are free-roam route runs; see `buildPaceStats`. */
  freeRoamRuns: boolean;
  /** Refetch the laps, e.g. after a lap finishes processing. */
  onRefresh: () => void;
}

export function LapManagement(props: LapManagementProps) {
  const { useNavigate, F125Leaderboard, OnlineCommunityLaps, SortableTableHead, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Button, SearchMultiSelect, Tabs, TabsContent, TabsList, TabsTrigger, formatLapTime, m, getGameRoute, parseUtcTimestamp, VISUALIZATION_COLOR_VARS, ProcessingStatus, TyreCompoundIcon, ToggleGroup03 } = useTracksCatalogueHost();
  const {
    track,
    gameId,
    trackLaps,
    filteredLaps,
    uniqueCars,
    uniqueDivisions,
    hasForzaTunes,
    classOptions,
    selectedClass,
    setSelectedClass,
    selectedDivision,
    setSelectedDivision,
    selectedCars,
    setSelectedCars,
    toggleCar,
    tyreOptions,
    selectedTyre,
    setSelectedTyre,
    showSessionTypeFilter,
    sessionType,
    setSessionType,
    selectedLaps,
    setSelectedLaps,
    toggleLapSelect,
    toggleAllLaps,
    sectorCount,
    splitCount,
    hasNativeSplits,
    showNativeSplits,
    setShowNativeSplits,
    isF125,
    hasSessionTypes,
    sessionLapCounts,
    confirmDelete,
    setConfirmDelete,
    deleting,
    handleBulkDelete,
    sortBy,
    sortAsc,
    handleSort,
    title,
    showCommunity,
    onRefresh,
  } = props;
  const hasCarClasses = classOptions.length > 0;
  const hasTyreCompounds = useMemo(() => trackLaps.some((lap) => lap.tyreCompound), [trackLaps]);
  const lapProcessingById = useMemo(() => new Map(trackLaps.map(({ lapId, processing }) => [lapId, processing] as const)), [trackLaps]);
  const selectedLapsReady = useMemo(
    () => selectedLaps.size === 2 && [...selectedLaps].every((id) => lapProcessingById.get(id)?.state === "ready"),
    [lapProcessingById, selectedLaps],
  );
  const navTo = useNavigate();
  const [carouselEl, setCarouselEl] = useState<HTMLDivElement | null>(null);
  const [carouselPage, setCarouselPage] = useState(0);
  const [carouselHeight, setCarouselHeight] = useState<number | null>(null);
  const [filterBarEl, setFilterBarEl] = useState<HTMLDivElement | null>(null);
  const [filterBarHeight, setFilterBarHeight] = useState(0);
  useEffect(() => {
    if (!filterBarEl) return;
    const observer = new ResizeObserver(() => setFilterBarHeight(filterBarEl.offsetHeight));
    observer.observe(filterBarEl);
    return () => observer.disconnect();
  }, [filterBarEl]);
  const [referenceTab, setReferenceTab] = useState("stats");
  const [onlineCarSelection, setOnlineCarSelection] = useState<{ gameId: string; trackId: string; carId: string } | null>(null);
  const gotoCarouselPage = useCallback(
    (i: number) => {
      if (!carouselEl) return;
      carouselEl.scrollTo({ left: carouselEl.clientWidth * i, behavior: "smooth" });
      setCarouselPage(i);
    },
    [carouselEl],
  );
  const showLaps = (lapIds: number[]) => {
    setSelectedLaps(new Set(lapIds));
    gotoCarouselPage(1);
    const selector = lapIds.flatMap((id) => [`[data-testid="track-lap-${id}"]`, `[data-lap-card="${id}"]`]).join(",");
    requestAnimationFrame(() => {
      const first = [...document.querySelectorAll<HTMLElement>(selector)].find((element) => element.offsetParent !== null);
      first?.scrollIntoView({ block: "center", behavior: "smooth" });
    });
  };
  useEffect(() => {
    if (!carouselEl) return;
    const page = carouselEl.children[carouselPage] as HTMLElement | undefined;
    if (!page) return;
    const update = () => setCarouselHeight(page.scrollHeight);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(page);
    return () => ro.disconnect();
  }, [carouselEl, carouselPage]);
  useEffect(() => {
    if (!carouselEl) return;
    const onScroll = () => setCarouselPage(Math.round(carouselEl.scrollLeft / carouselEl.clientWidth));
    carouselEl.addEventListener("scroll", onScroll, { passive: true });
    return () => carouselEl.removeEventListener("scroll", onScroll);
  }, [carouselEl]);
  const selectedCarNames = useMemo(
    () => uniqueCars.filter((car) => selectedCars.has(car.carId)).map((car) => car.carName),
    [uniqueCars, selectedCars],
  );
  const splitTimes = useCallback((lap: TrackLap) => (showNativeSplits ? lap.nativeSectorTimes : lap.sectorTimes), [showNativeSplits]);
  const { fastestTime, bestSectors } = useMemo(() => {
    const paceLaps = filteredLaps.filter(isPaceStatLap);
    return {
      fastestTime: paceLaps.length > 0 ? Math.min(...paceLaps.map((lap) => lap.lapTime)) : null,
      bestSectors: Array.from({ length: splitCount }, (_, index) => {
        const times = paceLaps.map((lap) => splitTimes(lap)?.[index] ?? 0).filter((time) => time > 0);
        return times.length > 0 ? Math.min(...times) : null;
      }),
    };
  }, [filteredLaps, splitCount, splitTimes]);
  const formatDate = (createdAt: string) => parseUtcTimestamp(createdAt).toLocaleDateString([], { month: "short", day: "numeric" });
  const formatDateTime = (createdAt: string) => `${formatDate(createdAt)} ${parseUtcTimestamp(createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
  const isFastestLap = (lap: TrackLap) => fastestTime !== null && lap.lapTime === fastestTime && isPaceStatLap(lap);
  const isBestSector = (lap: TrackLap, index: number) => isPaceStatLap(lap) && bestSectors[index] != null && splitTimes(lap)?.[index] === bestSectors[index];
  const sessionTypeLabel = (lap: TrackLap) =>
    lap.sessionId != null && (sessionLapCounts.get(lap.sessionId) ?? 0) > 1 ? (
      <span className="text-app-caption text-status-success font-medium">{m.track_detail_race()}</span>
    ) : (
      <span className="text-app-caption text-status-warning font-medium">{m.track_detail_quali()}</span>
    );
  const lapCard = (lap: TrackLap) => {
    const processing = lap.processing;
    const processingLoading = processing == null;
    const openingReady = processing?.state === "ready";
    const openingPending = processingLoading || processing?.state === "queued" || processing?.state === "processing";
    const isFastest = isFastestLap(lap);
    const selected = selectedLaps.has(lap.lapId);
    return (
      <div key={lap.lapId} data-lap-card={lap.lapId} className={`rounded-lg border border-app-border p-3 ${selected ? "bg-app-accent/5 border-app-accent/30" : ""}`} aria-busy={openingPending}>
        <div className="flex items-start gap-3">
          <input type="checkbox" checked={selected} onChange={() => toggleLapSelect(lap.lapId)} className="accent-app-accent w-5 h-5 mt-0.5 shrink-0" />
          <div className="flex-1 min-w-0">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="text-sm font-semibold text-app-text break-words">{lap.carName}</div>
                <div className="mt-0.5 flex items-center gap-2 text-xs text-app-text-muted">
                  {hasCarClasses && (
                    <span>
                      <span className="font-bold font-mono" style={{ color: carClassColor(lap.carClass, VISUALIZATION_COLOR_VARS) }}>
                        {lap.carClass}
                      </span>
                      <span className="ml-1">PI {lap.pi}</span>
                    </span>
                  )}
                  <span className="font-mono">Lap {lap.lapNumber}</span>
                  {hasSessionTypes && lap.sessionId != null && sessionTypeLabel(lap)}
                  {lap.tyreCompound && <TyreCompoundIcon compound={lap.tyreCompound} />}
                </div>
                {lap.createdAt && <div className="mt-1 text-app-compact text-app-text-dim font-mono">{formatDateTime(lap.createdAt)}</div>}
                {lap.notes && <div className="mt-1 text-xs text-app-text-secondary truncate">{lap.notes}</div>}
              </div>
              <div className="shrink-0 flex flex-col items-end gap-1 font-mono tabular-nums text-sm leading-tight">
                <div className="flex items-center gap-1">
                  <span className={isFastest ? "font-bold" : undefined} style={{ color: isFastest ? "var(--lap-record)" : "var(--app-text)" }}>
                    {formatLapTime(lap.lapTime)}
                  </span>
                  {lap.isValid === false ? (
                    <span className="text-status-danger w-6 text-center" title={lap.invalidReason ?? m.trackdetail_invalid_lap()}>
                      ✕
                    </span>
                  ) : (
                    <span className="text-status-success w-6 text-center">✓</span>
                  )}
                </div>
                {Array.from({ length: splitCount }, (_, index) => splitTimes(lap)?.[index]).map((time, index) => (
                  <div key={index} className="flex items-center gap-1">
                    <span style={{ color: isBestSector(lap, index) ? "var(--lap-record)" : undefined }}>{time ? formatLapTime(time) : "—"}</span>
                    <span className="w-6 text-center">S{index + 1}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
        {!openingReady && <ProcessingStatus processing={processing} loading={processingLoading} onRefresh={onRefresh} className="mt-2" />}
      </div>
    );
  };
  const lapRow = (lap: TrackLap) => {
    const isFastest = isFastestLap(lap);
    const processing = lap.processing;
    const processingLoading = processing == null;
    const openingReady = processing?.state === "ready";
    const openingPending = processingLoading || processing?.state === "queued" || processing?.state === "processing";
    return (
      <TableRow key={lap.lapId} data-testid={`track-lap-${lap.lapId}`} data-state={selectedLaps.has(lap.lapId) ? "selected" : undefined} aria-busy={openingPending}>
        <TableCell>
          <input type="checkbox" checked={selectedLaps.has(lap.lapId)} onChange={() => toggleLapSelect(lap.lapId)} className="accent-app-accent" />
        </TableCell>
        <TableCell className="max-w-[240px] truncate">{lap.carName}</TableCell>
        {hasCarClasses && (
          <TableCell>
            <span className="font-bold font-mono" style={{ color: carClassColor(lap.carClass, VISUALIZATION_COLOR_VARS) }}>{lap.carClass}</span>
            <span className="text-app-text-secondary ml-1">PI {lap.pi}</span>
          </TableCell>
        )}
        {hasSessionTypes && <TableCell>{sessionTypeLabel(lap)}</TableCell>}
        {hasTyreCompounds && <TableCell className="whitespace-nowrap">{lap.tyreCompound ? <TyreCompoundIcon compound={lap.tyreCompound} /> : "—"}</TableCell>}
        <TableCell className="font-mono tabular-nums whitespace-nowrap">{lap.lapNumber}</TableCell>
        <TableCell className="whitespace-nowrap">
          <Button
            variant="app-outline"
            size="app-sm"
            disabled={!gameId || lap.sessionId == null || !openingReady}
            onClick={() => {
              if (!gameId || lap.sessionId == null || !openingReady) return;
              navTo({ to: `${getGameRoute(gameId)}/sessions/${lap.sessionId}/replay/${lap.lapId}` });
            }}
          >
            {m.sessions_replay_lap()}
          </Button>
          {!openingReady && <ProcessingStatus processing={processing} loading={processingLoading} onRefresh={onRefresh} className="mt-1" />}
        </TableCell>
        <TableCell className="text-right whitespace-nowrap">
          <div className="flex items-center justify-end gap-1">
            <span className={`font-mono tabular-nums ${isFastest ? "font-bold" : ""}`} style={{ color: isFastest ? "var(--lap-record)" : undefined }}>
              {formatLapTime(lap.lapTime)}
            </span>
            {lap.isValid === false ? (
              <span className="group/inv relative text-sm text-status-danger cursor-default">
                ✕
                <span className="absolute bottom-full left-1/2 -translate-x-1/2 mb-1.5 hidden group-hover/inv:block w-max max-w-[200px] bg-app-surface-alt border border-app-border-input rounded px-2 py-1 text-app-caption text-app-text-secondary z-50 pointer-events-none leading-relaxed">{lap.invalidReason ?? m.trackdetail_invalid_lap()}</span>
              </span>
            ) : (
              <span className="text-sm text-status-success">✓</span>
            )}
          </div>
        </TableCell>
        <TableCell className="text-right font-mono tabular-nums whitespace-nowrap text-app-text-secondary">
          {fastestTime === null || isFastest ? "—" : signedSeconds(lap.lapTime - fastestTime)}
        </TableCell>
        {Array.from({ length: splitCount }, (_, index) => splitTimes(lap)?.[index]).map((time, index) => (
          <TableCell key={index} className="text-right font-mono tabular-nums text-app-text" style={{ color: isBestSector(lap, index) ? "var(--lap-record)" : undefined }}>
            {time ? formatLapTime(time) : "—"}
          </TableCell>
        ))}
        <TableCell className="whitespace-nowrap text-right font-mono tabular-nums">{lap.createdAt ? formatDateTime(lap.createdAt) : "—"}</TableCell>
        <TableCell className="max-w-[240px] truncate" title={lap.notes ?? undefined}>{lap.notes ?? ""}</TableCell>
      </TableRow>
    );
  };
  const sortDirection = (column: TrackLapSortKey) => (sortBy === column ? (sortAsc ? "ascending" : "descending") : undefined);
  const leaderboard = isF125
    ? <F125Leaderboard trackId={track.id} />
    : <CommunityLeaderboard trackName={track.name} trackVariant={track.variant} selectedCarNames={selectedCarNames} />;
  const trackId = track.id;
  const publicCars = useQuery({
    queryKey: ["community-cars", gameId, trackId],
    enabled: referenceTab === "community-laps" && !!gameId,
    queryFn: async ({ signal }): Promise<string[]> => {
      const query = new URLSearchParams({ gameId: gameId!, trackId });
      const response = await fetch(`/api/online/community-cars?${query}`, { signal });
      if (!response.ok) throw new Error("community_catalogue_unavailable");
      return (await response.json() as { carIds: string[] }).carIds;
    },
  });
  const communityCars = useMemo(() => {
    const names = new Map(uniqueCars.map(car => [car.carId, car.carName]));
    for (const id of publicCars.data ?? []) if (!names.has(id)) names.set(id, id);
    return names;
  }, [uniqueCars, publicCars.data]);
  const onlineCarId = onlineCarSelection?.gameId === gameId && onlineCarSelection.trackId === trackId && communityCars.has(onlineCarSelection.carId) ? onlineCarSelection.carId : "";
  const referenceContent = (
    <>
      <TabsContent value="stats">
        <PacePanel laps={filteredLaps} sectorCount={sectorCount} freeRoamRuns={props.freeRoamRuns} emptyMessage={trackLaps.length === 0 ? m.track_detail_no_laps_recorded() : m.track_detail_no_laps_match_filters()} onShowLaps={showLaps} />
      </TabsContent>
      {showCommunity && (
        <TabsContent value="community" className="flex h-[400px] min-h-0 flex-col overflow-hidden">
          {leaderboard}
        </TabsContent>
      )}
      {showCommunity && <TabsContent value="community-laps" className="flex h-[400px] min-h-0 flex-col overflow-hidden">
        <label className="flex shrink-0 items-center gap-2 p-2 text-sm text-app-text-muted">
          <span>{m.online_community_laps_car()}</span>
          <select className="min-w-0 rounded border border-app-border bg-app-surface px-2 py-1 text-app-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-app-accent" value={onlineCarId} onChange={(event) => setOnlineCarSelection(gameId && trackId && event.target.value ? { gameId, trackId, carId: event.target.value } : null)}>
            <option value="">{m.online_community_laps_select_car()}</option>
            {Array.from(communityCars, ([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
          {publicCars.isError ? <span role="status">{m.online_community_laps_unavailable()}</span>
            : !communityCars.size && <span role="status">{publicCars.isPending ? m.online_community_laps_loading() : m.online_community_laps_empty()}</span>}
        </label>
        <OnlineCommunityLaps gameId={gameId} trackId={trackId} carId={onlineCarId || null} />
      </TabsContent>}
    </>
  );
  const referenceTabs = (
    <TabsList className="max-w-full shrink-0 justify-start">
      <TabsTrigger value="stats">{m.track_detail_stats()}</TabsTrigger>
      {showCommunity && <TabsTrigger value="community">{m.leaderboard_community()}</TabsTrigger>}
      {showCommunity && <TabsTrigger value="community-laps">{m.online_community_laps_title()}</TabsTrigger>}
    </TabsList>
  );
  const selectionActions = selectedLaps.size > 0 && (
    <div className="flex shrink-0 flex-wrap items-center gap-2">
      <span className="text-app-compact text-app-text-dim">
        {selectedLaps.size} {m.trackdetail_selected()}
      </span>
      {selectedLaps.size === 2 &&
        (() => {
          const [lapA, lapB] = Array.from(selectedLaps);
          return (
            <Button
              type="button"
              disabled={!selectedLapsReady}
              onClick={() => {
                if (!selectedLapsReady) return;
                navTo({
                  to: `${getGameRoute(gameId ?? "")}/compare`,
                  search: {
                    track: track.id,
                    lapA,
                    lapB,
                    carA: trackLaps.find((l) => l.lapId === lapA)?.carId,
                    carB: trackLaps.find((l) => l.lapId === lapB)?.carId,
                  },
                });
              }}
              className="text-app-compact px-2 py-0.5 rounded bg-app-accent hover:bg-app-accent-hover text-app-on-filled font-medium"
            >
              {m.trackdetail_compare()}
            </Button>
          );
        })()}
      {!confirmDelete ? (
        <Button
          type="button"
          onClick={() => setConfirmDelete(true)}
          className="text-app-compact px-2 py-0.5 rounded bg-status-danger/80 hover:bg-status-danger text-app-on-filled font-medium"
        >
          {m.trackdetail_delete()} ({selectedLaps.size})
        </Button>
      ) : (
        <div className="flex items-center gap-1">
          <span className="text-app-compact text-status-danger">{m.trackdetail_confirm()}</span>
          <Button
            type="button"
            onClick={handleBulkDelete}
            disabled={deleting}
            className="text-app-compact px-2 py-0.5 rounded bg-status-danger hover:bg-status-danger-hover text-app-on-filled font-medium disabled:opacity-50"
          >
            {deleting ? "..." : m.trackdetail_yes()}
          </Button>
          <Button type="button" onClick={() => setConfirmDelete(false)} className="text-app-compact px-2 py-0.5 rounded bg-app-surface-alt text-app-text-secondary hover:text-app-text">
            {m.common_cancel()}
          </Button>
        </div>
      )}
    </div>
  );
  const filterRow = (
    <div className="flex items-center gap-3 flex-wrap">
      <div className="text-app-label text-app-text-muted uppercase tracking-wider" data-testid="track-lap-count">
        {title} ({filteredLaps.length})
      </div>
      {/* Division filter — Forza only */}
      {hasForzaTunes && uniqueDivisions.length > 1 && (
        <SearchMultiSelect<string>
          mode="single"
          buttonLabel={selectedDivision ?? m.trackdetail_all_divisions()}
          options={uniqueDivisions.map((d) => ({ key: d, label: d }))}
          isSelected={(k) => selectedDivision === k}
          onSelect={(k) => setSelectedDivision(k)}
          onClear={selectedDivision ? () => setSelectedDivision(null) : undefined}
          searchPlaceholder={m.trackdetail_search_divisions_placeholder()}
          menuWidthClass="w-56"
        />
      )}
      <SearchMultiSelect<string>
        buttonLabel={selectedCars.size === 0 ? m.track_detail_all_cars() : `${selectedCars.size} ${selectedCars.size > 1 ? m.label_cars() : m.label_car()}`}
        options={uniqueCars.map((c) => ({ key: c.carId, label: c.carName, search: c.carName }))}
        isSelected={(k) => selectedCars.has(k)}
        onSelect={(k) => toggleCar(k)}
        onClear={
          selectedCars.size > 0
            ? () => {
                setSelectedCars(new Set());
                setSelectedLaps(new Set());
              }
            : undefined
        }
        searchPlaceholder={m.trackdetail_search_cars_placeholder()}
        menuAlign="right"
        renderItem={(opt) => {
          const car = uniqueCars.find((c) => c.carId === opt.key);
          return (
            <>
              {hasCarClasses && car && (
                <span className="font-bold font-mono text-app-caption flex-shrink-0" style={{ color: carClassColor(car.carClass, VISUALIZATION_COLOR_VARS) }}>
                  {car.carClass}
                </span>
              )}
              <span className="truncate">{opt.label}</span>
            </>
          );
        }}
      />
      {hasCarClasses && (
        <SearchMultiSelect<string>
          mode="single"
          buttonLabel={selectedClass ?? m.trackdetail_all_classes()}
          options={classOptions.map((carClass) => ({ key: carClass, label: carClass }))}
          isSelected={(k) => selectedClass === k}
          onSelect={(k) => setSelectedClass(k)}
          onClear={selectedClass != null ? () => setSelectedClass(null) : undefined}
          menuWidthClass="w-40"
          renderItem={(opt) => (
            <span className="font-bold font-mono" style={{ color: carClassColor(opt.key, VISUALIZATION_COLOR_VARS) }}>
              {opt.label}
            </span>
          )}
        />
      )}
      {tyreOptions.length > 0 && (
        <SearchMultiSelect<string>
          mode="single"
          buttonLabel={selectedTyre == null ? m.trackdetail_all_tyres() : selectedTyre === "" ? m.common_unknown() : formatTyreCompound(selectedTyre)}
          options={tyreOptions.map((compound) => ({ key: compound, label: compound === "" ? m.common_unknown() : formatTyreCompound(compound) }))}
          isSelected={(k) => selectedTyre === k}
          onSelect={(k) => setSelectedTyre(k)}
          onClear={selectedTyre != null ? () => setSelectedTyre(null) : undefined}
          menuWidthClass="w-56"
        />
      )}
      {showSessionTypeFilter && (
        <ToggleGroup03
          ariaLabel={m.label_type()}
          value={sessionType ?? "all"}
          onValueChange={(value) => setSessionType(value === "all" ? null : (value as TrackLapSessionType))}
          options={[
            { value: "all", label: m.trackdetail_all_session_types() },
            { value: "race", label: m.track_detail_race() },
            { value: "quali", label: m.track_detail_quali() },
          ]}
        />
      )}
      {hasNativeSplits && (
        <ToggleGroup03
          ariaLabel={m.trackdetail_splits()}
          value={showNativeSplits ? "native" : "sectors"}
          onValueChange={(value) => setShowNativeSplits(value === "native")}
          options={[
            { value: "sectors", label: m.trackdetail_splits_sectors() },
            { value: "native", label: m.trackdetail_splits_native() },
          ]}
        />
      )}
    </div>
  );
  return (
    <div className="flex flex-col gap-3 @3xl/workspace:h-full @3xl/workspace:min-h-0 @3xl/workspace:overflow-hidden">
      {/* Mobile: filter + 2-page carousel (stats / laps) */}
      <div className="flex flex-col gap-2 @3xl/workspace:hidden">
        {/* -top-4 cancels the page's p-4, which sticky offsets otherwise leave as a see-through gap. */}
        <div className="sticky -top-4 z-20 -mx-4 flex flex-col gap-2 bg-app-bg px-4 pt-2">
          {filterRow}
          <div className="flex items-center gap-1 border-b border-app-border">
            {[m.trackdetail_stats_page(), title].map((label, i) => (
              <Button
                type="button"
                key={label}
                onClick={() => gotoCarouselPage(i)}
                className={`px-3 py-2 text-xs font-semibold uppercase tracking-wider border-b-2 -mb-px transition-colors ${carouselPage === i ? "border-app-accent text-app-accent" : "border-transparent text-app-text-muted"}`}
              >
                {label}
              </Button>
            ))}
          </div>
        </div>
        <div
          ref={setCarouselEl}
          className="overflow-x-auto overflow-y-hidden snap-x snap-mandatory flex scroll-smooth items-start"
          style={carouselHeight ? { height: carouselHeight } : undefined}
        >
          <div className="snap-center shrink-0 w-full">
            <Tabs value={referenceTab} onValueChange={setReferenceTab} className="flex min-h-0 flex-col gap-3">
              {referenceTabs}
              {referenceContent}
            </Tabs>
          </div>
          <div className="snap-center shrink-0 w-full flex flex-col gap-2">
            {selectionActions}
            {filteredLaps.length === 0 && <div className="px-3 py-6 text-center text-sm text-app-text-dim">{m.track_detail_no_laps_match_filters()}</div>}
            {filteredLaps.map(lapCard)}
          </div>
        </div>
      </div>

      {/* Desktop: filters, stats band, then the lap list; the whole column scrolls */}
      <Tabs value={referenceTab} onValueChange={setReferenceTab} className="hidden min-h-0 flex-1 flex-col gap-3 overflow-y-auto @3xl/workspace:flex">
        <div ref={setFilterBarEl} className="sticky top-0 left-0 z-20 flex min-h-10 flex-wrap items-center gap-3 bg-app-bg py-1">
          {filterRow}
          {referenceTabs}
          <div className="ml-auto">{selectionActions}</div>
        </div>
        {referenceContent}
        {/* shrink-0: overflow would make its flex min-height 0 and collapse it. overflow-visible: the column scrolls, so the header can stick to it. */}
        <Table containerClassName="shrink-0 overflow-visible">
          <TableHeader className="sticky z-10 bg-app-bg" style={{ top: filterBarHeight }}>
            <TableRow>
              <TableHead>
                <input type="checkbox" checked={selectedLaps.size === filteredLaps.length && filteredLaps.length > 0} onChange={toggleAllLaps} className="accent-app-accent" />
              </TableHead>
              <SortableTableHead direction={sortDirection("car")} onSort={() => handleSort("car")}>{m.label_car()}</SortableTableHead>
              {hasCarClasses && <SortableTableHead direction={sortDirection("class")} onSort={() => handleSort("class")}>{m.track_detail_class()}</SortableTableHead>}
              {hasSessionTypes && <SortableTableHead direction={sortDirection("type")} onSort={() => handleSort("type")}>{m.label_type()}</SortableTableHead>}
              {hasTyreCompounds && <TableHead>{m.label_tires()}</TableHead>}
              <SortableTableHead className="whitespace-nowrap" direction={sortDirection("lap")} onSort={() => handleSort("lap")}>
                {m.track_detail_lap_num()}
              </SortableTableHead>
              <TableHead />
              <SortableTableHead className="text-right whitespace-nowrap" direction={sortDirection("time")} onSort={() => handleSort("time")}>
                {m.label_time()}
              </SortableTableHead>
              <TableHead className="text-right whitespace-nowrap">{m.trackdetail_gap_to_best()}</TableHead>
              {Array.from({ length: splitCount }, (_, index) => `S${index + 1}`).map((label, index) => (
                <SortableTableHead key={label} className="text-right" direction={sortDirection(index)} onSort={() => handleSort(index)}>{label}</SortableTableHead>
              ))}
              <SortableTableHead direction={sortDirection("date")} onSort={() => handleSort("date")}>
                {m.sessions_col_date()}
              </SortableTableHead>
              <SortableTableHead direction={sortDirection("notes")} onSort={() => handleSort("notes")}>{m.sessions_col_notes()}</SortableTableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filteredLaps.map(lapRow)}
            {filteredLaps.length === 0 && (
              <TableRow>
                <TableCell className="text-center text-app-text-dim" colSpan={99}>
                  <div className="py-2">{m.track_detail_no_laps_match_filters()}</div>
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </Tabs>
    </div>
  );
}
