import { useCallback } from "react";
import { useTracks } from "@raceiq/client-platform/hooks/catalog-queries";
import { m } from "@raceiq/client-platform/messages";
import { trackRoutePath, tracksIndexPath } from "@raceiq/client-platform/routes/track-routes";
import { useGameId } from "@raceiq/client-platform/stores/game";
import { useNavigate, useParams } from "@tanstack/react-router";
import { GamePackNotice } from "../GamePackNotice";
import { FreeRoamDetail } from "./FreeRoamDetail";
import type { SetupSettingsPanelComponent } from "./CatalogTrackSetups";
import { TrackDetail } from "./TrackDetail";

/**
 * Renders a track's detail view for a tab route.
 *
 * Every `/<game>/tracks/<trackId>/<tab>` route renders this with its own tab —
 * the URL is the single source of truth for which tab is open, so back/forward
 * work per tab and any tab can be linked to directly.
 */
export function TrackDetailRoute({ tab, SetupSettingsPanel }: { tab: string; SetupSettingsPanel: SetupSettingsPanelComponent }) {
  const navigate = useNavigate();
  const gameId = useGameId();
  const params = useParams({ strict: false }) as { trackId?: string };
  const trackKey = params.trackId ?? "";
  const { data: tracks = [], isLoading } = useTracks();
  const track = tracks.find((t) => t.id === trackKey) ?? null;

  const onTabChange = useCallback(
    (next: string) => {
      if (!gameId) return;
      const routeKey = track?.id ?? trackKey;
      if (!routeKey) return;
      navigate({ to: trackRoutePath(gameId, routeKey, next) as never, replace: true });
    },
    [navigate, gameId, trackKey, track?.id],
  );

  const onLayoutChange = useCallback(
    (trackId: string) => {
      if (gameId && trackId) navigate({ to: trackRoutePath(gameId, trackId, tab) as never });
    },
    [navigate, gameId, tab],
  );

  const onBack = useCallback(() => {
    if (!gameId) return;
    navigate({ to: tracksIndexPath(gameId) as never });
  }, [navigate, gameId]);

  if (isLoading) return <div className="p-4 text-app-text-dim">{m.trackviewer_loading()}</div>;
  if (!track) return <div className="p-4 text-app-text-dim">{m.trackdetailroute_not_found()}</div>;

  if (track.category === "free-roam" && track.mapUrl) return <FreeRoamDetail track={{ ...track, mapUrl: track.mapUrl }} onBack={onBack} />;
  const layouts = tracks.filter((candidate) => candidate.name === track.name && candidate.category !== "free-roam");
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <GamePackNotice gameId={gameId} className="mx-4 mt-4" />
      <div className="min-h-0 flex-1">
        <TrackDetail key={track.id} track={track} onBack={onBack} tab={tab} onTabChange={onTabChange} layouts={layouts} onLayoutChange={onLayoutChange} SetupSettingsPanel={SetupSettingsPanel} />
      </div>
    </div>
  );
}
