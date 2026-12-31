import { useEffect, type ReactNode } from "react";
import { useTracks } from "@raceiq/client-platform/hooks/catalog-queries";
import { m } from "@raceiq/client-platform/messages";
import { tracksIndexPath } from "@raceiq/client-platform/routes/track-routes";
import { getGameRoute, useGameId } from "@raceiq/client-platform/stores/game";
import { Tabs, TabsList, TabsTrigger } from "@raceiq/client-ui/tabs";
import { useNavigate } from "@tanstack/react-router";
import { GamePackNotice } from "./GamePackNotice";
import { FreeRoamHero } from "./track/FreeRoamHero";
import { FreeRoamRoutes } from "./track/free-roam/FreeRoamRoutes";
import { TRACK_CARD_GRID_CLASS } from "./track/TrackCard";
import { TrackListControlsProvider, TrackListToolbar } from "./track-list-controls";
import type { FreeRoamRouteKind } from "../contracts/time-attack";

export type TrackViewerTab = "circuits" | FreeRoamRouteKind;

/**
 * TrackViewer — the Tracks page layout. A game with free-roam maps shows them as cards on top, then **Circuits**,
 * **Time Attack** and **Sprints** tabs. Each tab is a child route rendered as `children`, so switching tabs
 * re-renders only the content below; the free-roam cards stay mounted. A game without free roam shows circuits only.
 */
export function TrackViewer({ tab, children }: { tab: TrackViewerTab; children: ReactNode }) {
  const navigate = useNavigate();
  const gameId = useGameId();
  const { data: tracks = [], isLoading } = useTracks();
  const freeRoam = tracks.filter((track) => track.category === "free-roam");
  const heroes = freeRoam.flatMap((track) => (track.mapUrl ? [{ track, mapUrl: track.mapUrl }] : []));

  if (isLoading) return <div className="p-4 text-app-text-dim">{m.trackviewer_loading()}</div>;

  return (
    // Reserve the scrollbar's space on every tab: a short tab (Sprints) has no scrollbar, which would otherwise widen the grid and resize the cards.
    <div className="px-7 pt-6 pb-[14px] @max-[585px]/workspace:px-4 overflow-auto h-full [scrollbar-gutter:stable]">
      <GamePackNotice gameId={gameId} className="mb-4" />
      <TrackListControlsProvider>
        {freeRoam.length > 0 && (
          <>
            {heroes.length > 0 && (
              <div className={`mb-4 ${TRACK_CARD_GRID_CLASS}`}>
                {heroes.map(({ track, mapUrl }) => (
                  <FreeRoamHero key={track.id} track={track} mapUrl={mapUrl} />
                ))}
              </div>
            )}
            <Tabs
              value={tab}
              onValueChange={(value) => {
                if (gameId) void navigate({ to: `${getGameRoute(gameId)}/tracks${value === "circuits" ? "" : `/${value}`}` as never });
              }}
              className="mb-3"
            >
              <TabsList>
                <TabsTrigger value="circuits">{m.trackviewer_tab_circuits()}</TabsTrigger>
                <TabsTrigger value="time-attack">{m.track_free_roam_tab_time_attack()}</TabsTrigger>
                <TabsTrigger value="sprint-race">{m.trackviewer_tab_sprints()}</TabsTrigger>
              </TabsList>
            </Tabs>
          </>
        )}
        {/* A game without free roam has circuits only, whatever the URL says. */}
        {freeRoam.length > 0 || tab === "circuits" ? children : <CircuitsRedirect />}
      </TrackListControlsProvider>
    </div>
  );
}

function CircuitsRedirect() {
  const navigate = useNavigate();
  const gameId = useGameId();
  useEffect(() => {
    if (gameId) void navigate({ to: tracksIndexPath(gameId) as never, replace: true });
  }, [gameId]);
  return null;
}

/** One free-roam activity tab: the routes of that kind on every free-roam map, filtered and sorted by the shared search and sort. */
export function FreeRoamRouteTab({ kind }: { kind: FreeRoamRouteKind }) {
  const { data: tracks = [] } = useTracks();
  const freeRoam = tracks.filter((track) => track.category === "free-roam");
  return (
    <>
      <TrackListToolbar />
      <div className="flex flex-col gap-4">
        {freeRoam.map((track) => (
          <section key={track.id}>
            {freeRoam.length > 1 && <div className="mb-2 text-app-label uppercase tracking-wider text-app-text-muted">{track.name}</div>}
            <FreeRoamRoutes track={track} kind={kind} />
          </section>
        ))}
      </div>
    </>
  );
}
