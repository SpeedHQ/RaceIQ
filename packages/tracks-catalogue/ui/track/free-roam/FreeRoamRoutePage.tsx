import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { FreeRoamRouteKind } from "../../../contracts/time-attack";
import { useTracksCatalogueHost } from "../../host";
import { TrackLaps } from "../detail/TrackLaps";
import { TimeAttackRouteInfo } from "./TimeAttackRouteInfo";

/**
 * One free-roam route, laid out like a circuit's track detail page: the **Info** tab shows the road map with the
 * route's facts. A Time Attack route adds a **Runs** tab with every recorded run and the same pace statistics as a
 * circuit's laps; sprint races are not recorded. Each tab has its own URL.
 */
export function FreeRoamRoutePage({ kind, routeId, tab }: { kind: FreeRoamRouteKind; routeId: string; tab: "info" | "runs" }) {
  const { Button, FreeRoamRouteScene, Tabs, TabsList, TabsTrigger, getGameRoute, m, operations, trackRoutePath, useGameId, useNavigate, useParams, useTracks } = useTracksCatalogueHost();
  const [scene, setScene] = useState(false);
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

  const back = (
    <Button
      type="button"
      variant="app-ghost"
      size="app-sm"
      onClick={() => {
        // Routes are listed on the Tracks page's tab for their activity.
        if (gameId) void navigate({ to: `${getGameRoute(gameId)}/tracks/${kind}` });
      }}
      className="shrink-0 text-app-label text-app-text-secondary hover:text-app-text rounded bg-app-surface-alt hover:bg-app-surface-hover transition-colors"
    >
      &larr; {m.common_back()}
    </Button>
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

  const { route, laps } = data;

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col overflow-y-auto p-4 @3xl/workspace:overflow-hidden">
      <div className="mb-4 flex shrink-0 flex-col gap-3 @3xl/workspace:flex-row @3xl/workspace:items-center">
        <div className="flex min-w-0 items-center gap-3">
          {back}
          <div className="min-w-0 truncate text-app-heading font-semibold text-app-text">{route.name}</div>
        </div>
        {kind === "time-attack" && (
          <Tabs
            value={tab}
            onValueChange={(value) => {
              if (gameId) void navigate({ to: `${trackRoutePath(gameId, track.id, kind)}/${routeId}${value === "runs" ? "/runs" : ""}`, replace: true });
            }}
          >
            <TabsList>
              <TabsTrigger value="info">{m.track_detail_info_tab()}</TabsTrigger>
              <TabsTrigger value="runs">{laps.length > 0 ? `${m.time_attack_col_runs()} (${laps.length})` : m.time_attack_col_runs()}</TabsTrigger>
            </TabsList>
          </Tabs>
        )}
        {(tab === "info" || kind === "sprint-race") && (
          <Button
            type="button"
            variant="app-ghost"
            size="app-sm"
            aria-pressed={scene}
            onClick={() => setScene((on) => !on)}
            className="shrink-0 text-app-label text-app-text-secondary hover:text-app-text rounded bg-app-surface-alt hover:bg-app-surface-hover transition-colors"
          >
            {scene ? m.track_detail_info_tab() : m.track_detail_3d_tab()}
          </Button>
        )}
      </div>
      {tab === "info" || kind === "sprint-race" ? (
        scene ? (
          <div className="min-h-[24rem] flex-1">
            <FreeRoamRouteScene map={map} kind={kind} routeId={routeId} points={route.path} />
          </div>
        ) : (
          <TimeAttackRouteInfo route={route} mapUrl={track.mapUrl} mapAlt={m.trackdetail_map_alt({ track: track.name, variant: track.variant })} />
        )
      ) : (
        <div className="flex min-h-0 flex-1 flex-col @3xl/workspace:overflow-hidden">
          <TrackLaps track={track} laps={laps} onRefresh={() => void refetch()} title={m.time_attack_col_runs()} showCommunity={false} />
        </div>
      )}
    </div>
  );
}
