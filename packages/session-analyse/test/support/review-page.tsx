import { controlLabels, renderWithQueries, testQueryClient } from "@raceiq/test-dom";
import { encodeAlignedLapSet } from "@raceiq/analysis-core/racing/laps/alignment/codec";
import type { AlignedLapSet, AlignedLapTrace } from "@raceiq/analysis-core/racing/laps/alignment/types";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { gameIdForRoutePrefix } from "@raceiq/client-platform/routes/game-routes";
import { GameRouteProvider } from "@raceiq/client-platform/stores/game";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta, SessionMeta, SessionRecap } from "@raceiq/shared/racing/sessions/types";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import type { ComponentType } from "react";
import { validateAnalyseSearch } from "../../contracts/search";
import { AnalyseRoute } from "../../ui/AnalyseRoute";
import type { SessionAiChatProps } from "../../ui/SessionChat";

initGameAdapters();

const processing = { state: "ready", stage: null, error: null } as const;
const SESSION_ID = 7;

export function lapMeta(id: number, extra: Partial<LapMeta> = {}): LapMeta {
  return {
    processing, id, sessionId: SESSION_ID, lapNumber: id % 100, lapTime: 90 + (id % 100), isValid: true, classification: null,
    createdAt: "2026-12-01T12:00:00Z", carId: "1", trackId: "2", ...extra,
  };
}

export function sessionRecap(extra: Partial<SessionRecap> = {}): SessionRecap {
  return {
    sessionId: SESSION_ID, gameId: "acc", carName: "Fixture car", trackName: "Fixture Ring", carId: "1", trackId: "2", createdAt: "2026-12-01T12:00:00Z",
    lapsValid: 3, lapsTotal: 4, bestLapSec: 91.234, bestLapId: 101, timeOnTrackSec: 600, distanceM: 20_000, sparkline: [],
    theoretical: { bestSectorTimes: [30, 30, 31], sumSec: 91, deltaToBestSec: 0.234 }, sectorStarts: [0, 0.3, 0.6], improvementSec: 1,
    consistency: { stdDevSec: 0.5, rating: 4 }, personalBest: null,
    sectors: [1, 2, 3].map((index) => ({ index, bestLapSec: 30 + index / 10, sessionBestSec: 30, status: "lost" as const })) as SessionRecap["sectors"],
    ...extra,
  };
}

/** A straight 100 m lap of 11 samples; every tire channel reads the sample number, plus the wheel's place in FL, FR, RL, RR. */
function trace(lap: LapMeta): AlignedLapTrace {
  const values = Array.from({ length: 11 }, (_, index) => index);
  const floats = (map: (value: number) => number = (value) => value) => new Float32Array(values.map(map));
  const wheels = () => ({ FL: floats(), FR: floats((value) => value + 1), RL: floats((value) => value + 2), RR: floats((value) => value + 3) });
  const averages = { FL: 1, FR: 2, RL: 3, RR: 4 };
  return {
    lapId: lap.id, lapNumber: lap.lapNumber, lapTime: lap.lapTime, isValid: lap.isValid, frac: floats((value) => value / 10), sourceIndices: new Uint32Array(values.map((value) => value * 10)),
    speedMps: floats((value) => 30 + value), throttle: floats(() => 1), brake: floats(() => 0), steer: floats(() => 0), rpm: floats(() => 5000), gear: new Uint8Array(values.map(() => 3)),
    positionX: floats((value) => value * 10), positionY: floats(() => 0), positionZ: floats((value) => value), yaw: floats(() => 0), elapsedTimeS: floats((value) => value * 9), fuel: floats(() => 20),
    tireWear: { FL: floats(() => 0.1), FR: floats(() => 0.2), RL: floats(() => 0.3), RR: floats(() => 0.4) }, tireTemp: wheels(), tireCoreTemp: null, tireCarcassTemp: null, tirePressure: wheels(), brakeTemp: wheels(), suspTravel: null, combinedSlip: null,
    balanceDeg: null, latG: null, longG: null, tireAverages: averages, pressureAverages: averages, brakeTempAverages: averages, sectorTimes: [30, 30, 31], sectorStarts: [0.3, 0.6],
  };
}

