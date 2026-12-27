import { answerRequests } from "@raceiq/test-dom";
import { routePrefixForGameId } from "@raceiq/client-platform/routes/game-routes";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { useParams } from "@tanstack/react-router";
import { LapAnalyse } from "../../src/components/analyse/LapAnalyse";
import { ChartPlotContext } from "../../src/components/chart-plot";
import { LapReplayHostProvider } from "../../src/features/lap-replay-host";
import { renderPage } from "./app-page";
import { chartDouble } from "./chart-double";
import { compareLap } from "./compare-page";
import { recordedLap, replayRoutes } from "./replay-lap";

export function analyseRoutes(laps: LapMeta[], channels?: (frame: number) => Record<string, unknown>): Record<string, unknown> {
  const { gameId, trackId, carId, processing } = laps[0]!;
  return {
    "GET /api/laps": laps,
    "GET /api/sessions": [{ id: 3, gameId, trackId, carId, processing, createdAt: "2026-12-01T12:00:00Z", lapCount: laps.length }],
    [`GET /api/track-name/${trackId}`]: () => new Response("Fixture Ring"),
    [`GET /api/car-name/${carId}`]: () => new Response("Fixture car"),
    [`GET /api/track-boundaries/${trackId}`]: () => Response.json(null),
    "GET /api/resolve-names": { trackNames: {}, carNames: {} },
    "GET /api/tunes": [],
    "GET /api/tracks": [{ id: trackId, name: "Fixture Ring" }],
    ...Object.fromEntries(["/api/acc/cars", "/api/ac-evo/cars", "/api/cars"].map((path) => [`GET ${path}`, [{ id: carId, name: "Fixture car" }]])),
    ...Object.assign({}, ...laps.map((lap) => replayRoutes(recordedLap(lap.id, lap.gameId as GameId, channels)))),
  };
}

function AnalysePage() {
  const { _splat } = useParams({ strict: false }) as { _splat: string };
  return (
    <LapReplayHostProvider><ChartPlotContext value={chartDouble}>
      <LapAnalyse sessionId={3} initialLapId={Number(_splat.split("/").at(-1))} />
    </ChartPlotContext></LapReplayHostProvider>
  );
}

/** Opens lap 7 of session 3 the way a link from the sessions page does. */
export async function openAnalyse({ gameId = "acc", laps = [compareLap(7, { gameId }), compareLap(8, { gameId })], routes, settings, channels }: {
  gameId?: GameId; laps?: LapMeta[]; routes?: Record<string, unknown>; settings?: Record<string, unknown>; channels?: (frame: number) => Record<string, unknown>;
} = {}) {
  const calls = answerRequests({ ...analyseRoutes(laps, channels), ...routes } as never);
  const page = await renderPage(AnalysePage, { path: `/${routePrefixForGameId(gameId)}/sessions/3/replay/${laps[0]!.id}`, gameId, settings });
  return { ...page, calls };
}
