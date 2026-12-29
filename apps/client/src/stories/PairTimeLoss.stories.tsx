import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { expect } from "storybook/test";
import { encodeAlignedLapSet } from "@raceiq/analysis-core/racing/laps/alignment/codec";
import type { AlignedLapTrace } from "@raceiq/analysis-core/racing/laps/alignment/types";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { GameRouteProvider } from "@raceiq/client-platform/stores/game";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { PairTimeLoss } from "@raceiq/session-analyse/ui";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { useStoryApi } from "./story-api";

const POINTS = 2400;
const APEXES = [0.09, 0.2, 0.32, 0.45, 0.58, 0.7, 0.81, 0.93];
const CORNERS = APEXES.map((apex, index) => ({ index, label: `T${index + 1}`, distanceStart: apex - 0.035, distanceEnd: apex + 0.035 }));
/** Metres per second lap A carries more (+) or less (-) than lap B at each apex. */
const LAP_A_PACE = [1.5, 0.4, -2.5, 2, 3, -1.2, 2.2, 0.1];

const floats = (at: (index: number) => number) => Float32Array.from({ length: POINTS }, (_, index) => at(index));

function trace(lapId: number, pace: readonly number[], line: number): AlignedLapTrace {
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

const traces = [trace(3, LAP_A_PACE, 2), trace(4, APEXES.map(() => 0), 0)];
const aligned = encodeAlignedLapSet({
  distanceMeters: floats((index) => index), distanceFractions: floats((index) => index / (POINTS - 1)), nominalSpanMeters: POINTS - 1, distanceStartMeters: 0, distanceEndMeters: POINTS - 1, stepMeters: 1, referenceLapId: 4, laps: traces,
});

const lapMeta = (id: number, lapTime: number): LapMeta => ({
  id, gameId: "fm-2023", sessionId: 7, lapNumber: id, lapTime, isValid: true, classification: null, createdAt: "2026-12-01T12:00:00Z", carId: "1", trackId: "2",
  processing: { state: "ready", stage: null, error: null },
});

interface Answers { corners?: object[]; telemetry?: () => Response | Promise<Response> }

function StoryPage({ answers: { corners = CORNERS, telemetry = () => Response.json(aligned) }, children }: { answers: Answers; children: ReactNode }) {
  useStoryApi(() => ({
    fetch: (request) => {
      const { pathname } = new URL(request.url);
      if (pathname === "/api/laps/aligned-telemetry") return telemetry();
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

const withAnswers = (answers: Answers): NonNullable<Story["decorators"]> => [(StoryView) => <StoryPage answers={answers}><StoryView /></StoryPage>];

const meta = {
  component: PairTimeLoss,
  args: { gameId: "fm-2023", lap: lapMeta(3, traces[0]!.lapTime), reference: lapMeta(4, traces[1]!.lapTime) },
  parameters: { layout: "fullscreen" },
  decorators: [(StoryView) => <div className="[container:workspace_/_inline-size] w-full bg-app-bg text-app-text"><div className="flex min-h-screen flex-col p-4 @5xl/workspace:h-screen @5xl/workspace:p-7"><StoryView /></div></div>],
} satisfies Meta<typeof PairTimeLoss>;
export default meta;
type Story = StoryObj<typeof meta>;

export const TwoLaps: Story = {
  decorators: withAnswers({}),
  play: async ({ canvas, userEvent }) => {
    const corner = await canvas.findByRole("button", { name: /^T5/ });
    await userEvent.click(corner);
    await expect(corner).toHaveAttribute("aria-current", "true");
    await expect(canvas.getByRole("heading", { name: "T5" })).toBeVisible();
    await userEvent.click(corner);
    await userEvent.unhover(corner);
    await expect(canvas.getByRole("heading", { name: "T3" })).toBeVisible();
  },
};

export const PartlyRecorded: Story = {
  args: { lap: lapMeta(3, traces[0]!.lapTime + 2) },
  decorators: withAnswers({}),
};

export const NoCorners: Story = { decorators: withAnswers({ corners: [] }) };

export const Loading: Story = { decorators: withAnswers({ telemetry: () => new Promise<Response>(() => {}) }) };

export const ErrorState: Story = {
  name: "Error",
  decorators: withAnswers({ telemetry: () => Response.json({ error: "unavailable" }, { status: 500 }) }),
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("button", { name: "Retry" })).toBeEnabled();
  },
};
