import { useMemo } from "react";
import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { expect, fn } from "storybook/test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BASICS_WIDGETS, BasicsWidget } from "@raceiq/lap-replay/ui";
import { createStoryController, lapB, segments, session, snapshotAt, TRACK_LENGTH } from "./fixtures/spectate-laps";
import { LapReplayHostProvider } from "../features/lap-replay-host";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
queryClient.setQueryData(queryKeys.settings, DEFAULT_DISPLAY_SETTINGS);
type Widget = (typeof BASICS_WIDGETS)[number];

const seekDistance = fn();

function BasicsStory({ comparing, distance, narrow = false, widget }: { comparing: boolean; distance: number; narrow?: boolean; widget: Widget }) {
  const controller = useMemo(() => ({ ...createStoryController(), seekDistance }), []);
  return (
    <div className={`flex h-72 ${narrow ? "w-[270px]" : "w-96"} flex-col border border-app-border bg-app-bg pt-3`}>
      <BasicsWidget pair={session(comparing ? lapB : null)} controller={controller} segments={segments} snapshot={snapshotAt(distance)} widget={widget} />
    </div>
  );
}

const meta = {
  component: BasicsStory,
  args: { comparing: true, distance: 560, widget: "coach" },
  argTypes: {
    distance: { control: { type: "range", min: 0, max: TRACK_LENGTH - 1, step: 10 } },
    widget: { control: "select", options: [...BASICS_WIDGETS] },
  },
  parameters: { layout: "padded" },
  decorators: [(Story) => <QueryClientProvider client={queryClient}><LapReplayHostProvider><Story /></LapReplayHostProvider></QueryClientProvider>],
} satisfies Meta<typeof BasicsStory>;
export default meta;
type Story = StoryObj<typeof meta>;

export const CornerCoach: Story = {
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector("[data-coach-headline]")?.getAttribute("data-coach-headline")).toMatch(/^[ab]$/);
    await expect(canvasElement.querySelectorAll("[data-coach-finding]").length).toBeGreaterThan(0);
  },
};
export const CornerCoachOnStraight: Story = { args: { distance: 200 } };
export const PedalTraces: Story = { args: { widget: "pedals" } };
export const PedalTracesSingleLap: Story = { args: { widget: "pedals", comparing: false } };
export const GainAndLoss: Story = {
  args: { widget: "gain-loss" },
  beforeEach: () => { seekDistance.mockClear(); },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await expect(canvasElement.querySelectorAll("[data-gain-loss-section]").length).toBeGreaterThan(0);
    await expect(canvasElement.querySelector("[data-gain-loss-row='current']")?.textContent).toMatch(/s$/);
    const [section] = canvas.getAllByRole("button");
    await userEvent.click(section!);
    await expect(seekDistance).toHaveBeenCalledTimes(1);
    await expect(seekDistance.mock.calls[0]![0]).toEqual(expect.any(Number));
  },
};
export const GainAndLossSingleLap: Story = { args: { widget: "gain-loss", comparing: false } };
export const GripGauge: Story = { args: { widget: "grip-gauge" } };
export const TiresAndBalance: Story = { args: { widget: "tire-picture" } };
export const TiresAndBalanceOnStraight: Story = { args: { widget: "tire-picture", distance: 200 } };
export const TiresAndBalanceSingleLap: Story = { args: { widget: "tire-picture", comparing: false } };
export const CornerCoachNarrow: Story = { args: { narrow: true } };
export const TiresAndBalanceNarrow: Story = { args: { widget: "tire-picture", narrow: true } };
export const EnergyBySection: Story = {
  args: { widget: "energy-sections" },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelectorAll("[data-energy-section]").length).toBeGreaterThan(1);
  },
};
export const EnergyBySectionSingleLap: Story = { args: { widget: "energy-sections", comparing: false } };
