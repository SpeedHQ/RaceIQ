import type { Meta, StoryObj } from "@storybook/tanstack-react";
import type { LapReplayParts } from "@raceiq/client-platform/hooks/replay-parts";
import type { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { GameRouteProvider } from "@raceiq/client-platform/stores/game";
import type { ComparisonData } from "@raceiq/shared/racing/comparison/types";
import { expect, fn } from "storybook/test";
import { ComparisonCharts } from "@/components/comparison/ComparisonCharts";

const distance = Array.from({ length: 121 }, (_, index) => index * 10);
const comparison = {
  lapA: { id: 1, lapNumber: 3 }, lapB: { id: 2, lapNumber: 4 },
  traces: { distance, elapsedTimeA: distance.map((meters) => meters / 50), elapsedTimeB: distance.map((meters) => meters / 48) },
  timeDelta: distance.map((meters) => Math.sin(meters / 200) * 0.4),
} as unknown as ComparisonData;
const retry = fn();
const replay = (wholeLapError: Error | null) => ({ source: null, wholeLapError, loading: { retry } }) as unknown as LapReplayParts;

const meta = {
  component: ComparisonCharts,
  args: { comparison, replays: { a: replay(null), b: replay(null) }, units: {} as ReturnType<typeof useUnits>, onCursorMove: fn(), visibleRange: null },
  parameters: { layout: "fullscreen" },
  decorators: [(Story) => (
    <GameRouteProvider value="acc">
      <div className="[container:workspace_/_size] h-[720px] w-full bg-app-bg text-app-text"><div className="flex h-full flex-col p-4"><Story /></div></div>
    </GameRouteProvider>
  )],
} satisfies Meta<typeof ComparisonCharts>;
export default meta;
type Story = StoryObj<typeof meta>;

export const ChannelsLoading: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Time Delta")).toBeVisible();
    await expect(canvas.getByRole("status", { name: "Loading comparison data..." })).toBeVisible();
  },
};

export const ChannelsFailed: Story = {
  args: { replays: { a: replay(new Error("Lap file is missing")), b: replay(null) } },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent("Lap file is missing");
    await userEvent.click(canvas.getByRole("button", { name: "Retry" }));
    await expect(retry).toHaveBeenCalled();
  },
};
