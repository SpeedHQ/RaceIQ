import { useMemo } from "react";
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
type Widget = "g-circle" | "inputs" | "engine" | "tires" | "suspension" | "wheel-slip";

function LiveStory({ comparing, distance, widget, width }: { comparing: boolean; distance: number; widget: Widget; width: number }) {
  const controller = useMemo(() => {
    const created = createStoryController();
    created.seek(distance);
    return created;
  }, [distance]);
  return (
    <div className="flex h-80 flex-col border border-app-border bg-app-bg pt-3" style={{ width }}>
      <DockWidgetPanel pair={session(comparing ? lapB : null)} controller={controller} segments={segments} widget={`live:${widget}`} title={widget} />
    </div>
  );
}

const meta = {
  component: LiveStory,
  args: { comparing: true, distance: 560, widget: "g-circle", width: 384 },
  argTypes: {
    distance: { control: { type: "range", min: 0, max: TRACK_LENGTH - 1, step: 10 } },
    widget: { control: "select", options: ["g-circle", "inputs", "engine", "tires", "suspension", "wheel-slip"] },
    width: { control: { type: "range", min: 242, max: 560, step: 10 } },
  },
  parameters: { layout: "padded" },
  decorators: [(Story) => <QueryClientProvider client={queryClient}><LapReplayHostProvider><Story /></LapReplayHostProvider></QueryClientProvider>],
} satisfies Meta<typeof LiveStory>;
export default meta;
type Story = StoryObj<typeof meta>;

export const GCircle: Story = {
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelectorAll("[data-live-readout] [data-live-value='b']").length).toBe(2);
  },
};
export const GCircleNarrow: Story = { args: { width: 270 } };
export const GCircleSingleLap: Story = {
  args: { comparing: false },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelectorAll("[data-live-value='b']").length).toBe(0);
  },
};
export const Inputs: Story = { args: { widget: "inputs" }, play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelectorAll("[data-live-meter] [data-live-value='b']").length).toBeGreaterThan(0);
  },
};
export const InputsSingleLap: Story = { args: { widget: "inputs", comparing: false } };
export const Engine: Story = { args: { widget: "engine" } };
export const EngineSingleLap: Story = { args: { widget: "engine", comparing: false } };
export const Tires: Story = { args: { widget: "tires" } };
export const TiresWide: Story = { args: { widget: "tires", width: 480 } };
export const TiresNarrow: Story = { args: { widget: "tires", width: 270 } };
export const TiresSingleLap: Story = { args: { widget: "tires", comparing: false } };
export const Suspension: Story = {
  args: { widget: "suspension" },
  play: async ({ canvasElement }) => {
    const wheel = canvasElement.querySelector("[data-live-wheel]")!;
    const rows = [...wheel.children].slice(1);
    await expect(rows.map((row) => row.firstElementChild?.textContent)).toEqual(["Travel"]);
    await expect(rows[0]!.textContent).toMatch(/A.*mm.*B.*mm/);
  },
};
export const SuspensionWide: Story = { args: { widget: "suspension", width: 480 } };
export const SuspensionSingleLap: Story = { args: { widget: "suspension", comparing: false } };
export const WheelSlip: Story = { args: { widget: "wheel-slip" } };
export const WheelSlipWide: Story = { args: { widget: "wheel-slip", width: 480 } };
export const WheelSlipSingleLap: Story = { args: { widget: "wheel-slip", comparing: false } };
