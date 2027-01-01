import type { Meta, StoryObj } from "@storybook/react";
import { QueryClient } from "@tanstack/react-query";
import { LivePage } from "../components/live/LivePage";
import { gameStore } from "@raceiq/client-platform/stores/game";
import { DEFAULT_DISPLAY_SETTINGS, telemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { fakePit, fakeSectors, fakeSessionLaps } from "@raceiq/overlays/sample-telemetry";
import { fakeForzaSemanticFixture } from "./fakeData";
import { LiveDashboardStoryFrame } from "./LiveDashboardStoryFrame";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: Infinity } },
});
queryClient.setQueryData(["laps", "fm-2023"], fakeSessionLaps);
queryClient.setQueryData(["track-name", "7", "fm-2023"], "Road America");
queryClient.setQueryData(["car-name", "1742", "fm-2023"], "BMW M4");
queryClient.setQueryData(["settings"], DEFAULT_DISPLAY_SETTINGS);

function StoryDecorator({ story, lasts }: { story: React.ComponentType; lasts: boolean }) {
  const { schema, frame, view } = fakeForzaSemanticFixture;
  telemetryStore.setState({
    connected: true,
    telemetrySchema: schema,
    telemetryFrame: { ...frame, context: { ...frame.context, tireCompound: "medium" } },
    telemetryView: view,
    sectors: { ...fakeSectors, deltaReference: "best" },
    pit: lasts ? { ...fakePit, pitRequired: false, pitInLaps: null, limitedBy: null } : fakePit,
    sessionLaps: fakeSessionLaps,
    isRaceOn: true,
    udpPps: 60,
    packetsPerSec: 60,
    serverStatus: {
      udpPps: 60,
      telemetryPps: 60,
      isRaceOn: true,
      droppedPackets: 0,
      udpPort: 5300,
      detectedGame: { id: "fm-2023", name: "Forza Motorsport" },
      currentSession: { id: 2, carId: "1742", trackId: "7" },
    },
  });

  gameStore.setState((prev) => ({ ...prev, gameId: "fm-2023" }));

  return <LiveDashboardStoryFrame queryClient={queryClient} story={story} />;
}

const meta: Meta<typeof LivePage> = {
  title: "Dashboards/ForzaLiveDashboard",
  component: LivePage,
  decorators: [(Story, { parameters }) => <StoryDecorator story={Story} lasts={parameters.lastsToFinish === true} />],
  parameters: {
    layout: "fullscreen",
  },
};

export default meta;
type Story = StoryObj<typeof LivePage>;

export const VisualContract: Story = {};
export const LastsToFinish: Story = { parameters: { lastsToFinish: true } };
