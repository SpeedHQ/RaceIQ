import type { ComponentProps, ReactNode } from "react";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { TracksCatalogueProvider } from "@raceiq/tracks-catalogue/ui";
import type { TracksCatalogueHost, TracksCatalogueOperations, CatalogueNavigate, TrackOutline, SectorBounds, SourcedTrackSectors, TrackLap, TimeAttackRoutesResponse, TimeAttackRouteResponse, RoadChartIndex } from "@raceiq/tracks-catalogue/contracts";
import type { TrackBoundaries } from "@raceiq/shared/racing/tracks/track-info";
import type { ResolvedTrackGuide } from "@raceiq/shared/racing/tracks/guide/types";
import { AppInput } from "@raceiq/client-ui/AppInput";
import { Button } from "@raceiq/client-ui/button";
import { Card } from "@raceiq/client-ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@raceiq/client-ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@raceiq/client-ui/table";
import { SortableTableHead } from "@raceiq/client-ui/sortable-table-head";
import { InfoTooltip } from "@raceiq/client-ui/InfoTooltip";
import { ConsistencyCard } from "@/components/ConsistencyCard";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import { SearchMultiSelect } from "@raceiq/client-ui/SearchMultiSelect";
import { SetupSettingsPanel } from "@raceiq/setups/ui";
import { AccTrackGuide, AccTrackSetups } from "@/components/acc/AccTrackSetups";
import { TyreCompoundIcon } from "@/components/TyreCompoundIcon";
import { ToggleGroup03 } from "@raceiq/client-ui/toggle-group-03";
import { F125TrackGuide } from "@/components/f1/f125/TrackGuide";
import { F125SetupsWithGuide } from "@/components/f1/f125/TrackSetups";
import { F125Leaderboard } from "@/components/f1/F125Leaderboard";
import { OnlineCommunityLaps } from "@raceiq/online/ui"
import { ProcessingStatus } from "@/components/ProcessingStatus";
import { useCatalogTunes, useUserTunes, useLaptimes } from "@raceiq/client-platform/hooks/tunes";
import { useTracks, useResolveNames } from "@raceiq/client-platform/hooks/catalog-queries";
import { useBulkDeleteLaps } from "@raceiq/client-platform/hooks/laps";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { useGameId, getGameRoute } from "@raceiq/client-platform/stores/game";
import { countryName } from "@/lib/country-names";
import { trackRoutePath, tracksIndexPath } from "@raceiq/client-platform/routes/track-routes";
import { tuneMatchesTrack, tracksMatch } from "@/lib/track-match";
import { parseUtcTimestamp } from "@raceiq/frontend-pure/utc-date";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { storedLapsSectorCount } from "@raceiq/client-platform/format/lap-sectors";
import { drawTrack } from "@raceiq/client-platform/canvas/draw-track";
import { getSemanticCanvasContext } from "@raceiq/scene-3d/rendering/css-canvas";
import { SECTOR_COLOR_VARS, TRACK_CORNER_COLOR_VARS, TRACK_STRAIGHT_COLOR_VARS, VISUALIZATION_COLOR_VARS } from "@raceiq/scene-3d/colors";
import { isDevelopment } from "@/lib/env";
import { m } from "@raceiq/client-platform/messages";
import { getLocale } from "@raceiq/client-platform/runtime";
import { client } from "@/lib/rpc";
import { FreeRoamRouteScene as FreeRoamRouteSceneView } from "@raceiq/lap-replay/ui";

interface RoadChartRpc {
  "evo-scene": { "road-chart": { $get: (args: { query: { map: string } }) => Promise<Response> } };
}
interface GameInstallRpc {
  "game-installs": { ":game": { $get: (args: { param: { game: string } }) => Promise<Response> } };
}

