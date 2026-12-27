import { useQuery } from "@tanstack/react-query";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";
import { trackRoutePath } from "@raceiq/client-platform/routes/track-routes";
import { useGameId } from "@raceiq/client-platform/stores/game";
import { Button } from "@raceiq/client-ui/button";
import { useNavigate } from "@tanstack/react-router";
import { fetchFreeRoamRoutes } from "../../rpc";
import type { TrackInfo } from "@raceiq/shared/racing/tracks/track-info";
import type { FreeRoamRouteKind, TimeAttackRouteSummary } from "../../../contracts/time-attack";
import { TRACK_CARD_GRID_CLASS, TRACK_CARD_SHELL_CLASS, TrackCardVisual } from "../TrackCard";
import { useTrackListControls } from "../../track-list-controls";

/** A route's outline in world x/z, north up like the road map, with muted start and finish dots. */
function RouteOutline({ outline }: { outline: TimeAttackRouteSummary["outline"] }) {
  const xs = outline.map((point) => point.x);
  const zs = outline.map((point) => point.z);
  const minX = Math.min(...xs);
  const minZ = Math.min(...zs);
  const width = Math.max(...xs) - minX;
  const height = Math.max(...zs) - minZ;
  // Card map areas are about 3.5× wider than tall; scaling strokes to the side that fits keeps tall and wide routes equally weighted.
  const size = Math.max(width / 3.5, height, 1);
  const pad = size * 0.08;
  const start = outline[0]!;
  const finish = outline.at(-1)!;
  return (
    <svg viewBox={`${minX - pad} ${minZ - pad} ${width + pad * 2} ${height + pad * 2}`} className="size-full p-3" aria-hidden data-testid="time-attack-route-outline">
      <polyline points={outline.map((point) => `${point.x},${point.z}`).join(" ")} fill="none" stroke="var(--app-text-muted)" strokeWidth={size / 50} strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={start.x} cy={start.z} r={size / 25} fill="var(--app-surface)" stroke="var(--status-success)" strokeWidth={size / 80} />
      <circle cx={finish.x} cy={finish.z} r={size / 25} fill="var(--app-surface)" stroke="var(--status-danger)" strokeWidth={size / 80} />
    </svg>
  );
}

/**
 * Every route of one free-roam activity as a card like a circuit's: outline and length, plus for Time Attack the
 * best run and recording count. Sprint races are not recorded, so their cards carry no times.
 */
export function FreeRoamRoutes({ track, kind }: { track: TrackInfo; kind: FreeRoamRouteKind }) {
  const { search, sortKey } = useTrackListControls();
  const gameId = useGameId();
  const navigate = useNavigate();
  // The map key is the venue folder, the lowercase venue name (`Eifel` → `eifel`).
  const map = track.name.toLowerCase();
  const { data, isLoading } = useQuery({
    queryKey: ["free-roam-routes", map, kind],
    queryFn: () => fetchFreeRoamRoutes(map, kind),
  });

  if (isLoading) return <div className="p-4 text-app-text-dim">{m.trackviewer_loading()}</div>;
  const query = search.toLowerCase().trim();
  const routes = (data?.routes ?? [])
    .filter((route) => !query || route.name.toLowerCase().includes(query) || track.name.toLowerCase().includes(query))
    .sort((a, b) => (sortKey === "laps" ? b.runCount - a.runCount : 0) || a.name.localeCompare(b.name));

  return (
    <div className={TRACK_CARD_GRID_CLASS} data-testid={`free-roam-routes-${kind}`}>
      {routes.map((route) => (
        <Button
          key={route.id}
          variant="plain"
          size="content"
          type="button"
          data-testid={`free-roam-route-${route.id}`}
          className={`${TRACK_CARD_SHELL_CLASS} text-left cursor-pointer transition-all hover:border-app-border-hover hover:bg-app-surface-hover/50`}
          onClick={() => {
            if (gameId) void navigate({ to: `${trackRoutePath(gameId, track.id, kind)}/${route.id}` as never });
          }}
        >
          <TrackCardVisual
            track={{
              id: route.id,
              name: route.name,
              // The card's metadata line: best time and car once there is a run, the map and its country, then the length.
              variant: route.best ? `${m.label_best()} ${formatLapTime(route.best.totalMs / 1000)} · ${route.best.carName}` : "",
              location: track.name,
              country: track.country,
              lengthKm: Math.round(route.lengthM / 10) / 100,
              hasOutline: false,
              createdAt: null,
              cornerCount: null,
            }}
            map={<RouteOutline outline={route.outline} />}
            countLabel={kind === "sprint-race" ? null : `${route.runCount} ${route.runCount === 1 ? m.trackviewer_recording_singular() : m.trackviewer_recordings()}`}
          />
        </Button>
      ))}
    </div>
  );
}
