import type { Meta, StoryObj } from "@storybook/react";
import { QueryClient } from "@tanstack/react-query";
import { AccLiveDashboard } from "../components/acc/AccLiveDashboard";
import { gameStore } from "@raceiq/client-platform/stores/game";
import { telemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { fakePit, fakeSectors, fakeSessionLaps } from "@raceiq/overlays/sample-telemetry";
import { fakeAcEvoSemanticFixture } from "./fakeData";
import { LiveDashboardStoryFrame } from "./LiveDashboardStoryFrame";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: Infinity } },
});
queryClient.setQueryData(["laps", "ac-evo"], fakeSessionLaps);
queryClient.setQueryData(["track-name", JSON.stringify(["Spa", ""]), "ac-evo"], "Spa-Francorchamps");
queryClient.setQueryData(["car-name", "lamborghini_huracan_gt3_evo2", "ac-evo"], "Lamborghini Huracán GT3 EVO2");

function StoryDecorator({ story }: { story: React.ComponentType }) {
  const { schema, frame, view } = fakeAcEvoSemanticFixture;
  telemetryStore.setState((prev) => ({
    ...prev,
    connected: true,
    telemetrySchema: schema,
    telemetryFrame: frame,
    telemetryView: view,
    sectors: fakeSectors,
    pit: fakePit,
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
      detectedGame: { id: "ac-evo", name: "Assetto Corsa EVO" },
      currentSession: { id: 4, carId: "lamborghini_huracan_gt3_evo2", trackId: JSON.stringify(["Spa", ""]) },
    },
  }));

  gameStore.setState((prev) => ({ ...prev, gameId: "ac-evo" }));

  return <LiveDashboardStoryFrame queryClient={queryClient} story={story} />;
}

const meta: Meta<typeof AccLiveDashboard> = {
  title: "Dashboards/AcEvoLiveDashboard",
  component: AccLiveDashboard,
  args: { gameId: "ac-evo" },
  decorators: [(Story) => <StoryDecorator story={Story} />],
  parameters: {
    layout: "fullscreen",
  },
};

export default meta;
type Story = StoryObj<typeof AccLiveDashboard>;

export const VisualContract: Story = {};

/** Two invalid laps: the lap time chart plots them in the danger colour without pace reference lines. */
export const InvalidLaps: Story = {
  decorators: [
    (Story) => {
      telemetryStore.setState((prev) => ({
        ...prev,
        sessionLaps: fakeSessionLaps.slice(0, 2).map((lap) => ({ ...lap, isValid: false, invalidReason: "track limits" })),
      }));
      return <Story />;
    },
  ],
};
