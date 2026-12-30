import type { AlignedLapSet, AlignedLapTrace } from "@raceiq/analysis-core/racing/laps/alignment/types";
import type { LapReplayParts } from "@raceiq/client-platform/hooks/replay-parts";
import { GameRouteProvider } from "@raceiq/client-platform/stores/game";
import type { ComparisonData } from "@raceiq/shared/racing/comparison/types";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, fn } from "storybook/test";
import { CompareSummary } from "@/components/comparison/CompareSummary";

const LAP_LENGTH_M = 1200;
const meters = Array.from({ length: LAP_LENGTH_M + 1 }, (_, meter) => meter);
const corners = [
  { index: 0, label: "Paddock Hill", distanceStart: 0.1, distanceEnd: 0.25 },
  { index: 1, label: "Druids", distanceStart: 0.4, distanceEnd: 0.55 },
  { index: 2, label: "Clearways", distanceStart: 0.75, distanceEnd: 0.9 },
];

function lapMeta(id: number, lapTime: number, sectorTimes: number[]): LapMeta {
  return {
    id, gameId: "acc", sessionId: 7, lapNumber: id, lapTime, sectorTimes, isValid: true, classification: null, createdAt: "2026-12-01T12:00:00Z", carId: "1", trackId: "2",
    processing: { state: "ready", stage: null, error: null },
  } as LapMeta;
}

const lapA = lapMeta(3, 30.2, [9.8, 10.1, 10.3]);
const lapB = lapMeta(4, 30, [10, 10.2, 9.8]);

function trace({ id, lapNumber, lapTime, isValid }: LapMeta, slowdownS: (fraction: number) => number): AlignedLapTrace {
  const floats = (value: (meter: number) => number) => new Float32Array(meters.map(value));
  const turn = (meter: number) => (meter / LAP_LENGTH_M) * Math.PI * 2;
  const wheels = () => floats((meter) => 0.01 + meter / 1e6);
  return {
    lapId: id, lapNumber, lapTime, isValid, frac: floats((meter) => meter / LAP_LENGTH_M), sourceIndices: new Uint32Array(meters),
    speedMps: floats((meter) => 40 + 12 * Math.cos(turn(meter) * 3 + id * 0.05)), throttle: floats((meter) => (Math.sin(turn(meter) * 3) < 0 ? 1 : 0.2)), brake: floats((meter) => (Math.sin(turn(meter) * 3 + id * 0.1) > 0.8 ? 1 : 0)),
    steer: floats(() => 0), rpm: floats(() => 6000), gear: new Uint8Array(meters.map(() => 4)),
    positionX: floats((meter) => 260 * Math.cos(turn(meter))), positionY: floats(() => 0), positionZ: floats((meter) => 130 * Math.sin(turn(meter))), yaw: floats((meter) => turn(meter)),
    elapsedTimeS: floats((meter) => (meter / LAP_LENGTH_M) * 30 + slowdownS(meter / LAP_LENGTH_M)), fuel: floats((meter) => 20 - meter / 1000),
    tireWear: { FL: wheels(), FR: wheels(), RL: wheels(), RR: wheels() }, tireTemp: null, tireCoreTemp: null, tireCarcassTemp: null, tirePressure: null, brakeTemp: null, suspTravel: null, combinedSlip: null,
    balanceDeg: null, latG: null, longG: null, tireAverages: null, pressureAverages: null, brakeTempAverages: null, sectorTimes: null, sectorStarts: null,
  };
}

/** Seconds lap A has lost by each part of the lap; steady between them. */
const TIME_LOST: readonly [fraction: number, seconds: number][] = [[0, 0], [0.1, 0], [0.25, 0.3], [0.4, 0.3], [0.55, 0.15], [0.75, 0.15], [0.8, 0.2], [1, 0.2]];

function timeLostAt(fraction: number): number {
  const next = Math.max(1, TIME_LOST.findIndex(([at]) => at >= fraction));
  const [fromAt, from] = TIME_LOST[next - 1]!;
  const [toAt, to] = TIME_LOST[next]!;
  return from + (to - from) * ((fraction - fromAt) / (toAt - fromAt));
}

