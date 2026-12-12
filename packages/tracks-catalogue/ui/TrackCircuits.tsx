import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo, type ComponentProps } from "react";
import { useTracksCatalogueHost } from "./host";
import { TRACK_CARD_GRID_CLASS, TrackCard } from "./track/TrackCard";
import { TrackListToolbar, useTrackListControls } from "./track-list-controls";
import type { TrackInfo } from "../contracts/types";

interface F125TrackCounts { trackId: string; setupCount: number; guideCount: number; guideUrl: string }

/** Per-game setup/guide counts. Supported games always report a count; unsupported ones return undefined. */
function setupCountFor(
  track: TrackInfo,
  gameId: string | null,
  isCatalogGame: boolean,
  f125ById: Record<string, F125TrackCounts>,
  accCounts: Record<string, number>,
  catalogCounts: Record<string, number>,
): number | undefined {
  if (!track.id) return undefined;
  if (gameId === "f1-2025") return f125ById[track.id]?.setupCount ?? 0;
  if (gameId === "acc") return accCounts[track.id] ?? 0;
  if (isCatalogGame) return catalogCounts[track.id] ?? 0;
  return undefined;
}

function guideCountFor(track: TrackInfo, gameId: string | null, isCatalogGame: boolean, f125ById: Record<string, F125TrackCounts>): number | undefined {
  if (!track.id) return undefined;
  if (gameId === "f1-2025") return f125ById[track.id]?.guideCount ?? 0;
  if (gameId === "acc" || isCatalogGame) return 0;
  return undefined;
}

function countTunesPerTrack<T>(tracks: TrackInfo[], tunes: T[], tuneMatchesTrack: (tune: T, track: TrackInfo) => boolean): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const t of tracks) {
    const n = tunes.filter((tune) => tuneMatchesTrack(tune, t)).length;
    if (n > 0 && t.id != null) counts[t.id] = n;
  }
  return counts;
}

function filterCircuits(circuits: TrackInfo[], query: string, countryName: (code: string) => string): TrackInfo[] {
  if (!query) return circuits;
  return circuits.filter(
    (t) =>
      t.name.toLowerCase().includes(query) ||
      t.variant.toLowerCase().includes(query) ||
      t.location.toLowerCase().includes(query) ||
      t.country.toLowerCase().includes(query) ||
      countryName(t.country).toLowerCase().includes(query),
  );
}

function UnmappedTrackButton({ track, onSelect }: { track: TrackInfo; onSelect: (track: TrackInfo) => void }) {
  const { Button, m } = useTracksCatalogueHost();
  const lapCount = track.lapCount ?? 0;
  return (
    <Button
      variant="plain"
      size="content"
      type="button"
      className="w-full border border-app-border rounded-lg p-3 bg-app-surface/30 cursor-pointer hover:border-app-border-hover text-left"
      onClick={() => onSelect(track)}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="text-app-body text-app-text-secondary">{track.name}</div>
        <span className="shrink-0 text-app-label px-1.5 py-0.5 rounded bg-app-surface-alt border border-app-border text-app-text-muted">
          {lapCount} {lapCount === 1 ? m.trackcard_lap_singular() : m.pitwindow_laps()}
        </span>
      </div>
      <div className="text-app-label text-app-text-dim">
        {track.variant} · {track.location}
      </div>
    </Button>
  );
}

function partitionByMap(tracks: TrackInfo[]): { withOutline: TrackInfo[]; withoutOutline: TrackInfo[] } {
  const withOutline: TrackInfo[] = [];
  const withoutOutline: TrackInfo[] = [];
  for (const t of tracks) (t.hasOutline || t.hasMap ? withOutline : withoutOutline).push(t);
  return { withOutline, withoutOutline };
}

function MappedTracksSection({
  tracks,
  gameId,
  onSelect,
  setupCountOf,
  guideCountOf,
}: {
  tracks: TrackInfo[];
  gameId: ComponentProps<typeof TrackCard>["gameId"];
  onSelect: (track: TrackInfo) => void;
  setupCountOf: (track: TrackInfo) => number | undefined;
  guideCountOf: (track: TrackInfo) => number | undefined;
}) {
  if (tracks.length === 0) return null;
  return (
    <div className={`mb-6 ${TRACK_CARD_GRID_CLASS}`}>
      {tracks.map((t) => (
        <TrackCard key={t.id} track={t} onSelect={onSelect} gameId={gameId} setupCount={setupCountOf(t)} guideCount={guideCountOf(t)} />
      ))}
    </div>
  );
}

