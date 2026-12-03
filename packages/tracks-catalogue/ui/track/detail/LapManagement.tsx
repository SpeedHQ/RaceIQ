import { useQueryClient } from "@tanstack/react-query";
import { isPaceLap } from "@raceiq/shared/racing/lap-classification";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTracksCatalogueHost } from "../../host";
import type { TrackInfo } from "../../../contracts/types";
import { CommunityLeaderboard } from "../CommunityLeaderboard";
import { carClassColor } from "./helpers";
import { LapStatsPanel } from "./LapStatsPanel";
import type { TrackLap, TrackLapSortKey } from "../../../contracts/laps";

interface LapManagementProps {
  track: TrackInfo;
  gameId: string | null;
  trackLaps: TrackLap[];
  filteredLaps: TrackLap[];
  uniqueCars: { carId: string; carName: string; carClass: string }[];
  uniqueDivisions: string[];
  hasForzaTunes: boolean;
  hideClassCol: boolean;
  selectedDivision: string | null;
  setSelectedDivision: (value: string | null) => void;
  selectedCars: Set<string>;
  setSelectedCars: (value: Set<string>) => void;
  toggleCar: (carId: string) => void;
  selectedLaps: Set<number>;
  setSelectedLaps: (value: Set<number>) => void;
  toggleLapSelect: (lapId: number) => void;
  toggleAllLaps: () => void;
  sectorCount: number;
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
}

