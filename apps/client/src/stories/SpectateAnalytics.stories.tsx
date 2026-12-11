import type { Meta, StoryObj } from "@storybook/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ANALYTICS_WIDGETS, DockWidget } from "@raceiq/lap-replay/ui";
import { lapB, segments, session, snapshotAt, TRACK_LENGTH } from "./fixtures/spectate-laps";
import { LapReplayHostProvider } from "../features/lap-replay-host";

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
type Widget = (typeof ANALYTICS_WIDGETS)[number];

function AnalyticsStory({ comparing, distance, widget, width = 384 }: { comparing: boolean; distance: number; widget: Widget; width?: number }) {
  return (
    <div className="border border-app-border bg-app-bg" style={{ width }}>
      <DockWidget pair={session(comparing ? lapB : null)} segments={segments} snapshot={snapshotAt(distance)} widget={widget} />
    </div>
  );
}

const meta = {
  title: "Replay/Dock Analysis Widgets",
  component: AnalyticsStory,
  args: { comparing: true, distance: 560, widget: "braking" },
  argTypes: {
    distance: { control: { type: "range", min: 0, max: TRACK_LENGTH - 1, step: 10 } },
    widget: { control: "select", options: [...ANALYTICS_WIDGETS] },
  },
  parameters: { layout: "padded" },
  decorators: [(Story) => <QueryClientProvider client={queryClient}><LapReplayHostProvider><Story /></LapReplayHostProvider></QueryClientProvider>],
} satisfies Meta<typeof AnalyticsStory>;
export default meta;
type Story = StoryObj<typeof meta>;
export const CompareTurn1: Story = {};
export const SingleLapReplay: Story = { args: { comparing: false } };
export const MainStraight: Story = { args: { distance: 200 } };
export const DeltaMovement: Story = { args: { widget: "delta" } };
export const GripUsage: Story = { args: { widget: "grip" } };
export const ThrottlePickup: Story = { args: { widget: "throttle" } };
export const CornerPhases: Story = { args: { widget: "phases" } };
export const Apex: Story = { args: { widget: "apex" } };
export const Coasting: Story = { args: { widget: "coasting" } };
export const Shifts: Story = { args: { widget: "shifts", distance: 900 } };
export const Handling: Story = { args: { widget: "handling" } };
export const WheelSlip: Story = { args: { widget: "slip" } };
export const Ers: Story = { args: { widget: "ers" } };
export const TireTemperatures: Story = { args: { widget: "tires" } };
export const NarrowCompareStat: Story = { args: { widget: "braking", width: 270 } };
export const NarrowComparePhases: Story = { args: { widget: "phases", width: 270 } };
