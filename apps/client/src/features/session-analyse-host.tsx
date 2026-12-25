import type { ReactNode } from "react";
import { SessionAnalyseProvider } from "@raceiq/session-analyse/ui";
import type { SessionAnalyseHost, SessionCarImage } from "@raceiq/session-analyse/contracts";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { LineSpreadTrace } from "@raceiq/analysis-core/racing/laps/consistency-types";
import { Button } from "@raceiq/client-ui/button";
import { Badge } from "@raceiq/client-ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import { LapAnalyse } from "@/components/analyse/LapAnalyse";
import { TireGrid } from "@/components/telemetry/TireGrid";
import { CORNERS, CoachingTrackMap, CoachingTraceChart, CornerBars, IssuePill, METRICS, SectorDetailView, SectorMap, TrackFocusView, bandColor, buildSectorRanges, metricDisplayValue, sectorIndexForTelemetryIndex, tuneMetricValue, tuneMetricsFor } from "@raceiq/setups/ui";
import { IRacingIncidentReport } from "@/components/iracing/IRacingIncidentReport";
import { LapTimeChart } from "@/components/LapTimeChart";
import { useDashboardCar } from "@raceiq/client-platform/hooks/dashboard-cars";
import { useSessionRecapWithEvidence, useSessions } from "@raceiq/client-platform/hooks/session-queries";
import { useLapInsights, useSessionLaps } from "@raceiq/client-platform/hooks/laps";
import { useAlignedTelemetry } from "@raceiq/client-platform/hooks/aligned-telemetry";
import { useLapIssues } from "@raceiq/client-platform/hooks/tunes";
import { useCarName, useResolveNames, useTirePressureOptimal } from "@raceiq/client-platform/hooks/catalog-queries";
import { useTrackCorners, useTrackName, useTrackOutline, useTrackSectorBoundaries } from "@raceiq/client-platform/hooks/track-queries";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { useLapRacingLines, usePersonalRacingLine } from "@/hooks/racing-line";
import { getGameRoute, useGameId } from "@raceiq/client-platform/stores/game";
import { client } from "@/lib/rpc";
import { rpcJson } from "@raceiq/client-platform/rpc/rpc-json";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";

function useSessionCarImage(gameId: GameId | null | undefined, carId: string | null | undefined): SessionCarImage | undefined {
  const car = useDashboardCar(gameId, carId, Boolean(gameId && carId));
  const url = car?.imageUrl || car?.specs?.imageUrl;
  return url ? { url, studio: car?.studioImage } : undefined;
}

const sessionAnalyseHost: SessionAnalyseHost = {
  m, Button, Badge, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
  SearchSelect, LapAnalyse, IRacingIncidentReport, LapTimeChart, TireGrid, SectorDetailView, SectorMap, TrackFocusView, CoachingTrackMap, CoachingTraceChart, IssuePill, CornerBars,
  CORNERS, METRICS, bandColor, buildSectorRanges, sectorIndexForTelemetryIndex, metricDisplayValue, tuneMetricValue, tuneMetricsFor,
  useGameId, useSessions, useSessionLaps, useAlignedTelemetry, useLapIssues, useSessionRecap: useSessionRecapWithEvidence, useLapInsights, useTrackOutline, useTrackCorners, useTrackSectorBoundaries, useTirePressureOptimal, useUnits, usePersonalRacingLine, useLapRacingLines,
  useCarName, useCarImage: useSessionCarImage, useTrackName, useResolveNames, getGameRoute, formatLapTime,
  fetchReviewLaps: async (gameId, trackId, carId, limit) => rpcJson<LapMeta[]>(await client.api.laps.review.$get({ query: { gameId, trackId, carId, limit: String(limit) } })),
  fetchSessionLineSpread: async (gameId, sessionId, lapIds) => rpcJson<LineSpreadTrace>(await client.api.laps["review-line-spread"].$get({ query: { gameId, sessionId: String(sessionId), lapIds: lapIds.join(",") } })),
};

export function SessionAnalyseHostProvider({ children }: { children: ReactNode }) {
  return <SessionAnalyseProvider host={sessionAnalyseHost}>{children}</SessionAnalyseProvider>;
}