export function LapManagement(props: LapManagementProps) {
const { useNavigate, F125Leaderboard, OnlineCommunityLaps, ProcessingStatus, SortableTableHead, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Button, SearchMultiSelect, Tabs, TabsContent, TabsList, TabsTrigger, formatLapTime, m, getGameRoute, parseUtcTimestamp, VISUALIZATION_COLOR_VARS } = useTracksCatalogueHost();
  const queryClient = useQueryClient();
  const {
    track,
    gameId,
    trackLaps,
    filteredLaps,
    uniqueCars,
    uniqueDivisions,
    hasForzaTunes,
    hideClassCol,
    selectedDivision,
    setSelectedDivision,
    selectedCars,
    setSelectedCars,
    toggleCar,
    selectedLaps,
    setSelectedLaps,
    toggleLapSelect,
    toggleAllLaps,
    sectorCount,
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
  } = props;
  const lapProcessingById = useMemo(() => new Map(trackLaps.map(({ lapId, processing }) => [lapId, processing] as const)), [trackLaps]);
  const refreshProcessing = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["track-laps", track.id, gameId] });
  }, [gameId, queryClient, track.id]);
  const selectedLapsReady = useMemo(
    () => selectedLaps.size === 2 && [...selectedLaps].every((id) => lapProcessingById.get(id)?.state === "ready"),
    [lapProcessingById, selectedLaps],
  );
  const navTo = useNavigate();
  const [carouselEl, setCarouselEl] = useState<HTMLDivElement | null>(null);
  const [carouselPage, setCarouselPage] = useState(0);
  const [carouselHeight, setCarouselHeight] = useState(0);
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
      <TabsContent value="stats" className="min-h-0 @3xl/workspace:flex-1 @3xl/workspace:overflow-hidden">
        <LapStatsPanel laps={filteredLaps.filter((l) => l.isValid !== false)} sectorCount={sectorCount} showSessionFilter={isF125} />
      </TabsContent>
      <TabsContent value="community" className="flex h-[400px] min-h-0 flex-col overflow-hidden @3xl/workspace:h-auto @3xl/workspace:flex-1">
        {leaderboard}
      </TabsContent>
      <TabsContent value="community-laps" className="flex h-[400px] min-h-0 flex-col overflow-hidden @3xl/workspace:h-auto @3xl/workspace:flex-1">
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
      </TabsContent>
    </>
  );
  const referencePanel = (
    <Tabs value={referenceTab} onValueChange={setReferenceTab} className="flex h-full min-h-0 flex-col gap-3 @3xl/workspace:row-span-2 @3xl/workspace:grid @3xl/workspace:grid-rows-subgrid">
      <TabsList className="max-w-full shrink-0 justify-start">
        <TabsTrigger value="stats">{m.track_detail_stats()}</TabsTrigger>
        <TabsTrigger value="community">{m.leaderboard_community()}</TabsTrigger>
        <TabsTrigger value="community-laps">{m.online_community_laps_title()}</TabsTrigger>
      </TabsList>
      {referenceContent}
    </Tabs>
  );
  return (
    <div className="flex flex-col gap-3 @3xl/workspace:h-full @3xl/workspace:min-h-0 @3xl/workspace:overflow-hidden">
      <div className="flex flex-col gap-3 @3xl/workspace:h-full @3xl/workspace:min-h-0 @3xl/workspace:overflow-hidden">
        {(() => {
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
              <div className="text-app-label text-app-text-muted uppercase tracking-wider">
                {m.label_laps()} ({filteredLaps.length})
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
                      {!hideClassCol && car && (
                        <span className="font-bold font-mono text-app-caption flex-shrink-0" style={{ color: carClassColor(car.carClass, VISUALIZATION_COLOR_VARS) }}>
                          {car.carClass}
                        </span>
                      )}
                      <span className="truncate">{opt.label}</span>
                    </>
                  );
                }}
              />
            </div>
          );
          return (
            <>
              {/* Mobile: filter + 2-page carousel (stats / laps) */}
              <div className="flex flex-col gap-2 @3xl/workspace:hidden">
                {filterRow}
                <div className="flex items-center gap-1 border-b border-app-border">
                  {[m.trackdetail_stats_page(), m.label_laps()].map((label, i) => (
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
                <div
                  ref={setCarouselEl}
                  className="overflow-x-auto overflow-y-hidden snap-x snap-mandatory flex scroll-smooth items-start"
                  style={carouselHeight ? { height: carouselHeight } : undefined}
                >
                  <div className="snap-center shrink-0 w-full">
                    {referencePanel}
                  </div>
                  <div className="snap-center shrink-0 w-full flex flex-col gap-2">
                    {selectionActions}
                    {(() => {
                      const validLaps = filteredLaps.filter((l) => l.isValid !== false && isPaceLap(l.classification));
                      const fastestTime = validLaps.length > 0 ? Math.min(...validLaps.map((l) => l.lapTime)) : null;
                      if (filteredLaps.length === 0) {
                        return <div className="px-3 py-6 text-center text-sm text-app-text-dim">{m.track_detail_no_laps_match_filters()}</div>;
                      }
                      return filteredLaps.map((lap) => {
                        const processing = lap.processing;
                        const processingLoading = processing == null;
                        const openingReady = processing?.state === "ready";
                        const openingPending = processingLoading || processing?.state === "queued" || processing?.state === "processing";
                        const isFastest = fastestTime !== null && lap.lapTime === fastestTime && lap.isValid !== false && isPaceLap(lap.classification);
                        const selected = selectedLaps.has(lap.lapId);
                        return (
                          <div key={lap.lapId} className={`rounded-lg border border-app-border p-3 ${selected ? "bg-app-accent/5 border-app-accent/30" : ""}`} aria-busy={openingPending}>
                            <div className="flex items-start gap-3">
                              <input type="checkbox" checked={selected} onChange={() => toggleLapSelect(lap.lapId)} className="accent-app-accent w-5 h-5 mt-0.5 shrink-0" />
                              <div className="flex-1 min-w-0">
                                <div className="flex items-start justify-between gap-3">
                                  <div className="min-w-0 flex-1">
                                    <div className="text-sm font-semibold text-app-text break-words">{lap.carName}</div>
                                    <div className="mt-0.5 flex items-center gap-2 text-xs text-app-text-muted">
                                      {!hideClassCol && (
                                        <span>
                                          <span className="font-bold font-mono" style={{ color: carClassColor(lap.carClass, VISUALIZATION_COLOR_VARS) }}>
                                            {lap.carClass}
                                          </span>
                                          <span className="ml-1">PI {lap.pi}</span>
                                        </span>
                                      )}
                                      <span className="font-mono">Lap {lap.lapNumber}</span>
                                      {hasSessionTypes &&
                                        lap.sessionId != null &&
                                        ((sessionLapCounts.get(lap.sessionId) ?? 0) > 1 ? (
                                          <span className="text-app-caption text-status-success font-medium">{m.track_detail_race()}</span>
                                        ) : (
                                          <span className="text-app-caption text-status-warning font-medium">{m.track_detail_quali()}</span>
                                        ))}
                                    </div>
                                    {lap.createdAt && (
                                      <div className="mt-1 text-app-compact text-app-text-dim font-mono">
                                        {parseUtcTimestamp(lap.createdAt).toLocaleDateString([], { month: "short", day: "numeric" })}{" "}
                                        {parseUtcTimestamp(lap.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                                      </div>
                                    )}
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
                                    {Array.from({ length: sectorCount }, (_, index) => `S${index + 1}`).map((label, index) => (
                                      <div key={label} className="flex items-center gap-1">
                                        <span>{lap.sectorTimes?.[index] != null ? formatLapTime(lap.sectorTimes[index]) : "—"}</span>
                                        <span className="w-6 text-center">{label}</span>
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              </div>
                            </div>
                            {!openingReady && <ProcessingStatus processing={processing} loading={processingLoading} onRefresh={refreshProcessing} className="mt-2" />}
                          </div>
                        );
                      });
                    })()}
                  </div>
                </div>
              </div>

              {/* Desktop: shared filters / tabs header; reference left, lap list right */}
              <Tabs value={referenceTab} onValueChange={setReferenceTab} className="hidden min-h-0 flex-1 grid-cols-[minmax(0,2fr)_minmax(0,3fr)] grid-rows-[auto_minmax(0,1fr)] gap-3 overflow-hidden @3xl/workspace:grid">
                <div className="col-span-2 grid grid-cols-subgrid items-center gap-3">
                  <div className="flex flex-wrap items-center gap-3">
                    {filterRow}
                    <TabsList className="max-w-full shrink-0 justify-start">
                      <TabsTrigger value="stats">{m.track_detail_stats()}</TabsTrigger>
                      <TabsTrigger value="community">{m.leaderboard_community()}</TabsTrigger>
                      <TabsTrigger value="community-laps">{m.online_community_laps_title()}</TabsTrigger>
                    </TabsList>
                  </div>
                  <div className="flex min-h-10 items-center">
                    {selectionActions}
                  </div>
                </div>
                <div className="flex min-h-0 min-w-0 flex-col overflow-hidden">
                  {referenceContent}
                </div>
                <div className="flex min-h-0 min-w-0 flex-col overflow-hidden">
                  {/* Lap table */}
                  <div className="min-h-0 min-w-0 flex-1 overflow-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>
                          <input type="checkbox" checked={selectedLaps.size === filteredLaps.length && filteredLaps.length > 0} onChange={toggleAllLaps} className="accent-app-accent" />
                        </TableHead>
                        <SortableTableHead direction={sortBy === "car" ? (sortAsc ? "ascending" : "descending") : undefined} onSort={() => handleSort("car")}>{m.label_car()}</SortableTableHead>
                        {!hideClassCol && <SortableTableHead direction={sortBy === "class" ? (sortAsc ? "ascending" : "descending") : undefined} onSort={() => handleSort("class")}>{m.track_detail_class()}</SortableTableHead>}
                        {hasSessionTypes && <SortableTableHead direction={sortBy === "type" ? (sortAsc ? "ascending" : "descending") : undefined} onSort={() => handleSort("type")}>{m.label_type()}</SortableTableHead>}
                        <SortableTableHead className="whitespace-nowrap" direction={sortBy === "lap" ? (sortAsc ? "ascending" : "descending") : undefined} onSort={() => handleSort("lap")}>
                          {m.track_detail_lap_num()}
                        </SortableTableHead>
                        <TableHead />
                        <SortableTableHead className="text-right whitespace-nowrap" direction={sortBy === "time" ? (sortAsc ? "ascending" : "descending") : undefined} onSort={() => handleSort("time")}>
                          {m.label_time()}
                        </SortableTableHead>
                        {Array.from({ length: sectorCount }, (_, index) => `S${index + 1}`).map((label, index) => (
                          <SortableTableHead key={label} className="text-right" direction={sortBy === index ? (sortAsc ? "ascending" : "descending") : undefined} onSort={() => handleSort(index)}>{label}</SortableTableHead>
                        ))}
                        <SortableTableHead direction={sortBy === "date" ? (sortAsc ? "ascending" : "descending") : undefined} onSort={() => handleSort("date")}>
                          {m.sessions_col_date()}
                        </SortableTableHead>
                        <SortableTableHead direction={sortBy === "notes" ? (sortAsc ? "ascending" : "descending") : undefined} onSort={() => handleSort("notes")}>{m.sessions_col_notes()}</SortableTableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {(() => {
                        const validLaps = filteredLaps.filter((l) => l.isValid !== false && isPaceLap(l.classification));
                        const fastestTime = validLaps.length > 0 ? Math.min(...validLaps.map((l) => l.lapTime)) : null;
                        return filteredLaps.map((lap) => {
                          const isFastest = fastestTime !== null && lap.lapTime === fastestTime && lap.isValid !== false && isPaceLap(lap.classification);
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
                              {!hideClassCol && (
                                <TableCell>
                                  <span className="font-bold font-mono" style={{ color: carClassColor(lap.carClass, VISUALIZATION_COLOR_VARS) }}>{lap.carClass}</span>
                                  <span className="text-app-text-secondary ml-1">PI {lap.pi}</span>
                                </TableCell>
                              )}
                              {hasSessionTypes && (
                                <TableCell>
                                  {lap.sessionId != null && (sessionLapCounts.get(lap.sessionId) ?? 0) > 1 ? (
                                    <span className="text-app-caption text-status-success font-medium">{m.track_detail_race()}</span>
                                  ) : (
                                    <span className="text-app-caption text-status-warning font-medium">{m.track_detail_quali()}</span>
                                  )}
                                </TableCell>
                              )}
                              <TableCell className="font-mono tabular-nums whitespace-nowrap">{lap.lapNumber}</TableCell>
                              <TableCell className="whitespace-nowrap">
                                <Button
                                  variant="app-primary"
                                  size="app-sm"
                                  disabled={!gameId || lap.sessionId == null || !openingReady}
                                  onClick={() => {
                                    if (!gameId || lap.sessionId == null || !openingReady) return;
                                    navTo({ to: `${getGameRoute(gameId)}/sessions/${lap.sessionId}/replay/${lap.lapId}` });
                                  }}
                                >
                                  {m.sessions_replay_lap()}
                                </Button>
                                {!openingReady && <ProcessingStatus processing={processing} loading={processingLoading} onRefresh={refreshProcessing} className="mt-1" />}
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
                              {Array.from({ length: sectorCount }, (_, index) => `S${index + 1}`).map((label, index) => (
                                <TableCell key={label} className="text-right font-mono tabular-nums text-app-text">
                                  {lap.sectorTimes?.[index] != null ? formatLapTime(lap.sectorTimes[index]) : "—"}
                                </TableCell>
                              ))}
                              <TableCell className="whitespace-nowrap text-right font-mono tabular-nums">
                                {lap.createdAt
                                  ? `${parseUtcTimestamp(lap.createdAt).toLocaleDateString([], { month: "short", day: "numeric" })} ${parseUtcTimestamp(lap.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
                                  : "—"}
                              </TableCell>
                              <TableCell className="max-w-[240px] truncate" title={lap.notes ?? undefined}>{lap.notes ?? ""}</TableCell>
                            </TableRow>
                          );
                        });
                      })()}
                      {filteredLaps.length === 0 && (
                        <TableRow>
                          <TableCell className="text-center text-app-text-dim" colSpan={6}>
                            <div className="py-2">{m.track_detail_no_laps_match_filters()}</div>
                          </TableCell>
                        </TableRow>
                      )}
                    </TableBody>
                  </Table>
                </div>
                </div>
              </Tabs>
              {/* end stats+table flex */}
            </>
          );
        })()}
      </div>
    </div>
  );
}
