import type { Meta, StoryObj } from "@storybook/react";
import { QueryClient } from "@tanstack/react-query";
import { LivePage } from "../components/live/LivePage";
import { gameStore } from "@raceiq/client-platform/stores/game";
import { telemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { fakePit, fakeSectors, fakeSessionLaps } from "@raceiq/overlays/sample-telemetry";
import { fakeAcEvoSemanticFixture } from "./fakeData";
import { LiveDashboardStoryFrame } from "./LiveDashboardStoryFrame";
import type { StandingsBoard } from "./screen-standings-api";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: Infinity } },
});
queryClient.setQueryData(["laps", "ac-evo"], fakeSessionLaps);
queryClient.setQueryData(["track-name", JSON.stringify(["Spa", ""]), "ac-evo"], "Spa-Francorchamps");
queryClient.setQueryData(["car-name", "lamborghini_huracan_gt3_evo2", "ac-evo"], "Lamborghini Huracán GT3 EVO2");

const board = (enabled: boolean): StandingsBoard => ({
  gameId: "ac-evo", enabled, playerPosition: 4,
  cars: [
    { position: 3, name: "Test Ahead", side: "ahead", gapS: 0.9, didNotFinish: false, penalty: null, pitStops: null, offLap: false, inPit: null },
    { position: 5, name: "Test Behind", side: "behind", gapS: 9.6, didNotFinish: false, penalty: null, pitStops: null, offLap: false, inPit: null },
    { position: 6, name: "Test Third", side: "behind", gapS: 17.4, didNotFinish: false, penalty: { kind: "time", seconds: 5 }, pitStops: null, offLap: false, inPit: null },
  ],
});

function StoryDecorator({ story, standings }: { story: React.ComponentType; standings?: StandingsBoard }) {
  const { schema, frame, view } = fakeAcEvoSemanticFixture;
  telemetryStore.setState((prev) => ({
    ...prev,
    connected: true,
    telemetrySchema: schema,
    telemetryFrame: frame,
    telemetryView: view,
    sectors: { ...fakeSectors, deltaReference: "best" },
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

  return <LiveDashboardStoryFrame queryClient={queryClient} story={story} standings={standings} />;
}

const meta: Meta<typeof LivePage> = {
  title: "Dashboards/AcEvoLiveDashboard",
  component: LivePage,
  decorators: [(Story, { parameters }) => <StoryDecorator story={Story} standings={parameters.standings} />],
  parameters: {
    layout: "fullscreen",
  },
};

export default meta;
type Story = StoryObj<typeof LivePage>;

export const VisualContract: Story = {};

export const StandingsReading: Story = { parameters: { standings: board(true) } };

export const StandingsOff: Story = { parameters: { standings: board(false) } };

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
