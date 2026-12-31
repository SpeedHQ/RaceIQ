import { segmentDisplayNames } from "@raceiq/shared/racing/tracks/segment-label";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { TrackPhoto } from "@raceiq/client-platform/track-photo/TrackPhoto";
import { drawTrack, trackView } from "@raceiq/client-platform/canvas/draw-track";
import { m } from "@raceiq/client-platform/messages";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { useFeatureFlag } from "@raceiq/client-platform/hooks/feature-flags";
import { useGameId } from "@raceiq/client-platform/stores/game";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import { Button } from "@raceiq/client-ui/button";
import { Tabs, TabsList, TabsTrigger } from "@raceiq/client-ui/tabs";
import { LEADERBOARD_GAME_IDS } from "@raceiq/online/contracts/leaderboard";
import { Leaderboard } from "../leaderboard/Leaderboard";
import { isDevelopment } from "../env";
import { fetchSectorBounds, fetchTrackBoundaries, fetchTrackLaps, fetchTrackOutline, fetchTrackSectors } from "../rpc";
import { AccTrackSetups } from "./acc/AccTrackSetups";
import { F125SetupsWithGuide } from "./f1/F125TrackSetups";
import { CatalogTrackSetups, type SetupSettingsPanelComponent } from "./CatalogTrackSetups";
import { TrackDebugPanel } from "./debug/TrackDebugPanel";
import { TrackLaps } from "./detail/TrackLaps";
import { TrackCanvasPanel } from "./detail/TrackCanvasPanel";
import { TrackDebugSidebar } from "./detail/TrackDebugSidebar";
import { trackDetailTabs, type TrackDetailTab } from "./detail/tabs";
import type { TrackLap } from "../../contracts/laps";
import { useTrackSegmentEditor } from "./detail/useTrackSegmentEditor";
import { TrackInfoPanel } from "./TrackInfoPanel";
import { parseTrackOutline } from "./outline-state";
import type { TrackInfo, TrackSectors, TrackSegment } from "@raceiq/shared/racing/tracks/track-info";

/**
 * TrackDetail — Full-size track view with segment overlay and stats sidebar.
 * Fetches both outline and sector data; segments are color-coded (red=corner, blue=straight).
 */
