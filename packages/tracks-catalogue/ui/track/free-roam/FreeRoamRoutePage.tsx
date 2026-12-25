import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import type { FreeRoamRouteKind, TimeAttackRouteResponse } from "../../../contracts/time-attack";
import type { TrackInfo } from "@raceiq/shared/racing/tracks/track-info";
import { useTracksCatalogueHost } from "../../host";
import { TrackLaps } from "../detail/TrackLaps";
import { TimeAttackRouteInfo } from "./TimeAttackRouteInfo";

const GHOST_BUTTON_CLASS = "shrink-0 text-app-label text-app-text-secondary hover:text-app-text rounded bg-app-surface-alt hover:bg-app-surface-hover transition-colors";

function BackButton({ onBack }: { onBack: () => void }) {
  const { Button, m } = useTracksCatalogueHost();
  return (
    <Button type="button" variant="app-ghost" size="app-sm" onClick={onBack} className={GHOST_BUTTON_CLASS}>
      &larr; {m.common_back()}
    </Button>
  );
}

function RouteTabs({ tab, runCount, onChange }: { tab: "info" | "runs"; runCount: number; onChange: (value: string) => void }) {
  const { Tabs, TabsList, TabsTrigger, m } = useTracksCatalogueHost();
  return (
    <Tabs value={tab} onValueChange={onChange}>
      <TabsList>
        <TabsTrigger value="info">{m.track_detail_info_tab()}</TabsTrigger>
        <TabsTrigger value="runs">{runCount > 0 ? `${m.time_attack_col_runs()} (${runCount})` : m.time_attack_col_runs()}</TabsTrigger>
      </TabsList>
    </Tabs>
  );
}

function SceneToggle({ scene, onToggle }: { scene: boolean; onToggle: () => void }) {
  const { Button, m } = useTracksCatalogueHost();
  return (
    <Button type="button" variant="app-ghost" size="app-sm" aria-pressed={scene} onClick={onToggle} className={GHOST_BUTTON_CLASS}>
      {scene ? m.track_detail_info_tab() : m.track_detail_3d_tab()}
    </Button>
  );
}

type LoadedTrack = TrackInfo & { mapUrl: string };

function RouteInfoPane({ scene, map, kind, routeId, route, track }: { scene: boolean; map: string; kind: FreeRoamRouteKind; routeId: string; route: TimeAttackRouteResponse["route"]; track: LoadedTrack }) {
  const { FreeRoamRouteScene, m } = useTracksCatalogueHost();
  if (scene) {
    return (
      <div className="min-h-[24rem] flex-1">
        <FreeRoamRouteScene map={map} kind={kind} routeId={routeId} points={route.path} leftEdge={route.leftEdge} rightEdge={route.rightEdge} />
      </div>
    );
  }
  return <TimeAttackRouteInfo route={route} mapUrl={track.mapUrl} mapAlt={m.trackdetail_map_alt({ track: track.name, variant: track.variant })} />;
}

function RouteView({
  kind,
  routeId,
  tab,
  data,
  track,
  map,
  back,
  onTabChange,
  onRefresh,
}: {
  kind: FreeRoamRouteKind;
  routeId: string;
  tab: "info" | "runs";
  data: TimeAttackRouteResponse;
  track: LoadedTrack;
  map: string;
  back: ReactNode;
  onTabChange: (value: string) => void;
  onRefresh: () => void;
}) {
  const { m } = useTracksCatalogueHost();
  const [scene, setScene] = useState(false);
  const { route, laps } = data;
  const showInfo = tab === "info" || kind === "sprint-race";

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col overflow-y-auto p-4 @3xl/workspace:overflow-hidden">
      <div className="mb-4 flex shrink-0 flex-col gap-3 @3xl/workspace:flex-row @3xl/workspace:items-center">
        <div className="flex min-w-0 items-center gap-3">
          {back}
          <div className="min-w-0 truncate text-app-heading font-semibold text-app-text">{route.name}</div>
        </div>
        {kind === "time-attack" && <RouteTabs tab={tab} runCount={laps.length} onChange={onTabChange} />}
        {showInfo && <SceneToggle scene={scene} onToggle={() => setScene((on) => !on)} />}
      </div>
      {showInfo ? (
        <RouteInfoPane scene={scene} map={map} kind={kind} routeId={routeId} route={route} track={track} />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col @3xl/workspace:overflow-hidden">
          <TrackLaps track={track} laps={laps} onRefresh={onRefresh} title={m.time_attack_col_runs()} showCommunity={false} freeRoamRuns />
        </div>
      )}
    </div>
  );
}

/**
 * One free-roam route, laid out like a circuit's track detail page: the **Info** tab shows the road map with the
 * route's facts. A Time Attack route adds a **Runs** tab with every recorded run and the same pace statistics as a
 * circuit's laps; sprint races are not recorded. Each tab has its own URL.
 */
export function FreeRoamRoutePage({ kind, routeId, tab }: { kind: FreeRoamRouteKind; routeId: string; tab: "info" | "runs" }) {
  const { getGameRoute, m, operations, trackRoutePath, useGameId, useNavigate, useParams, useTracks } = useTracksCatalogueHost();
  const gameId = useGameId();
  const navigate = useNavigate();
  const trackId = useParams({ strict: false }).trackId ?? "";
  const { data: tracks = [], isLoading: tracksLoading } = useTracks();
  const track = tracks.find((candidate) => candidate.id === trackId) ?? null;
  // The map key is the venue folder, the lowercase venue name (`Eifel` → `eifel`).
  const map = track?.name.toLowerCase() ?? "";
  const { data, isLoading, refetch } = useQuery({
    queryKey: ["free-roam-route", map, kind, routeId],
    queryFn: () => operations.freeRoamRoute(map, kind, routeId),
    enabled: map !== "",
  });

  // Routes are listed on the Tracks page's tab for their activity.
  const back = (
    <BackButton
      onBack={() => {
        if (gameId) void navigate({ to: `${getGameRoute(gameId)}/tracks/${kind}` });
      }}
    />
  );

  if (tracksLoading || isLoading) return <div className="p-4 text-app-text-dim">{m.trackviewer_loading()}</div>;
  if (!track?.mapUrl || !data) {
    return (
      <div className="flex flex-col items-start gap-3 p-4">
        {back}
        <div className="text-app-text-dim" data-testid="time-attack-route-not-found">{m.time_attack_route_not_found()}</div>
      </div>
    );
  }

  return (
    <RouteView
      kind={kind}
      routeId={routeId}
      tab={tab}
      data={data}
      track={{ ...track, mapUrl: track.mapUrl }}
      map={map}
      back={back}
      onTabChange={(value) => {
        if (gameId) void navigate({ to: `${trackRoutePath(gameId, track.id, kind)}/${routeId}${value === "runs" ? "/runs" : ""}`, replace: true });
      }}
      onRefresh={() => void refetch()}
    />
  );
}