const aligned: AlignedLapSet & { lapIds: number[] } = {
  lapIds: [lapA.id, lapB.id], distanceMeters: new Float32Array(meters), distanceFractions: new Float32Array(meters.map((meter) => meter / LAP_LENGTH_M)), nominalSpanMeters: LAP_LENGTH_M,
  distanceStartMeters: 0, distanceEndMeters: LAP_LENGTH_M, stepMeters: 1, referenceLapId: lapA.id,
  laps: [
    trace(lapA, timeLostAt),
    trace(lapB, () => 0),
  ],
};
const comparison = {
  lapA, lapB, gameId: "acc", corners: [],
  traces: { distance: meters }, timeDelta: meters.map((meter) => aligned.laps[1]!.elapsedTimeS[meter]! - aligned.laps[0]!.elapsedTimeS[meter]!),
} as unknown as ComparisonData;

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } } });
queryClient.setQueryData(["aligned-telemetry", [lapA.id, lapB.id], { step: 1 }], aligned);
queryClient.setQueryData(["track-corners", "2", "acc"], corners);
queryClient.setQueryData(["track-boundaries", "2", "acc"], null);
queryClient.setQueryData(["compare-line-spread", "acc", [lapA.id, lapB.id]], { consistencyScore: 91, overallSpreadM: 0.42 });

const laps = [lapA, lapB];
const side = (lap: LapMeta | null) => ({ lap, cars: ["1"], carNames: new Map([["1", "Aston Martin V8 Vantage GT3"]]), carId: lap ? "1" : null, lapId: lap?.id ?? null, laps, onCarChange: fn(), onLapChange: fn() });
const replay = { source: null, wholeLapError: null, loading: { retry: fn() } } as unknown as LapReplayParts;

const meta = {
  component: CompareSummary,
  args: {
    gameId: "acc", lapA: side(lapA), lapB: side(lapB), comparison, notice: null, replays: { a: replay, b: replay }, onDistanceChange: fn(), onOpenTimeLoss: fn(),
    segments: [{ name: "Paddock Hill", type: "corner", timeA: 4.6, timeB: 4.3, startFrac: 0.1, endFrac: 0.25 }],
  },
  parameters: { layout: "fullscreen" },
  decorators: [(Story) => (
    <QueryClientProvider client={queryClient}><GameRouteProvider value="acc">
      <div className="[container:workspace_/_inline-size] w-full bg-app-bg text-app-text"><div className="p-4"><Story /></div></div>
    </GameRouteProvider></QueryClientProvider>
  )],
} satisfies Meta<typeof CompareSummary>;
export default meta;
type Story = StoryObj<typeof meta>;

export const TwoLaps: Story = {
  play: async ({ canvas, userEvent, args }) => {
    await expect(canvas.getByText("Lap B is faster by")).toBeVisible();
    await expect(canvas.getByRole("heading", { name: "Biggest loss: Paddock Hill" })).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Tire wear" }));
    await expect(canvas.getByRole("button", { name: "Tire wear" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(canvas.getAllByTestId("corner-loss-row")[0]!);
    await expect(args.onOpenTimeLoss).toHaveBeenCalledOnce();
  },
};

export const NoLapsChosen: Story = {
  args: { lapA: side(null), lapB: side(null), comparison: undefined, notice: <p>Select two laps above to compare</p>, segments: [] },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: "Lap A" })).toBeVisible();
    await expect(canvas.getByText("Select two laps above to compare")).toBeVisible();
    await expect(canvas.queryByRole("heading", { name: "Lap totals" })).toBeNull();
  },
};

export const Narrow: Story = {
  decorators: [(Story) => <div className="w-[390px]"><Story /></div>],
  play: async ({ canvas }) => {
    const page = canvas.getByRole("tabpanel");
    await expect(page.scrollWidth).toBeLessThanOrEqual(page.clientWidth);
  },
};