function sortCircuits(circuits: TrackInfo[], sortKey: string): TrackInfo[] {
  return [...circuits].sort((a, b) => {
    if (sortKey === "laps") return (b.lapCount ?? 0) - (a.lapCount ?? 0);
    return a.name.localeCompare(b.name);
  });
}

function UnmappedTracksSection({ tracks, onSelect }: { tracks: TrackInfo[]; onSelect: (track: TrackInfo) => void }) {
  const { m } = useTracksCatalogueHost();
  if (tracks.length === 0) return null;
  return (
    <>
      <div className="text-app-label text-app-text-muted uppercase tracking-wider mb-3 mt-4">{m.trackviewer_without_outlines_title()}</div>
      <div className={TRACK_CARD_GRID_CLASS}>
        {tracks.map((t) => (
          <UnmappedTrackButton key={t.id} track={t} onSelect={onSelect} />
        ))}
      </div>
    </>
  );
}

/** The Tracks page's Circuits tab: every non-free-roam track, searchable and sortable, split into "with maps" and "without". */
export function TrackCircuits() {
  const { useNavigate, useGameId, useTracks, useCatalogTunes, useUserTunes, countryName, trackRoutePath, tuneMatchesTrack, m, operations } = useTracksCatalogueHost();
  const navigate = useNavigate();

  const gameId = useGameId();
  const { data: tracks = [], isLoading: loading } = useTracks();
  const circuits = tracks.filter((track) => track.category !== "free-roam");
  const { data: f125Tracks = [] } = useQuery<F125TrackCounts[]>({
    queryKey: ["f125-tracks", gameId],
    queryFn: operations.f125Tracks,
    enabled: gameId === "f1-2025",
  });
  const f125ById = Object.fromEntries(f125Tracks.map((t) => [t.trackId, t]));

  // Forza + AC-EVO: setup counts derived client-side from the community catalog.
  const isCatalogGame = gameId === "fm-2023" || gameId === "ac-evo";
  const { data: catalog = [] } = useCatalogTunes();
  const { data: userTunes = [] } = useUserTunes(gameId ?? undefined);
  const catalogCounts = useMemo(() => {
    if (!isCatalogGame || !gameId) return {} as Record<string, number>;
    return countTunesPerTrack(tracks, [...catalog, ...userTunes], tuneMatchesTrack);
  }, [isCatalogGame, gameId, tracks, catalog, userTunes]);
  // ACC: setup counts from the dedicated per-track endpoint.
  const { data: accCounts = {} } = useQuery<Record<string, number>>({
    queryKey: ["acc-setup-counts"],
    queryFn: operations.accSetupCounts,
    enabled: gameId === "acc",
  });

  const { search, sortKey } = useTrackListControls();

  // Selecting a track is a navigation now — the detail view is its own route.
  const handleSelectTrack = useCallback(
    (t: TrackInfo) => {
      if (!gameId || !t.id) return;
      navigate({ to: trackRoutePath(gameId, t.id) });
    },
    [navigate, gameId],
  );

  if (loading) {
    return <div className="p-4 text-app-text-dim">{m.trackviewer_loading()}</div>;
  }

  const filtered = filterCircuits(circuits, search.toLowerCase().trim(), countryName);

  const sorted = sortCircuits(filtered, sortKey);

  const { withOutline, withoutOutline } = partitionByMap(sorted);
  const setupCountOf = (t: TrackInfo) => setupCountFor(t, gameId, isCatalogGame, f125ById, accCounts, catalogCounts);
  const guideCountOf = (t: TrackInfo) => guideCountFor(t, gameId, isCatalogGame, f125ById);

  return (
    <>
      <TrackListToolbar summary={<>{withOutline.length} {m.trackviewer_with_outlines()}, {withoutOutline.length} {m.trackviewer_without_outlines_suffix()}</>} />

      {filtered.length === 0 && (
        <div className="text-app-subtext text-app-text-dim mt-6">
          {m.trackviewer_no_tracks_matching()} &ldquo;{search}&rdquo;
        </div>
      )}

      <MappedTracksSection tracks={withOutline} gameId={gameId} onSelect={handleSelectTrack} setupCountOf={setupCountOf} guideCountOf={guideCountOf} />

      <UnmappedTracksSection tracks={withoutOutline} onSelect={handleSelectTrack} />
    </>
  );
}
