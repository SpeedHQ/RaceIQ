import type { Meta, StoryObj } from "@storybook/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect } from "react";
import { LiveTestDashboard } from "@raceiq/setups/ui";
import { AnalyseTrackPanel } from "@/components/analyse/AnalyseTrackPanel";
import { DEFAULT_DISPLAY_SETTINGS, telemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { fakeSectors, fakeSessionLaps, makeSemanticFixture } from "@raceiq/overlays/sample-telemetry";
import { fakeAccPacket } from "./fakeData";
import { fakeSectorTimes, generateFakeLapTelemetry } from "./setupEngineerFakeLap";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: Infinity } },
});

// Simple oval outline so the track position panel has something to draw.
// NOTE: AnalyseTrackMap's Point type is { x, z } (not { x, y }) — using `y`
// makes minZ/maxZ NaN and the track renders as nothing (black panel).
const fakeOutline = Array.from({ length: 64 }, (_, i) => {
  const t = (i / 64) * Math.PI * 2;
  return { x: Math.cos(t) * 400, z: Math.sin(t) * 200 };
});
queryClient.setQueryData(["track-outline", "7", "acc"], fakeOutline);
queryClient.setQueryData(["track-boundaries", "7", "acc"], null);
queryClient.setQueryData(["settings"], DEFAULT_DISPLAY_SETTINGS);

// Full lap trace so the live tyre bars have a real min→max range to render, not a single point.
const liveTrace = generateFakeLapTelemetry();
const semanticLiveTrace = liveTrace.map((packet, sequence) => {
  const fixture = makeSemanticFixture(packet);
  return {
    ...fixture,
    frame: { ...fixture.frame, sequence },
    view: { ...fixture.view, sequence },
  };
});
const liveViews: LiveTelemetryView[] = semanticLiveTrace.map((fixture) => fixture.view);
queryClient.setQueryData(["lap-semantic-telemetry", 10, "acc"], liveViews);
queryClient.setQueryData(["lap-telemetry", 10], { telemetry: liveTrace, sectorTimes: fakeSectorTimes });

function StoryDecorator({ children, animate }: { children: React.ReactNode; animate: boolean }) {
  // Seed the store once on mount. Doing this in the render body sets state with
  // fresh object refs every render, which re-triggers subscribers → infinite
  // "Maximum update depth exceeded" loop (and a UI that never stops updating).
  useEffect(() => {
    const fixture = semanticLiveTrace.at(-1) ?? makeSemanticFixture(fakeAccPacket);
    telemetryStore.setState({
      connected: true,
      // Last frame of the pre-seeded lap so appending it doesn't reset the trace.
      telemetrySchema: fixture.schema,
      telemetryFrame: fixture.frame,
      telemetryView: fixture.view,
      sectors: fakeSectors,
      sessionLaps: fakeSessionLaps,
      isRaceOn: true,
    });
  }, []);

  // `animate` Storybook control replays the lap continuously (off by default).
  useEffect(() => {
    if (!animate) return;
    let i = 0;
    const id = setInterval(() => {
      i = (i + 1) % semanticLiveTrace.length;
      const fixture = semanticLiveTrace[i];
      telemetryStore.setState({ telemetryFrame: fixture.frame, telemetryView: fixture.view });
    }, 50);
    return () => clearInterval(id);
  }, [animate]);

  return (
    <QueryClientProvider client={queryClient}>
      <div style={{ height: "100vh", overflow: "hidden", background: "var(--app-bg)" }}>{children}</div>
    </QueryClientProvider>
  );
}

const meta: Meta<typeof LiveTestDashboard & { animate: boolean }> = {
  title: "Dashboards/Experiments/LiveTestDashboard",
  component: LiveTestDashboard,
  argTypes: {
    // @ts-expect-error — story-only control, not a LiveTestDashboard prop
    animate: { control: "boolean", description: "Replay the fake lap continuously" },
  },
  decorators: [
    // @ts-expect-error — animate is a story-only arg, not a component prop
    (Story, ctx) => (
      <StoryDecorator animate={Boolean(ctx.args.animate)}>
        <Story />
      </StoryDecorator>
    ),
  ],
  parameters: { layout: "fullscreen" },
};

export default meta;
type Story = StoryObj<typeof LiveTestDashboard>;

export const Default: Story = {
  // @ts-expect-error — animate is a story-only arg, not a component prop
  args: { TrackPanel: AnalyseTrackPanel, gameId: "acc", trackId: "7", initialViews: liveViews, animate: false },
};