export function TrackDetail({
  track,
  onBack,
  tab,
  onTabChange,
  layouts,
  onLayoutChange,
  SetupSettingsPanel,
}: {
  track: TrackInfo;
  onBack: () => void;
  /** The active tab, from the route. This component doesn't own it. */
  tab: string;
  /** Navigate to another tab's route. */
  onTabChange: (tab: string) => void;
  /** Every layout of this venue, including the open one. */
  layouts: TrackInfo[];
  onLayoutChange: (trackId: string) => void;
  SetupSettingsPanel: SetupSettingsPanelComponent;
}) {
  const gameId = useGameId();
  const gid = gameId ?? undefined;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [sectors, setSectors] = useState<TrackSectors | null>(null);
  const [segSource, setSegSource] = useState<string>(""); // "user" | "extracted" | "named" | "shared" | "auto"

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, z: 0 });
  const zoomRef = useRef(1);
  const panRef = useRef({ x: 0, z: 0 });
  zoomRef.current = zoom;
  panRef.current = pan;
  const dragging = useRef<{ startX: number; startY: number; startPanX: number; startPanZ: number } | null>(null);
  const [mapDisplayMode, setMapDisplayMode] = useState<"segments" | "sectors">("segments");
  const [hoveredSegments, setHoveredSegments] = useState<readonly number[] | null>(null);
  const [hoveredSector, setHoveredSector] = useState<number | null>(null);
  const [editing, setEditing] = useState(false);
  const [editSegments, setEditSegments] = useState<TrackSegment[]>([]);
  const [saving, setSaving] = useState(false);
  const [sectorBounds, setSectorBounds] = useState<{ s1End: number; s2End: number } | null>(null);
  const [editingSectors, setEditingSectors] = useState(false);
  const [editS1, setEditS1] = useState(33.3);
  const [editS2, setEditS2] = useState(66.6);
  const [savingSectors, setSavingSectors] = useState(false);
  const isF125 = gameId === "f1-2025";
  const isAcc = gameId === "acc";
  const isAcEvo = gameId === "ac-evo";
  const trackKey = track.id;

  const hasForzaTunes = gameId === "fm-2023";
  // Forza + AC-EVO share the catalog-driven master-detail setups panel.
  const hasCatalogSetups = hasForzaTunes || isAcEvo;
  const { startEditing, updateSegFrac, toggleSegType, addSegment, removeSegment, saveSegments, startEditingSectors, saveSectorBounds } = useTrackSegmentEditor({
    trackId: track.id,
    gameId: gid,
    sectors,
    setSectors,
    sectorBounds,
    setSectorBounds,
    editSegments,
    setEditSegments,
    setEditing,
    setSaving,
    editS1,
    editS2,
    setEditS1,
    setEditS2,
    setEditingSectors,
    setSavingSectors,
  });
  const validTabs = trackDetailTabs(gameId, isDevelopment, useFeatureFlag("leaderboard") && LEADERBOARD_GAME_IDS.has(gameId ?? ""));
  // The tab is the route — the URL owns it, not this component. A tab the
  // current game doesn't have falls back to info rather than rendering blank.
  const activeTab: TrackDetailTab = (validTabs as readonly string[]).includes(tab) ? (tab as TrackDetailTab) : "info";

  useEffect(() => {
    setHoveredSegments(null);
    setHoveredSector(null);
  }, [activeTab, trackKey, gameId]);

  const { data: sectorData, isFetched: sectorsFetched } = useQuery({
    queryKey: [...queryKeys.trackSectors(trackKey), gameId ?? null],
    queryFn: () => fetchTrackSectors(trackKey, gid),
    enabled: !!gameId,
    staleTime: 5 * 60 * 1000,
  });

  const { data: boundsData, isFetched: boundsFetched } = useQuery({
    queryKey: [...queryKeys.trackSectorBoundaries(trackKey), gameId ?? null],
    queryFn: () => fetchSectorBounds(trackKey, gid),
    enabled: !!gameId,
    staleTime: 5 * 60 * 1000,
  });

  const { data: outlineData } = useQuery({
    queryKey: [...queryKeys.trackOutline(trackKey), gameId ?? null],
    queryFn: () => fetchTrackOutline(trackKey, gid),
    // Return lightweight facts before cold outline alignment can block the server.
    enabled: !!gameId && (track.hasOutline || !!track.hasMap) && sectorsFetched && boundsFetched,
    staleTime: 5 * 60 * 1000,
  });

  const { points: outline, pitLines } = useMemo(() => parseTrackOutline(outlineData), [outlineData]);

  const { data: boundaries } = useQuery({
    queryKey: ["track-boundaries", trackKey, gameId ?? null],
    queryFn: () => fetchTrackBoundaries(trackKey, gid).catch(() => null),
    enabled: !!gameId && !!outlineData,
    staleTime: 5 * 60 * 1000,
  });
  const [racingLineMode, setRacingLineModeState] = useState<"off" | "game" | "generated">(() => {
    const stored = typeof localStorage === "undefined" ? null : localStorage.getItem("track-detail-racing-line");
    return stored === "off" || stored === "generated" ? stored : "game";
  });
  const setRacingLineMode = (mode: "off" | "game" | "generated") => {
    setRacingLineModeState(mode);
    localStorage.setItem("track-detail-racing-line", mode);
  };
  const hasRacingLine = (boundaries?.raceLine?.length ?? 0) > 1;
  const hasRacingLineChoice = boundaries?.raceLineSource === "game" && (boundaries.generatedRaceLine?.length ?? 0) > 1;
  const racingLine = racingLineMode === "off" ? null : racingLineMode === "generated" ? (boundaries?.generatedRaceLine ?? boundaries?.raceLine ?? null) : (boundaries?.raceLine ?? null);

  useEffect(() => {
    setSectors(sectorData ?? null);
    setSegSource(sectorData?.source ?? "");
  }, [sectorData]);

  useEffect(() => {
    setSectorBounds(boundsData ?? (gameId === "lmu" ? { s1End: 1 / 3, s2End: 2 / 3 } : null));
  }, [boundsData, gameId]);

  // Fetch all laps for this track
  const { data: trackLaps = [], refetch: refetchLaps } = useQuery<TrackLap[]>({
    queryKey: ["track-laps", trackKey, gameId ?? null],
    queryFn: () => fetchTrackLaps(trackKey, gid).then((data) => data ?? []),
    staleTime: 30 * 1000,
  });

  // Use edit segments for preview when editing, otherwise use fetched sectors
  const displaySectors = editing && editSegments.length > 0 ? { segments: editSegments, totalDist: sectors?.totalDist ?? 0 } : sectors;

  const [mapSize, setMapSize] = useState<{ width: number; height: number } | null>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const observer = new ResizeObserver(([{ contentRect: { width, height } }]) => setMapSize({ width, height }));
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [outline, activeTab]);
  const photoView = outline && mapSize && mapSize.width > 0 && mapSize.height > 0 ? trackView(outline, mapSize.width, mapSize.height, zoom, pan) : null;

  useEffect(() => {
    if (!outline || !canvasRef.current) return;
    const previewSegment = activeTab === "info" ? hoveredSegments : null;
    const previewSector = activeTab === "info" ? hoveredSector : null;
    const showSectors = previewSegment == null && (previewSector != null || editingSectors || mapDisplayMode === "sectors");
    const sectorBoundsForDraw = editingSectors ? { starts: [0, editS1 / 100, editS2 / 100] } : sectorBounds ? { starts: [0, sectorBounds.s1End, sectorBounds.s2End] } : undefined;
    const sectorOverride = showSectors ? sectorBoundsForDraw : undefined;
    // While editing, every turn of a complex gets its own label so the row
    // being edited is identifiable on the map; otherwise the complex is
    // labelled once under its group name.
    drawTrack(canvasRef.current, outline, true, { sectors: showSectors ? null : displaySectors, zoom, pan, sectorOverride, perSegmentLabels: editing, highlightedSegments: previewSegment, highlightedSector: previewSector, pitLines, racingLine, edges: racingLine ? boundaries : null });
  }, [outline, pitLines, displaySectors, zoom, pan, editingSectors, editS1, editS2, mapDisplayMode, sectorBounds, activeTab, editing, hoveredSegments, hoveredSector, racingLine, boundaries, mapSize]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const currentZoom = zoomRef.current;
      const currentPan = panRef.current;
      const factor = 0.999 ** e.deltaY;
      const newZoom = Math.min(Math.max(currentZoom * factor, 0.5), 4);
      if (Math.abs(newZoom - currentZoom) < 0.001) return;

      if (newZoom <= 0.51) {
        setZoom(1);
        setPan({ x: 0, z: 0 });
        return;
      }

      const rect = canvas.getBoundingClientRect();
      const mouseX = e.clientX - rect.left;
      const mouseY = e.clientY - rect.top;
      const cx = rect.width / 2;
      const cy = rect.height / 2;
      const ratio = newZoom / currentZoom;
      setZoom(newZoom);
      setPan({
        x: mouseX - cx - (mouseX - cx - currentPan.x) * ratio,
        z: mouseY - cy - (mouseY - cy - currentPan.z) * ratio,
      });
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [outline, activeTab]);

  // Corner names carry their official turn numbers; straights are auto-numbered.
  const segDisplayNames = useMemo(() => segmentDisplayNames(editing ? editSegments : (displaySectors?.segments ?? [])), [editing, editSegments, displaySectors]);

  const corners = displaySectors?.segments.filter((s) => s.type === "corner") ?? [];
  const straights = displaySectors?.segments.filter((s) => s.type === "straight") ?? [];

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col overflow-y-auto p-4 @3xl/workspace:overflow-hidden @4xl/workspace:px-7 @4xl/workspace:pt-6 @4xl/workspace:pb-[14px]">
      {/* Header */}
      <div className="mb-4 flex shrink-0 flex-col gap-3 @3xl/workspace:flex-row @3xl/workspace:flex-wrap @3xl/workspace:items-center @4xl/workspace:mb-7">
        <div className="flex items-center gap-3 min-w-0">
          <Button
            type="button"
            variant="app-ghost"
            size="app-sm"
            onClick={onBack}
            className="shrink-0 text-app-label text-app-text-secondary hover:text-app-text rounded bg-app-surface-alt hover:bg-app-surface-hover transition-colors"
          >
            &larr; {m.common_back()}
          </Button>
          <div className="min-w-0">
            <div className="text-app-visualization-emphasis font-medium leading-tight tracking-logbook-figure text-app-text">
              {track.name}{track.variant ? ` - ${track.variant}` : ""}
            </div>
          </div>
        </div>
        {layouts.length > 1 && (
          <SearchSelect
            value={track.id}
            onChange={onLayoutChange}
            options={layouts.map((layout) => ({ value: layout.id, label: layout.variant || layout.name }))}
            ariaLabel={m.track_layout_label()}
            className="w-full @3xl/workspace:w-56"
          />
        )}
        {/* View mode tabs */}
        <Tabs value={activeTab} onValueChange={onTabChange} className="w-fit max-w-full rounded-app-card bg-app-card p-1">
          <TabsList variant="pills" className="bg-transparent p-0">
            {validTabs.map((tab) => (
              <TabsTrigger key={tab} value={tab} variant="pills" className="px-2.5 font-medium text-app-text/90 data-[active]:rounded-app-card data-[active]:bg-app-selected @3xl/workspace:px-4">
                {tab === "laps"
                  ? trackLaps.length > 0 ? `${m.label_laps()} (${trackLaps.length})` : m.label_laps()
                  : tab === "info"
                    ? m.track_detail_info_tab()
                    : tab === "leaderboard"
                      ? m.leaderboard_title()
                      : tab === "setups"
                        ? m.track_detail_setup_tab()
                        : m.trackdetail_debug_tab()}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>

      {/* Debug: full-page view with segments/sectors sidebar */}
      {activeTab === "debug" ? (
        <div className="flex shrink-0 flex-col gap-4 @3xl/workspace:min-h-0 @3xl/workspace:flex-1 @3xl/workspace:shrink @3xl/workspace:flex-row @3xl/workspace:overflow-hidden">
          <div className="min-w-0 @3xl/workspace:min-h-0 @3xl/workspace:flex-1 @3xl/workspace:overflow-auto @5xl/workspace:overflow-hidden">
            <TrackDebugPanel
              trackId={track.id}
              outline={outline}
              mapUrl={track.mapUrl}
              displaySectors={displaySectors}
              sectorBounds={editingSectors ? { s1End: editS1 / 100, s2End: editS2 / 100 } : sectorBounds}
              editingSegments={editing}
              editingSectors={editingSectors}
              trackLengthKm={track.lengthKm}
              trackCreatedAt={track.createdAt ?? undefined}
              corners={corners.length}
              straights={straights.length}
            />
          </div>
          <TrackDebugSidebar
            track={track}
            gameId={gameId}
            displaySectors={displaySectors}
            segSource={segSource}
            editing={editing}
            editSegments={editSegments}
            saving={saving}
            sectorBounds={sectorBounds}
            editingSectors={editingSectors}
            editS1={editS1}
            editS2={editS2}
            savingSectors={savingSectors}
            segDisplayNames={segDisplayNames}
            startEditing={startEditing}
            saveSegments={saveSegments}
            toggleSegType={toggleSegType}
            addSegment={addSegment}
            removeSegment={removeSegment}
            updateSegFrac={updateSegFrac}
            setEditing={setEditing}
            startEditingSectors={startEditingSectors}
            saveSectorBounds={saveSectorBounds}
            setEditingSectors={setEditingSectors}
            setEditS1={setEditS1}
            setEditS2={setEditS2}
          />
        </div>
      ) : activeTab === "leaderboard" && gameId ? (
        <div className="@3xl/workspace:min-h-0 @3xl/workspace:flex-1 @3xl/workspace:overflow-auto">
          <Leaderboard key={track.id} gameId={gameId} trackId={track.id} />
        </div>
      ) : (
        <div className="flex shrink-0 flex-col gap-4 @3xl/workspace:min-h-0 @3xl/workspace:flex-1 @3xl/workspace:shrink @3xl/workspace:overflow-hidden">
          <div className="flex flex-col gap-4 @3xl/workspace:min-h-0 @3xl/workspace:flex-1 @3xl/workspace:overflow-hidden">
            {/* Track map — reference views only; laps and setups use the full workspace. */}
            {activeTab !== "setups" && activeTab !== "laps" && (
              <div className={activeTab === "info"
                ? "grid shrink-0 grid-cols-1 content-start gap-3.5 *:first:h-[380px] *:first:overflow-hidden *:first:rounded-app-card *:first:border-0 *:first:bg-app-card @3xl/workspace:min-h-0 @3xl/workspace:flex-1 @3xl/workspace:shrink @3xl/workspace:overflow-y-auto @4xl/workspace:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] @4xl/workspace:grid-rows-[minmax(0,1fr)] @4xl/workspace:content-stretch @4xl/workspace:overflow-hidden @4xl/workspace:*:first:h-auto"
                : `flex shrink-0 flex-col gap-3 @3xl/workspace:flex-row ${isF125 ? "@3xl/workspace:h-[min(160px,35%)]" : "@3xl/workspace:h-[min(320px,45%)]"}`}>
                <TrackCanvasPanel
                  track={track}
                  gameId={gameId}
                  outline={outline}
                  photo={gameId && photoView && <TrackPhoto gameId={gameId} trackId={trackKey} view={photoView} />}
                  canvasRef={canvasRef}
                  dragging={dragging}
                  pan={pan}
                  setPan={setPan}
                  zoom={zoom}
                  setZoom={setZoom}
                  sectorBounds={sectorBounds}
                  displaySectors={displaySectors}
                  mapDisplayMode={mapDisplayMode}
                  setMapDisplayMode={setMapDisplayMode}
                  corners={corners}
                  straights={straights}
                  racingLineMode={racingLineMode}
                  setRacingLineMode={setRacingLineMode}
                  hasRacingLine={hasRacingLine}
                  hasRacingLineChoice={hasRacingLineChoice}
                />
                {activeTab === "info" && (
                  <div className="min-w-0 @4xl/workspace:min-h-0 @4xl/workspace:overflow-y-auto">
                    <TrackInfoPanel track={track} sectors={displaySectors} sectorBounds={sectorBounds} segSource={segSource} gameId={gameId} onSegmentHover={outline ? setHoveredSegments : undefined} onSectorHover={outline ? setHoveredSector : undefined} />
                  </div>
                )}
              </div>
            )}

            {/* Tab content */}
            <div className={`flex flex-col @3xl/workspace:min-h-0 @3xl/workspace:flex-1 @3xl/workspace:overflow-auto ${activeTab === "info" ? "hidden" : ""}`}>
              {/* Setups tab — no outer scroll, component handles its own */}
              {activeTab === "setups" && (
                <div className="flex-1 min-h-0">
                  {isF125 && <F125SetupsWithGuide trackId={track.id} />}
                  {isAcc && <AccTrackSetups trackId={track.id} />}
                  {hasCatalogSetups && gameId && <CatalogTrackSetups gameId={gameId} trackName={track.name} trackVariant={track.variant} trackId={track.id} SetupSettingsPanel={SetupSettingsPanel} />}
                </div>
              )}

              <div className={`@3xl/workspace:min-h-0 @3xl/workspace:flex-1 ${activeTab === "laps" ? "@3xl/workspace:overflow-hidden" : "@3xl/workspace:overflow-auto"} ${activeTab === "setups" ? "hidden" : ""}`}>

                {activeTab === "laps" && <TrackLaps track={track} laps={trackLaps} onRefresh={() => void refetchLaps()} title={m.label_laps()} />}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
