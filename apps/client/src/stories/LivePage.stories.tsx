import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { QueryClient } from "@tanstack/react-query";
import type { ComponentType } from "react";
import { expect } from "storybook/test";
import { telemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { LivePage } from "../components/live/LivePage";
import { LiveDashboardStoryFrame } from "./LiveDashboardStoryFrame";

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });

function WaitingFrame({ story }: { story: ComponentType }) {
  telemetryStore.setState((prev) => ({ ...prev, connected: true, telemetryFrame: null, telemetryView: null, sectors: null, pit: null, sessionLaps: [], isRaceOn: false, serverStatus: null }));
  return <LiveDashboardStoryFrame queryClient={queryClient} story={story} />;
}

const meta = {
  component: LivePage,
  decorators: [(Story) => <WaitingFrame story={Story} />],
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof LivePage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const WaitingForTelemetry: Story = {
  play: async ({ canvas }) => { await expect(await canvas.findByText("Waiting for telemetry")).toBeVisible(); },
};

export const WaitingForIRacing: Story = { args: { gameId: "iracing" } };