const operations: TracksCatalogueOperations = {
  outline: (id, gameId) => client.api["track-outline"][":trackId"]
    .$get({ param: { trackId: encodeURIComponent(id) }, query: { gameId: gameId ?? undefined } })
    .then((r) => r.json() as unknown as TrackOutline),
  sectors: (id, gameId) => client.api["track-sectors"][":trackId"]
    .$get({ param: { trackId: encodeURIComponent(id) }, query: { gameId } })
    .then((r) => r.json() as unknown as SourcedTrackSectors | null),
  sectorBounds: (id, gameId) => client.api["track-sector-boundaries"][":trackId"]
    .$get({ param: { trackId: encodeURIComponent(id) }, query: { gameId } })
    .then((r) => r.json() as unknown as SectorBounds | null),
  laps: (id, gameId) => {
    const request = { param: { trackId: encodeURIComponent(id) }, query: { gameId: gameId ?? undefined } };
    return client.api.tracks[":trackId"]["all-laps"].$get(request)
      .then((r) => r.json() as unknown as TrackLap[] | null);
  },
  guide: (id, gameId) => {
    const request = { param: { trackId: encodeURIComponent(id) }, query: { gameId: gameId ?? undefined } };
    return client.api["track-guide"][":trackId"].$get(request)
      .then((r) => r.json() as unknown as ResolvedTrackGuide | null);
  },
  saveSegments: (id, gameId, segments) => {
    const request = { param: { trackId: encodeURIComponent(id) }, query: { gameId }, json: { segments } };
    return client.api.tracks[":trackId"].segments.$put(request);
  },
  saveSectorBounds: (id, gameId, bounds) => {
    const request = { param: { trackId: encodeURIComponent(id) }, query: { gameId }, json: { s1End: bounds.s1End, s2End: bounds.s2End } };
    return client.api["track-sector-boundaries"][":trackId"].$put(request);
  },
  boundaries: (id, gameId) => client.api["track-boundaries"][":trackId"]
    .$get({ param: { trackId: encodeURIComponent(id) }, query: { gameId: gameId ?? undefined } })
    .then((r) => r.ok ? (r.json() as unknown as TrackBoundaries) : null),
  freeRoamRoutes: (map, kind) => client.api["ac-evo"]["free-roam"][":map"].routes[":kind"]
    .$get({ param: { map, kind } })
    .then((r) => r.json() as Promise<TimeAttackRoutesResponse>),
  freeRoamRoute: (map, kind, routeId) => client.api["ac-evo"]["free-roam"][":map"].routes[":kind"][":routeId"]
    .$get({ param: { map, kind, routeId } })
    .then((r) => r.ok ? (r.json() as Promise<TimeAttackRouteResponse>) : null),
  // The scene routes are mounted under a wildcard source segment, so AppType has no typed path for this one.
  roadChartIndex: (map) => (client.api.replay as unknown as RoadChartRpc)["evo-scene"]["road-chart"]
    .$get({ query: { map } })
    .then((r) => r.ok ? (r.json() as unknown as RoadChartIndex) : Promise.reject(new Error(`HTTP ${r.status}`))),
  evoSceneAvailable: () => (client.api.replay as unknown as GameInstallRpc)["game-installs"][":game"]
    .$get({ param: { game: "ac-evo" } })
    .then(async (r) => r.ok && (await r.json() as { detected: boolean }).detected),
};

function useCatalogueNavigate(): CatalogueNavigate {
  const navigate = useNavigate();
  return (options) => navigate(options);
}
function useCatalogueParams() {
  const params = useParams({ strict: false });
  return { trackId: "trackId" in params && typeof params.trackId === "string" ? params.trackId : undefined };
}
function useSetupSearch() {
  const search = useSearch({ strict: false });
  return { setup: "setup" in search && typeof search.setup === "string" ? search.setup : undefined };
}
function useSelectSetup() {
  const navigate = useNavigate();
  return (id: string) => { void navigate({ to: ".", search: (previous) => ({ ...previous, setup: id }), replace: true }); };
}
const FREE_ROAM_GAME = "AC EVO";
function FreeRoamRouteScene(props: Omit<ComponentProps<typeof FreeRoamRouteSceneView>, "labels">) {
  return (
    <FreeRoamRouteSceneView
      {...props}
      labels={{
        loading: m.spectate_track_scene_loading({ game: FREE_ROAM_GAME }),
        "not-found": m.free_roam_scene_not_found({ game: FREE_ROAM_GAME }),
        unavailable: m.free_roam_scene_unavailable({ game: FREE_ROAM_GAME }),
        error: m.free_roam_scene_error({ game: FREE_ROAM_GAME }),
      }}
    />
  );
}
const host: TracksCatalogueHost = {
  m, AppInput, Button, Card, Tabs, TabsContent, TabsList, TabsTrigger,
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow, SortableTableHead,
  InfoTooltip, ConsistencyCard, SearchSelect, SearchMultiSelect, SetupSettingsPanel, TyreCompoundIcon, ToggleGroup03,
  AccTrackGuide, AccTrackSetups, F125TrackGuide, F125SetupsWithGuide, F125Leaderboard, OnlineCommunityLaps, FreeRoamRouteScene,
  useTracks, useResolveNames, useCatalogTunes, useUserTunes, useLaptimes, useBulkDeleteLaps, ProcessingStatus,
  useGameId, useUnits, useNavigate: useCatalogueNavigate, useParams: useCatalogueParams, useSetupSearch, useSelectSetup,
  countryName, trackRoutePath, tracksIndexPath, getGameRoute, tuneMatchesTrack, tracksMatch,
  parseUtcTimestamp, formatLapTime, storedLapsSectorCount, drawTrack, getSemanticCanvasContext,
  SECTOR_COLOR_VARS, TRACK_CORNER_COLOR_VARS, TRACK_STRAIGHT_COLOR_VARS, VISUALIZATION_COLOR_VARS,
  isDevelopment, getLocale, queryKeys, operations,
};
export function TracksCatalogueHostProvider({ children }: { children: ReactNode }) {
  return <TracksCatalogueProvider host={host}>{children}</TracksCatalogueProvider>;
}