export function alignedLaps(laps: LapMeta[]): AlignedLapSet {
  const values = Array.from({ length: 11 }, (_, index) => index);
  return {
    distanceMeters: new Float32Array(values.map((value) => value * 10)), distanceFractions: new Float32Array(values.map((value) => value / 10)),
    nominalSpanMeters: 100, distanceStartMeters: 0, distanceEndMeters: 100, stepMeters: 10, referenceLapId: laps[0]!.id, laps: laps.map(trace),
  };
}

/** What the server answers for one recorded session with these laps. */
export function sessionRoutes(laps: LapMeta[], extra: Record<string, object> = {}): Record<string, object> {
  const session: SessionMeta = { processing, id: SESSION_ID, carId: "1", trackId: "2", createdAt: "2026-12-01T12:00:00Z", lapCount: laps.length };
  return {
    "GET /api/sessions": [session],
    "GET /api/laps": laps,
    "GET /api/laps/review": [],
    "GET /api/track-name/2": () => new Response("Fixture Ring"),
    "GET /api/car-name/1": () => new Response("Fixture car"),
    "POST /api/resolve-names": { trackNames: {}, carNames: {} },
    [`GET /api/sessions/${SESSION_ID}/recap`]: sessionRecap(),
    [`GET /api/sessions/${SESSION_ID}/stints`]: { stints: [] },
    [`GET /api/sessions/${SESSION_ID}/stint-lap-metrics`]: { laps: [] },
    "POST /api/laps/aligned-telemetry": ({ body }: { body: { ids: number[] } }) => encodeAlignedLapSet(alignedLaps(laps.filter((lap) => body.ids.includes(lap.id)))),
    ...extra,
  };
}

const AiChat = ({ lapId, trackName, carName }: SessionAiChatProps) => <p>{`Chat about lap ${lapId}, ${trackName}, ${carName}`}</p>;
const LapAnalyse = () => <p>Single lap replay</p>;

/** Opens an address with the session analyse pages at the app's addresses; every other address renders nothing. */
export async function openReview(address: string, views: Record<string, ComponentType> = {}, gameId: GameId = "acc") {
  const root = createRootRoute();
  const prefixed = (params: { gameid?: string }) => gameIdForRoutePrefix(params.gameid!)!;
  const unscoped = createRoute({
    getParentRoute: () => root, path: "/$gameid/sessions/analyse", validateSearch: validateAnalyseSearch,
    component: function Unscoped() { return <AnalyseRoute gameId={prefixed(unscoped.useParams())} LapAnalyse={LapAnalyse} />; },
  });
  const analyse = createRoute({
    getParentRoute: () => root, path: "/$gameid/sessions/$sessionId/analyse", validateSearch: validateAnalyseSearch,
    component: function Analyse() {
      const params = analyse.useParams();
      return <AnalyseRoute gameId={prefixed(params)} sessionId={Number(params.sessionId)} LapAnalyse={LapAnalyse} AiChat={AiChat} />;
    },
  });
  const nothing = () => null;
  const children = ["debrief", "coaching", "time-loss", "track"].map((path) => createRoute({ getParentRoute: () => analyse, path, component: views[path] ?? nothing }));
  const index = createRoute({ getParentRoute: () => analyse, path: "/", component: nothing });
  const elsewhere = createRoute({ getParentRoute: () => root, path: "$", component: nothing });
  const router = createRouter({ routeTree: root.addChildren([unscoped, analyse.addChildren([index, ...children]), elsewhere]), history: createMemoryHistory({ initialEntries: [address] }) });
  await router.load();
  const queryClient = testQueryClient();
  queryClient.setQueryData(queryKeys.settings, DEFAULT_DISPLAY_SETTINGS);
  const page = renderWithQueries(
    <ControlLabelsProvider labels={controlLabels}><GameRouteProvider value={gameId}><RouterProvider router={router as never} /></GameRouteProvider></ControlLabelsProvider>,
    queryClient,
  );
  return { ...page, router, location: () => router.state.location };
}
