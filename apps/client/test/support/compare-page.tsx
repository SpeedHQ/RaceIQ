import { answerRequests } from "@raceiq/test-dom";
import { encodeAlignedLapSet } from "@raceiq/analysis-core/racing/laps/alignment/codec";
import type { AlignedLapTrace } from "@raceiq/analysis-core/racing/laps/alignment/types";
import { validateCompareSearch, type CompareSearch } from "@raceiq/client-platform/routes/game-routes";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { useSearch } from "@tanstack/react-router";
import { LapComparison } from "../../src/components/comparison/LapComparison";
import { LapReplayHostProvider } from "../../src/features/lap-replay-host";
import { ChartPlotContext } from "../../src/components/chart-plot";
import { renderPage } from "./app-page";
import { chartDouble } from "./chart-double";
import { recordedLap, replayRoutes } from "./replay-lap";

export function compareLap(id: number, extra: Partial<LapMeta> = {}): LapMeta {
  return {
    id, sessionId: 3, gameId: "acc", trackId: "2", carId: "1", lapNumber: id, lapTime: 80 + id, isValid: true, createdAt: "2026-12-01T12:00:00Z",
    processing: { state: "ready", stage: null, error: null }, ...extra,
  } as LapMeta;
}

const METERS = Array.from({ length: 121 }, (_, meter) => meter);

/** The gear equals the distance in meters, so the gear drawn on the map tells where its cursor is. */
function trace(lap: LapMeta): AlignedLapTrace {
  const floats = (value: (meter: number) => number) => new Float32Array(METERS.map(value));
  return {
    lapId: lap.id, lapNumber: lap.lapNumber, lapTime: lap.lapTime, isValid: lap.isValid, frac: floats((meter) => meter / 120), sourceIndices: new Uint32Array(METERS.map((meter) => Math.floor(meter / 3))),
    speedMps: floats(() => 40), throttle: floats(() => 1), brake: floats(() => 0), steer: floats(() => 0), rpm: floats(() => 5000), gear: new Uint8Array(METERS),
    positionX: floats((meter) => meter), positionY: floats(() => 0), positionZ: floats(() => 10), yaw: floats(() => 0), elapsedTimeS: floats((meter) => meter / 60 + lap.id * meter / 10_000), fuel: floats(() => 20),
    tireWear: { FL: floats(() => 0), FR: floats(() => 0), RL: floats(() => 0), RR: floats(() => 0) }, tireTemp: null, tireCoreTemp: null, tireCarcassTemp: null, tirePressure: null, brakeTemp: null, suspTravel: null, combinedSlip: null, balanceDeg: null, latG: null, longG: null,
    tireAverages: null, pressureAverages: null, brakeTempAverages: null, sectorTimes: null, sectorStarts: null,
  };
}

const aligned = (laps: LapMeta[]) => encodeAlignedLapSet({
  distanceMeters: new Float32Array(METERS), distanceFractions: new Float32Array(METERS.map((meter) => meter / 120)), nominalSpanMeters: 120,
  distanceStartMeters: 0, distanceEndMeters: 120, stepMeters: 1, referenceLapId: laps[0]!.id, laps: laps.map(trace),
});

export function compareRoutes(laps: LapMeta[], channels?: (frame: number) => Record<string, unknown>): Record<string, unknown> {
  return {
    "GET /api/laps": laps,
    "POST /api/laps/aligned-telemetry": ({ body }: { body: { ids: number[] } }) => aligned(body.ids.map((id) => laps.find((lap) => lap.id === id)!)),
    "GET /api/track-boundaries/2": () => Response.json(null),
    "GET /api/track-name/2": () => new Response("Fixture Ring"),
    "GET /api/car-name/1": () => new Response("Fixture car"),
    ...Object.assign({}, ...laps.map((lap) => replayRoutes(recordedLap(lap.id, lap.gameId as GameId, channels)))),
  };
}

/** The page copies its search on every render, so reading `ai` from that copy counts the renders. */
const reportingRenders = (search: CompareSearch, onRender: () => void): CompareSearch => ({ ...search, get ai() { onRender(); return search.ai; } });

function ComparePage({ onRender = () => {} }: { onRender?: () => void }) {
  return (
    <LapReplayHostProvider><ChartPlotContext value={chartDouble}>
      <LapComparison initialSearch={reportingRenders(validateCompareSearch(useSearch({ strict: false })), onRender)} />
    </ChartPlotContext></LapReplayHostProvider>
  );
}

export async function openCompare(search: Partial<CompareSearch>, { laps = [compareLap(7), compareLap(8)], gameId = "acc", routes = compareRoutes(laps), queryClient, settings, onRender }: {
  laps?: LapMeta[]; gameId?: GameId; routes?: Record<string, unknown>; queryClient?: NonNullable<Parameters<typeof renderPage>[1]["queryClient"]>; settings?: Record<string, unknown>; onRender?: () => void;
} = {}) {
  const calls = answerRequests(routes as never);
  const query = new URLSearchParams(Object.entries(search).map(([name, value]) => [name, String(value)]));
  const page = await renderPage(() => <ComparePage onRender={onRender} />, { path: `/acc/compare?${query}`, gameId, queryClient, settings });
  return { ...page, calls };
}
