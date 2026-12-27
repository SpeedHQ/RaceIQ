import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { expect } from "storybook/test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Chassis } from "@raceiq/lap-replay/ui";
import { lapA, lapB, lapWithout, session, snapshotAt, TRACK_LENGTH } from "./fixtures/spectate-laps";
import { LapReplayHostProvider } from "../features/lap-replay-host";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
queryClient.setQueryData(queryKeys.settings, DEFAULT_DISPLAY_SETTINGS);
const withoutSprings = lapWithout(lapA, ["suspension.suspension-travel-m"]);

function ChassisStory({ comparing, distance, springs, width = "w-[28rem]" }: { comparing: boolean; distance: number; springs: boolean; width?: string }) {
  // The fixture records travel as compression-positive, which is Forza's convention (AMS2 reports extension).
  const pair = { ...session(comparing ? lapB : null, springs ? lapA : withoutSprings), gameId: "fm-2023" as const };
  return (
    <div className={`flex h-80 ${width} flex-col border border-app-border bg-app-bg px-3.5 pb-3 pt-3 text-app-detail`}>
      <Chassis pair={pair} snapshot={snapshotAt(distance)} />
    </div>
  );
}

const meta = {
  component: ChassisStory,
  args: { comparing: true, distance: 425, springs: true },
  argTypes: { distance: { control: { type: "range", min: 0, max: TRACK_LENGTH - 1, step: 5 } } },
  parameters: { layout: "padded" },
  decorators: [(Story) => <QueryClientProvider client={queryClient}><LapReplayHostProvider><Story /></LapReplayHostProvider></QueryClientProvider>],
} satisfies Meta<typeof ChassisStory>;
export default meta;
type Story = StoryObj<typeof meta>;

export const BrakingDive: Story = {
  play: async ({ canvasElement }) => {
    const carA = canvasElement.querySelector("[data-chassis-car='a']")!;
    await expect(carA.getAttribute("data-chassis-lean")).toBe("front");
    await expect(carA.querySelector("[data-chassis-wheel='FL']")?.getAttribute("data-chassis-tire-state")).toBe("LOCK");
    await expect(carA.querySelectorAll("[data-chassis-weight]")).toHaveLength(1);
  },
};
export const MidCorner: Story = { args: { distance: 600 } };
export const ExitWheelspin: Story = {
  args: { distance: 612 },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector("[data-chassis-car='b'] [data-chassis-wheel='RL']")?.getAttribute("data-chassis-tire-state")).toBe("SPIN");
  },
};
export const SingleLap: Story = { args: { comparing: false } };
export const NarrowCompare: Story = {
  args: { width: "w-[270px]", distance: 612 },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelectorAll("[data-chassis-car]")).toHaveLength(2);
  },
};
export const NoSuspensionRecorded: Story = {
  args: { comparing: false, springs: false },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector("[data-chassis-car='a']")?.getAttribute("data-chassis-lean")).toBe("unavailable");
    await expect(canvasElement.querySelectorAll("[data-chassis-weight]")).toHaveLength(0);
  },
};
