import type { Meta, StoryObj } from "@storybook/react";
import { QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { LivePage } from "../components/live/LivePage";
import { gameStore } from "@raceiq/client-platform/stores/game";
import { telemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { fakeSectors, fakeSessionLaps } from "@raceiq/overlays/sample-telemetry";
import { fakeFuelOnlyPit, fakeIRacingSemanticFixture } from "./fakeData";
import { LiveDashboardStoryFrame } from "./LiveDashboardStoryFrame";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: Infinity } },
});
queryClient.setQueryData(["laps", "iracing"], fakeSessionLaps);
queryClient.setQueryData(["track-name", "101", "iracing"], "Watkins Glen International");
queryClient.setQueryData(["car-name", "1001", "iracing"], "GT3");

function StoryDecorator({ story }: { story: React.ComponentType }) {
  const { schema, frame, view } = fakeIRacingSemanticFixture;
  telemetryStore.setState((prev) => ({
    ...prev,
    connected: true,
    telemetrySchema: schema,
    telemetryFrame: { ...frame, receivedAtMs: Date.now() },
    telemetryView: view,
    sectors: { ...fakeSectors, deltaReference: "best" },
    pit: fakeFuelOnlyPit,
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
      detectedGame: { id: "iracing", name: "iRacing" },
      currentSession: { id: 5, carId: "1001", trackId: "101" },
    },
  }));

  gameStore.setState((prev) => ({ ...prev, gameId: "iracing" }));

  // The page waits again once the last iRacing frame is a few seconds old.
  useEffect(() => {
    const timer = setInterval(() => telemetryStore.setState((prev) => ({ ...prev, telemetryFrame: { ...frame, receivedAtMs: Date.now() } })), 1000);
    return () => clearInterval(timer);
  }, [frame]);

  return <LiveDashboardStoryFrame queryClient={queryClient} story={story} />;
}

const meta: Meta<typeof LivePage> = {
  title: "Dashboards/IRacingLiveDashboard",
  component: LivePage,
  args: { gameId: "iracing" },
  decorators: [(Story) => <StoryDecorator story={Story} />],
  parameters: {
    layout: "fullscreen",
  },
};

export default meta;
type Story = StoryObj<typeof LivePage>;

export const VisualContract: Story = {};
