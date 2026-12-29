import { useState, type ComponentType, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import type { FreeRoamRouteKind, TimeAttackRouteResponse } from "../../../contracts/time-attack";
import type { TrackInfo } from "@raceiq/shared/racing/tracks/track-info";
import { useTracks } from "@raceiq/client-platform/hooks/catalog-queries";
import { m } from "@raceiq/client-platform/messages";
import { trackRoutePath } from "@raceiq/client-platform/routes/track-routes";
import { getGameRoute, useGameId } from "@raceiq/client-platform/stores/game";
import { Button } from "@raceiq/client-ui/button";
import { Tabs, TabsList, TabsTrigger } from "@raceiq/client-ui/tabs";
import { useNavigate, useParams } from "@tanstack/react-router";
import { GamePackNotice } from "../../GamePackNotice";
import { fetchFreeRoamRoute } from "../../rpc";
import { TrackLaps } from "../detail/TrackLaps";
import { TimeAttackRouteInfo } from "./TimeAttackRouteInfo";

const GHOST_BUTTON_CLASS = "shrink-0 text-app-label text-app-text-secondary hover:text-app-text rounded bg-app-surface-alt hover:bg-app-surface-hover transition-colors";

function BackButton({ onBack }: { onBack: () => void }) {
  return (
    <Button type="button" variant="app-ghost" size="app-sm" onClick={onBack} className={GHOST_BUTTON_CLASS}>
      &larr; {m.common_back()}
    </Button>
  );
}

function RouteTabs({ tab, runCount, onChange }: { tab: "info" | "runs"; runCount: number; onChange: (value: string) => void }) {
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
  return (
    <Button type="button" variant="app-ghost" size="app-sm" aria-pressed={scene} onClick={onToggle} className={GHOST_BUTTON_CLASS}>
      {scene ? m.track_detail_info_tab() : m.track_detail_3d_tab()}
    </Button>
  );
}

type RoadEdge = readonly { x: number; y: number; z: number }[];

/** The game's 3D scenery around one route; the page's route supplies it because the replay feature depends on this one. */
type FreeRoamRouteSceneComponent = ComponentType<{
  map: string;
  kind: FreeRoamRouteKind;
  routeId: string;
  points: readonly { x: number; z: number }[];
  leftEdge: RoadEdge;
  rightEdge: RoadEdge;
  labels: Readonly<Record<"loading" | "not-found" | "unavailable" | "error", string>>;
}>;

const FREE_ROAM_GAME = "AC EVO";


function RouteInfoPane({ FreeRoamRouteScene, scene, map, kind, routeId, route, track }: { FreeRoamRouteScene: FreeRoamRouteSceneComponent; scene: boolean; map: string; kind: FreeRoamRouteKind; routeId: string; route: TimeAttackRouteResponse["route"]; track: TrackInfo }) {
  if (scene) {
    return (
      <div className="min-h-[24rem] flex-1">
        <FreeRoamRouteScene
          map={map}
          kind={kind}
          routeId={routeId}
          points={route.path}
          leftEdge={route.leftEdge}
          rightEdge={route.rightEdge}
          labels={{
            loading: m.spectate_track_scene_loading({ game: FREE_ROAM_GAME }),
            "not-found": m.free_roam_scene_not_found({ game: FREE_ROAM_GAME }),
            unavailable: m.free_roam_scene_unavailable({ game: FREE_ROAM_GAME }),
            error: m.free_roam_scene_error({ game: FREE_ROAM_GAME }),
          }}
        />
      </div>
    );
  }
  return <TimeAttackRouteInfo route={route} mapUrl={track.mapUrl ?? null} mapAlt={m.trackdetail_map_alt({ track: track.name, variant: track.variant })} />;
}

function RouteView({
  FreeRoamRouteScene,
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
  FreeRoamRouteScene: FreeRoamRouteSceneComponent;
  kind: FreeRoamRouteKind;
  routeId: string;
  tab: "info" | "runs";
  data: TimeAttackRouteResponse;
  track: TrackInfo;
  map: string;
  back: ReactNode;
  onTabChange: (value: string) => void;
  onRefresh: () => void;
}) {
  const gameId = useGameId();
  const [scene, setScene] = useState(false);
  const { route, laps } = data;
  const showInfo = tab === "info" || kind === "sprint-race";

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col overflow-y-auto p-4 @3xl/workspace:overflow-hidden">
      <GamePackNotice gameId={gameId} className="mb-4" />
      <div className="mb-4 flex shrink-0 flex-col gap-3 @3xl/workspace:flex-row @3xl/workspace:items-center">
        <div className="flex min-w-0 items-center gap-3">
          {back}
          <div className="min-w-0 truncate text-app-heading font-semibold text-app-text">{route.name}</div>
        </div>
        {kind === "time-attack" && <RouteTabs tab={tab} runCount={laps.length} onChange={onTabChange} />}
        {showInfo && <SceneToggle scene={scene} onToggle={() => setScene((on) => !on)} />}
      </div>
      {showInfo ? (
        <RouteInfoPane FreeRoamRouteScene={FreeRoamRouteScene} scene={scene} map={map} kind={kind} routeId={routeId} route={route} track={track} />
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
export function FreeRoamRoutePage({ kind, routeId, tab, FreeRoamRouteScene }: { kind: FreeRoamRouteKind; routeId: string; tab: "info" | "runs"; FreeRoamRouteScene: FreeRoamRouteSceneComponent }) {
  const gameId = useGameId();
  const navigate = useNavigate();
  const trackId = (useParams({ strict: false }) as { trackId?: string }).trackId ?? "";
  const { data: tracks = [], isLoading: tracksLoading } = useTracks();
  const track = tracks.find((candidate) => candidate.id === trackId) ?? null;
  // The map key is the venue folder, the lowercase venue name (`Eifel` → `eifel`).
  const map = track?.name.toLowerCase() ?? "";
  const { data, isLoading, refetch } = useQuery({
    queryKey: ["free-roam-route", map, kind, routeId],
    queryFn: () => fetchFreeRoamRoute(map, kind, routeId),
    enabled: map !== "",
  });

  // Routes are listed on the Tracks page's tab for their activity.
  const back = (
    <BackButton
      onBack={() => {
        if (gameId) void navigate({ to: `${getGameRoute(gameId)}/tracks/${kind}` as never });
      }}
    />
  );

  if (tracksLoading || isLoading) return <div className="p-4 text-app-text-dim">{m.trackviewer_loading()}</div>;
  if (!track || !data) {
    return (
      <div className="flex flex-col items-start gap-3 p-4">
        {back}
        <div className="text-app-text-dim" data-testid="time-attack-route-not-found">{m.time_attack_route_not_found()}</div>
      </div>
    );
  }

  return (
    <RouteView
      FreeRoamRouteScene={FreeRoamRouteScene}
      kind={kind}
      routeId={routeId}
      tab={tab}
      data={data}
      track={track}
      map={map}
      back={back}
      onTabChange={(value) => {
        if (gameId) void navigate({ to: `${trackRoutePath(gameId, track.id, kind)}/${routeId}${value === "runs" ? "/runs" : ""}` as never, replace: true });
      }}
      onRefresh={() => void refetch()}
    />
  );
}
