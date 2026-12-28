import { useEffect, useMemo } from "react";
import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { expect } from "storybook/test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DockWidgetPanel } from "@raceiq/lap-replay/ui";
import { createStoryController, lapB, segments, session, TRACK_LENGTH } from "./fixtures/spectate-laps";
import { LapReplayHostProvider } from "../features/lap-replay-host";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
queryClient.setQueryData(queryKeys.settings, DEFAULT_DISPLAY_SETTINGS);

type SegmentWidgetKey = "plots:gg" | "plots:slip-lateral" | "traces:traces" | "traces:histograms";

function SegmentStory({ comparing, distance, widget, title }: { comparing: boolean; distance: number; widget: SegmentWidgetKey; title: string }) {
  const controller = useMemo(createStoryController, []);
  useEffect(() => controller.seek(distance), [controller, distance]);
  return (
    <div className="flex h-96 w-96 flex-col border border-app-border bg-app-bg pt-3">
      <DockWidgetPanel pair={session(comparing ? lapB : null)} controller={controller} segments={segments} widget={widget} title={title} />
    </div>
  );
}

const meta = {
  component: SegmentStory,
  args: { comparing: true, distance: 560, widget: "plots:gg", title: "Segment widget" },
  argTypes: { distance: { control: { type: "range", min: 0, max: TRACK_LENGTH - 1, step: 10 } } },
  parameters: { layout: "padded" },
  decorators: [(Story) => <QueryClientProvider client={queryClient}><LapReplayHostProvider><Story /></LapReplayHostProvider></QueryClientProvider>],
} satisfies Meta<typeof SegmentStory>;
export default meta;
type Story = StoryObj<typeof meta>;

export const LapColouredScatter: Story = {
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector("[data-dock-segment-widget='gg']")).not.toBeNull();
    await expect(canvasElement.querySelector("[data-lap-mark-key]")).not.toBeNull();
  },
};
export const LapColouredScatterSingleLap: Story = {
  args: { comparing: false },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector("[data-lap-mark-key]")).toBeNull();
  },
};
export const PerWheelScatter: Story = {
  args: { widget: "plots:slip-lateral" },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector("[data-dock-segment-widget='slip-lateral']")).not.toBeNull();
    await expect(canvasElement.querySelector("[data-lap-mark-key]")?.textContent).toBe("AB");
  },
};
export const PerWheelScatterSingleLap: Story = { args: { widget: "plots:slip-lateral", comparing: false } };
export const Traces: Story = { args: { widget: "traces:traces" } };
export const TracesSingleLap: Story = { args: { widget: "traces:traces", comparing: false } };
export const Histograms: Story = {
  args: { widget: "traces:histograms" },
  play: async ({ canvasElement }) => {
    canvasElement.querySelector<HTMLElement>("[data-histogram-bin='3']")!.focus();
    await expect(canvasElement.querySelector("[data-histogram-readout]")?.textContent).toContain("A − B");
  },
};
export const HistogramsSingleLap: Story = { args: { widget: "traces:histograms", comparing: false } };
