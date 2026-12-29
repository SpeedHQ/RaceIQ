import type { StoryObj } from "@storybook/tanstack-react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ComponentType, type ReactElement, type ReactNode, useState } from "react";
import { expect } from "storybook/test";
import { encodeAlignedLapSet } from "@raceiq/analysis-core/racing/laps/alignment/codec";
import type { AlignedLapTrace } from "@raceiq/analysis-core/racing/laps/alignment/types";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { GameRouteProvider } from "@raceiq/client-platform/stores/game";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { useStoryApi } from "./story-api";

const POINTS = 2400;
const APEXES = [0.09, 0.2, 0.32, 0.45, 0.58, 0.7, 0.81, 0.93];
const CORNERS = APEXES.map((apex, index) => ({ index, label: `T${index + 1}`, distanceStart: apex - 0.035, distanceEnd: apex + 0.035 }));

/** The pace of a lap that is neither faster nor slower at any apex. */
export const EVEN_PACE: readonly number[] = APEXES.map(() => 0);

const floats = (at: (index: number) => number) => Float32Array.from({ length: POINTS }, (_, index) => at(index));

/** `pace` holds the metres per second the lap carries more (+) or less (-) at each apex. */
export function lapTrace(lapId: number, pace: readonly number[], line: number): AlignedLapTrace {
  const near = (index: number, apex: number) => Math.exp(-(((index / (POINTS - 1) - apex) / 0.022) ** 2));
  const speedMps = floats((index) => 68 + APEXES.reduce((sum, apex, corner) => sum + near(index, apex) * (pace[corner]! - 30 - (corner % 3) * 5), 0));
  let time = 0;
  const elapsedTimeS = speedMps.map((speed, index) => (index === 0 ? 0 : (time += 1 / speed)));
  const angle = (index: number) => (index / (POINTS - 1)) * 2 * Math.PI;
  const radius = (index: number) => 330 + 70 * Math.sin(3 * angle(index)) + 45 * Math.cos(2 * angle(index)) + line * Math.sin(8 * angle(index));
  return {
    lapId, lapNumber: lapId, lapTime: elapsedTimeS.at(-1)!, isValid: true, frac: floats((index) => index / (POINTS - 1)), sourceIndices: Uint32Array.from({ length: POINTS }, (_, index) => index), speedMps,
    throttle: floats((index) => (APEXES.some((apex) => near(index, apex) > 0.2) ? 0 : 1)), brake: floats((index) => (APEXES.some((apex) => index / (POINTS - 1) < apex && near(index, apex) > 0.2) ? 0.8 : 0)),
    steer: floats(() => 0), rpm: floats(() => 6000), gear: Uint8Array.from(speedMps, (speed) => Math.max(2, Math.min(6, Math.floor(speed / 12)))),
    positionX: floats((index) => radius(index) * 1.5 * Math.cos(angle(index))), positionY: floats(() => Number.NaN), positionZ: floats((index) => radius(index) * Math.sin(angle(index))), yaw: floats(() => 0), elapsedTimeS, fuel: floats(() => 20),
    tireWear: null, tireTemp: null, tireCoreTemp: null, tireCarcassTemp: null, tirePressure: null, brakeTemp: null, suspTravel: null, combinedSlip: null, balanceDeg: null, latG: null, longG: null,
    tireAverages: null, pressureAverages: null, brakeTempAverages: null, sectorTimes: null, sectorStarts: null,
  };
}

export const alignedAnswer = (laps: AlignedLapTrace[], referenceLapId: number): Response => Response.json(encodeAlignedLapSet({
  distanceMeters: floats((index) => index), distanceFractions: floats((index) => index / (POINTS - 1)), nominalSpanMeters: POINTS - 1, distanceStartMeters: 0, distanceEndMeters: POINTS - 1, stepMeters: 1, referenceLapId, laps,
}));

export const lapMeta = (id: number, lapTime: number): LapMeta => ({
  id, gameId: "fm-2023", sessionId: 7, lapNumber: id, lapTime, isValid: true, classification: null, createdAt: "2026-12-01T12:00:00Z", carId: "1", trackId: "2",
  processing: { state: "ready", stage: null, error: null },
});

interface LapAnswers {
  corners?: object[];
  telemetry: (ids: number[]) => Response | Promise<Response>;
}

export const LOADING: LapAnswers = { telemetry: () => new Promise<Response>(() => {}) };
export const FAILED: LapAnswers = { telemetry: () => Response.json({ error: "unavailable" }, { status: 500 }) };

function StoryPage({ answers: { corners = CORNERS, telemetry }, children }: { answers: LapAnswers; children: ReactNode }) {
  useStoryApi(() => ({
    fetch: async (request) => {
      const { pathname } = new URL(request.url);
      if (pathname === "/api/laps/aligned-telemetry") return telemetry(((await request.json()) as { ids: number[] }).ids);
      if (pathname === "/api/tracks/2/corners") return Response.json(corners);
      if (pathname === "/api/track-boundaries/2") return Response.json(null);
      return Response.json({ error: "Not part of this story" }, { status: 503 });
    },
  }));
  const [queryClient] = useState(() => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    client.setQueryData(queryKeys.settings, DEFAULT_DISPLAY_SETTINGS);
    return client;
  });
  return <QueryClientProvider client={queryClient}><GameRouteProvider value="fm-2023">{children}</GameRouteProvider></QueryClientProvider>;
}

export const withAnswers = (answers: LapAnswers): ((StoryView: ComponentType) => ReactElement)[] => [(StoryView) => <StoryPage answers={answers}><StoryView /></StoryPage>];

type PlayContext = Parameters<NonNullable<StoryObj["play"]>>[0];

export async function expectRetry({ canvas }: Pick<PlayContext, "canvas">): Promise<void> {
  await expect(await canvas.findByRole("button", { name: "Retry" })).toBeEnabled();
}
