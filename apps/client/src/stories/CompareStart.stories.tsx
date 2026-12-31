import type { AlignedLapSet } from "@raceiq/analysis-core/racing/laps/alignment/types";
import { GameRouteProvider } from "@raceiq/client-platform/stores/game";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { TrackInfo } from "@raceiq/shared/racing/tracks/track-info";
import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ComponentProps, useState } from "react";
import { expect, fn } from "storybook/test";
import { CompareStart } from "@/components/comparison/start/CompareStart";
import type { LapPair } from "@/components/comparison/start/start-laps";
import { outlineGeometry } from "@/components/logbook/track-geometry";
import { EVEN_PACE, lapMeta, lapTrace } from "./lap-loss-story";

const NOTE = "Softer rear anti-roll bar, two clicks less wing";
const lap = (id: number, lapTime: number, extra: Partial<LapMeta> = {}): LapMeta => ({
  ...lapMeta(id, lapTime), gameId: "acc", sessionId: 7, lapNumber: id, trackId: "2", carId: "1", createdAt: "2026-12-01T12:00:00Z", sectorTimes: [29.4, 23.1, lapTime - 52.5], ...extra,
});
const session: Partial<LapMeta> = { sessionId: 6, createdAt: "2026-11-24T18:30:00Z", carId: "2" };
const LAPS = [
  lap(1, 91.284), lap(2, 89.29, { notes: NOTE }), lap(3, 88.127, { isFavorite: true }), lap(4, 95.6, { isValid: false }), lap(5, 90.02, { telemetryAvailable: false }),
  lap(11, 90.41, session), lap(12, 89.77, session),
  lap(21, 87.905, { sessionId: 5, createdAt: "2026-11-02T09:00:00Z", ownership: "others" }),
];
const PAIR = [LAPS[1]!, LAPS[2]!];

const traces = [lapTrace(PAIR[0]!.id, [-2, 1, 0, -3, 0, -1, 2, -2], 0), lapTrace(PAIR[1]!.id, EVEN_PACE, 6)];
const [first] = traces;
const aligned: AlignedLapSet & { lapIds: number[] } = {
  lapIds: PAIR.map(({ id }) => id), distanceMeters: first!.frac.map((_, index) => index), distanceFractions: first!.frac, nominalSpanMeters: first!.frac.length - 1,
  distanceStartMeters: 0, distanceEndMeters: first!.frac.length - 1, stepMeters: 1, referenceLapId: PAIR[0]!.id, laps: traces,
};
const track: TrackInfo = { id: "2", name: "Brands Hatch", variant: "GP", location: "Kent", country: "GB", lengthKm: 3.9, hasOutline: true, createdAt: null, cornerCount: 8 };

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } } });
queryClient.setQueryData(["tracks", "acc"], [track]);
queryClient.setQueryData(["logbook-outline", "acc", "2"], outlineGeometry(Array.from(first!.positionX, (x, index) => ({ x, z: first!.positionZ[index]! })).filter((_, index) => index % 8 === 0)));
queryClient.setQueryData(["aligned-telemetry", aligned.lapIds, { step: 1 }], aligned);
queryClient.setQueryData(["track-corners", "2", "acc"], [0.09, 0.2, 0.32, 0.45, 0.58, 0.7, 0.81, 0.93].map((apex, index) => ({ index, label: `T${index + 1}`, distanceStart: apex - 0.035, distanceEnd: apex + 0.035 })));

function Start({ pair: initial, ...props }: ComponentProps<typeof CompareStart>) {
  const [pair, setPair] = useState<LapPair>(initial);
  return <CompareStart {...props} pair={pair} onPairChange={setPair} />;
}

const meta = {
  component: CompareStart,
  render: (args) => <Start {...args} />,
  args: {
    gameId: "acc", laps: LAPS, loading: false, failed: false, onRetry: fn(), linkedTrack: "2", pair: { base: null, target: null },
    choices: { trackGroups: [{ trackId: "2", trackName: "Brands Hatch - GP", laps: LAPS }], carNames: new Map([["1", "McLaren 720S GT3 Evo"], ["2", "BMW M4 GT3"]]) },
    onTrackChange: fn(), onPairChange: fn(), onCompare: fn(),
  },
  parameters: { layout: "fullscreen" },
  decorators: [(Story) => (
    <QueryClientProvider client={queryClient}><GameRouteProvider value="acc">
      <div className="h-screen w-full overflow-y-auto bg-app-bg text-app-text [container:workspace_/_inline-size]"><Story /></div>
    </GameRouteProvider></QueryClientProvider>
  )],
} satisfies Meta<typeof CompareStart>;
export default meta;
type Story = StoryObj<typeof meta>;

export const NothingPicked: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "Pick two laps" })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Compare laps" })).toBeDisabled();
    await expect(canvas.getByRole("button", { name: /^Lap 5,/ })).toBeDisabled();
  },
};

export const TwoLapsPicked: Story = {
  play: async ({ canvas, userEvent, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: /^Lap 3,/ }));
    await userEvent.click(canvas.getByRole("button", { name: /^Lap 2,/ }));
    await expect(canvas.getByText("Target lap is faster by")).toBeVisible();
    await expect(await canvas.findByRole("img", { name: /^Time difference per corner: T1/ })).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Compare laps" }));
    await expect(args.onCompare).toHaveBeenCalledOnce();
  },
};

export const Filtered: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "With notes" }));
    await expect(canvas.getByText("1 of 7 laps")).toBeVisible();
    await expect(canvas.getByRole("button", { name: `Note: ${NOTE}` })).toBeVisible();
  },
};

export const NoLaps: Story = {
  args: { laps: [], choices: { trackGroups: [], carNames: new Map() } },
  play: async ({ canvas }) => { await expect(canvas.getByRole("link", { name: "Import laps" })).toBeVisible(); },
};

export const Narrow: Story = {
  args: { pair: { base: PAIR[0]!, target: PAIR[1]! } },
  decorators: [(Story) => <div className="w-[390px] [container:workspace_/_inline-size]"><Story /></div>],
  play: async ({ canvas }) => {
    const page = canvas.getByTestId("compare-start");
    await expect(page.scrollWidth).toBeLessThanOrEqual(page.clientWidth);
  },
};
