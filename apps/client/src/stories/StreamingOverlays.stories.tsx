import type { Meta, StoryObj } from "@storybook/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import { OVERLAY_WIDGETS, OVERLAY_WIDGET_SIZES, type OverlayHostStatus, type OverlayLayoutV1, type OverlayWidget } from "@raceiq/shared/overlays/layout";
import type { LiveTelemetryFrameMessageV1, LiveTelemetrySchemaMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import { overlayWidgetCopy } from "../components/streaming/OverlayLayoutEditor";
import { OverlayCanvas } from "../components/streaming/OverlayCanvas";
import { StreamingPage } from "../components/streaming/StreamingPage";
import { StreamOverlay } from "../components/streaming/StreamOverlay";
import { OVERLAY_HOST_QUERY_KEY } from "../hooks/useOverlayHost";
import { useOverlayData } from "../hooks/useOverlayData";
import { OVERLAY_LAYOUT_QUERY_KEY } from "../hooks/useOverlayLayout";
import { buildLiveTelemetryView, type LiveTelemetryView } from "../lib/live-telemetry-view";
import type { OverlayConfig } from "../lib/streaming-config";
import { gameStore } from "../stores/game";
import { DEFAULT_DISPLAY_SETTINGS, telemetryStore } from "../stores/telemetry";
import { fakeF1SemanticFixture, fakeForzaSemanticFixture, fakePit, fakeSectors, fakeSessionLaps } from "./fakeData";

interface LiveFixture {
  schema: LiveTelemetrySchemaMessageV1;
  frame: LiveTelemetryFrameMessageV1;
  view: LiveTelemetryView;
}

interface Channel {
  id: string;
  unit: string | null;
  value: unknown;
}

/** Appends native channels the overlay widgets read on top of a dashboard fixture. */
function withChannels(base: LiveFixture, suffix: string, channels: readonly Channel[], context: LiveTelemetryFrameMessageV1["context"]): LiveFixture {
  const schema: LiveTelemetrySchemaMessageV1 = {
    ...base.schema,
    schemaId: `${base.schema.schemaId}-${suffix}`,
    definitions: [
      ...base.schema.definitions,
      ...channels.map(({ id, unit }) => ({ semanticId: id, unit, mappingStatus: "direct" as const, schemaVersion: "1", limitations: [] })),
    ],
  };
  const frame: LiveTelemetryFrameMessageV1 = {
    ...base.frame,
    schemaId: schema.schemaId,
    values: [...base.frame.values, ...channels.map(({ value }) => value)] as never[],
    context,
  };
  return { schema, frame, view: buildLiveTelemetryView(schema, frame)! };
}

// F1 25 publishes competitor gaps, session clock, FIA flags and safety-car state natively.
const F1_OVERLAY_FIXTURE = withChannels(
  fakeF1SemanticFixture,
  "overlays",
  [
    { id: "race.competitor.position", unit: null, value: [1, 2, 3, 4, 5] },
    { id: "timing.competitor.gap-to-ahead", unit: "s", value: [0, 1.204, 0.842, 1.517, 2.031] },
    { id: "race.competitor.driver-name", unit: null, value: ["A. Driver", "B. Racer", "C. Player", "D. Pace", "E. Apex"] },
    { id: "session.session-type", unit: null, value: "race" },
    { id: "timing.session-time-left-ms", unit: "ms", value: 1_234_000 },
    { id: "timing.total-laps", unit: null, value: 12 },
    { id: "diagnostics.vehicle-fia-flags", unit: null, value: 3 },
    { id: "race.safety-car-status", unit: null, value: 2 },
  ],
  { sectors: fakeSectors, pit: fakePit },
);

// Forza reports no competitor timing, session clock or flags; its timing widgets must say so.
const FORZA_OVERLAY_FIXTURE: LiveFixture = fakeForzaSemanticFixture;

const LIVE_HOST: OverlayHostStatus = { state: "running", editing: false };
const EDITING_HOST: OverlayHostStatus = { state: "running", editing: true };

const SAMPLE_LAYOUT: OverlayLayoutV1 = {
  version: 1,
  unit: "metric",
  placements: [
    { id: "relative-1", widget: "relative", enabled: true, monitor: null, x: 40, y: 640, width: 420, height: 260, opacity: 0.9 },
    { id: "delta-1", widget: "delta", enabled: true, monitor: null, x: 640, y: 40, width: 640, height: 80, opacity: 1 },
    { id: "flags-1", widget: "flags", enabled: false, monitor: null, x: 1460, y: 40, width: 420, height: 120, opacity: 0.8 },
  ],
};

const CANVAS_MONITORS = [{ id: "primary", primary: true, x: 0, y: 0, width: 1280, height: 720 }];

const CANVAS_LAYOUT: OverlayLayoutV1 = {
  version: 1,
  unit: "metric",
  placements: [
    { id: "relative-1", widget: "relative", enabled: true, monitor: null, x: 40, y: 400, width: 420, height: 260, opacity: 0.9 },
    { id: "delta-1", widget: "delta", enabled: true, monitor: null, x: 40, y: 40, width: 640, height: 80, opacity: 1 },
    { id: "fuel-1", widget: "fuel", enabled: true, monitor: null, x: 900, y: 400, width: 300, height: 200, opacity: 1 },
  ],
};

function makeQueryClient(host: OverlayHostStatus, layout: OverlayLayoutV1 = SAMPLE_LAYOUT): QueryClient {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  queryClient.setQueryData(["settings"], DEFAULT_DISPLAY_SETTINGS);
  queryClient.setQueryData(OVERLAY_LAYOUT_QUERY_KEY, layout);
  queryClient.setQueryData(OVERLAY_HOST_QUERY_KEY, host);
  return queryClient;
}

/**
 * Publishes the fixture as a live stream. Overlays mark frames older than two seconds as stale,
 * so the same frame is re-sent with a new sequence until the story unmounts.
 */
function useLiveStream(fixture: LiveFixture | null): void {
  if (fixture) {
    telemetryStore.setState((previous) => ({
      ...previous,
      connected: true,
      telemetrySchema: fixture.schema,
      telemetryFrame: fixture.frame,
      telemetryView: fixture.view,
      sectors: fixture.frame.context.sectors ?? null,
      pit: fixture.frame.context.pit ?? null,
      sessionLaps: fakeSessionLaps,
      isRaceOn: true,
    }));
    gameStore.setState((previous) => ({ ...previous, gameId: fixture.schema.simulator }));
  } else {
    telemetryStore.setState((previous) => ({ ...previous, connected: false, telemetrySchema: null, telemetryFrame: null, telemetryView: null, isRaceOn: false }));
  }

  useEffect(() => {
    if (!fixture) return;
    let sequence = fixture.frame.sequence;
    const timer = window.setInterval(() => {
      sequence += 1;
      const frame = { ...fixture.frame, sequence };
      telemetryStore.setState((previous) => ({ ...previous, telemetryFrame: frame, telemetryView: buildLiveTelemetryView(fixture.schema, frame) ?? null }));
    }, 500);
    return () => window.clearInterval(timer);
  }, [fixture]);
}

/** Largest preview edge; full-screen widgets such as the recap are scaled down to fit. */
const PREVIEW_MAX_WIDTH = 640;

function WidgetPreview({ widget }: { widget: OverlayWidget }) {
  const config: OverlayConfig = { widget, unit: "metric" };
  const data = useOverlayData(config);
  const size = OVERLAY_WIDGET_SIZES[widget];
  const scale = Math.min(1, PREVIEW_MAX_WIDTH / size.width);
  return (
    <figure className="m-0 space-y-1">
      <figcaption className="text-xs font-medium text-app-text-secondary">{overlayWidgetCopy(widget).title}</figcaption>
      <div className="relative" style={{ width: size.width * scale, height: size.height * scale }}>
        <StreamOverlay config={config} data={data} />
      </div>
    </figure>
  );
}

function WidgetGallery({ fixture, widgets }: { fixture: LiveFixture | null; widgets: readonly OverlayWidget[] }) {
  useLiveStream(fixture);
  return (
    <div className="flex flex-wrap items-start gap-6 p-6">
      {widgets.map((widget) => <WidgetPreview key={widget} widget={widget} />)}
    </div>
  );
}

function StoryShell({ host, layout, children }: { host: OverlayHostStatus; layout?: OverlayLayoutV1; children: ReactNode }) {
  const [queryClient] = useState(() => makeQueryClient(host, layout));
  return (
    <QueryClientProvider client={queryClient}>
      {/* The app stylesheet hides body overflow, so the story scrolls its own container. */}
      <div className="h-screen overflow-y-auto bg-app-bg text-app-text">{children}</div>
    </QueryClientProvider>
  );
}

const TIMING_WIDGETS = ["relative", "delta", "session", "flags"] as const satisfies readonly OverlayWidget[];

const meta: Meta = {
  title: "Streaming/Overlays",
  parameters: { layout: "fullscreen" },
};

export default meta;
type Story = StoryObj;

/** Every overlay widget on a live F1 25 stream, as rendered in a browser source or desktop overlay. */
export const AllWidgetsLive: Story = {
  render: () => (
    <StoryShell host={LIVE_HOST}>
      <WidgetGallery fixture={F1_OVERLAY_FIXTURE} widgets={OVERLAY_WIDGETS} />
    </StoryShell>
  ),
};

/** Timing widgets on a game without the native channels: each says it is unavailable instead of showing zeros. */
export const TimingWidgetsUnsupported: Story = {
  render: () => (
    <StoryShell host={LIVE_HOST}>
      <WidgetGallery fixture={FORZA_OVERLAY_FIXTURE} widgets={TIMING_WIDGETS} />
    </StoryShell>
  ),
};

/** Overlay status when the server connection is lost. */
export const WidgetsDisconnected: Story = {
  render: () => (
    <StoryShell host={LIVE_HOST}>
      <WidgetGallery fixture={null} widgets={[...TIMING_WIDGETS, "driving", "trackmap"]} />
    </StoryShell>
  ),
};

function CanvasStory() {
  useLiveStream(F1_OVERLAY_FIXTURE);
  return <OverlayCanvas monitors={CANVAS_MONITORS} />;
}

/** Desktop overlay canvas in edit mode: dimmed screen, draggable widgets with resize handles and the in-page toolbar. */
export const DesktopCanvasEditing: Story = {
  render: () => (
    <StoryShell host={EDITING_HOST} layout={CANVAS_LAYOUT}>
      <CanvasStory />
    </StoryShell>
  ),
};

/** Desktop overlay canvas while driving: widgets only, nothing captures the mouse. */
export const DesktopCanvasLocked: Story = {
  render: () => (
    <StoryShell host={LIVE_HOST} layout={CANVAS_LAYOUT}>
      <CanvasStory />
    </StoryShell>
  ),
};

function StreamingTabPage() {
  useLiveStream(null);
  return <StreamingPage />;
}

/** Streaming tab: desktop host controls, saved overlay layout editor and sample widget previews. */
export const StreamingTab: Story = {
  render: () => (
    <StoryShell host={LIVE_HOST}>
      <StreamingTabPage />
    </StoryShell>
  ),
};
