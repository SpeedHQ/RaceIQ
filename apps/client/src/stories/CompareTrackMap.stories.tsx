import type { Meta, StoryObj } from "@storybook/tanstack-react";
import type { AlignedTrace } from "@raceiq/shared/racing/comparison/types";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect } from "storybook/test";
import { CompareTrackMap } from "@/components/comparison/CompareTrackMap";

const STEPS = Array.from({ length: 121 }, (_, index) => index);
const angle = (index: number) => (index / 120) * 2 * Math.PI;
const x = (offset: number) => STEPS.map((index) => Math.cos(angle(index)) * (300 + offset));
const z = (offset: number) => STEPS.map((index) => Math.sin(angle(index)) * (160 + offset));
const constant = (value: number) => STEPS.map(() => value);
const traces: AlignedTrace = {
  distance: STEPS.map((index) => index * 10), sourceIndicesA: STEPS, sourceIndicesB: STEPS,
  speedA: constant(50), speedB: constant(48), throttleA: constant(0.8), throttleB: constant(0.6), brakeA: constant(0), brakeB: constant(0.2), steerA: constant(0.1), steerB: constant(0.2),
  gearA: constant(4), gearB: constant(3), rpmA: constant(7000), rpmB: constant(6500), positionXA: x(0), positionZA: z(0), positionXB: x(3), positionZB: z(3), yawA: STEPS.map(angle), yawB: STEPS.map(angle),
  elapsedTimeA: STEPS.map((index) => index * 0.2), elapsedTimeB: STEPS.map((index) => index * 0.21),
};
const queryClient = new QueryClient();

const meta = {
  component: CompareTrackMap,
  args: {
    outline: x(0).map((value, index) => ({ x: value, z: z(0)[index]! })), outlineBounds: null, traces, lapAId: 1, lapBId: 2,
    segments: [
      { name: "T1", type: "corner", timeA: 4.212, timeB: 4.389, startFrac: 0, endFrac: 0.4 },
      { name: "Back straight", type: "straight", timeA: 6.84, timeB: 6.71, startFrac: 0.4, endFrac: 1 },
    ],
    hoveredDistanceRef: { current: 300 }, redrawRef: { current: null }, trackId: null, gameId: null,
  },
  parameters: { layout: "fullscreen" },
  decorators: [(Story) => (
    <QueryClientProvider client={queryClient}>
      <div className="[container:workspace_/_size] h-[720px] w-full bg-app-bg"><div className="h-full max-w-[464px]"><Story /></div></div>
    </QueryClientProvider>
  )],
} satisfies Meta<typeof CompareTrackMap>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByRole("heading", { name: "Overview" })).toBeVisible();
    await userEvent.click(canvas.getByRole("switch", { name: "Fixed View" }));
    await expect(canvas.getByRole("switch", { name: "Follow View" })).toBeChecked();
  },
};

export const NoOutline: Story = {
  args: { outline: [], segments: [] },
  play: async ({ canvas }) => {
    await expect(canvas.getAllByText("No track outline")).toHaveLength(2);
  },
};
