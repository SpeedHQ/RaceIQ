import type { Meta, StoryObj } from "@storybook/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import { DEFAULT_OVERLAY_SELECTION, OVERLAY_WIDGETS, OVERLAY_WIDGET_SIZES, type ActiveOverlayLayout, type DisplayedOverlayLayout, type OverlayHostStatus, type OverlayLayoutV1, type OverlayPresetV1, type OverlayWidget } from "@raceiq/overlays/contracts";
import { OVERLAY_DISPLAYED_LAYOUT_QUERY_KEY, OVERLAY_HOST_QUERY_KEY, OverlayCanvas, GameOverlayPage, StreamOverlay, StreamingPage, getF1OverlayFixture, overlayActiveLayoutQueryKey, overlayPresetsQueryKey, overlayWidgetCopy, useOverlayData, type LiveFixture, type OverlayConfig } from "@raceiq/overlays/ui";
import { buildLiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { gameStore } from "@raceiq/client-platform/stores/game";
import { DEFAULT_DISPLAY_SETTINGS, telemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { fakeSessionLaps } from "@raceiq/overlays/sample-telemetry";
import { fakeForzaSemanticFixture, fakeIRacingSemanticFixture, fakeLastPitTires } from "./fakeData";

// Forza reports no competitor timing, session clock or flags; its timing widgets must say so.
const FORZA_OVERLAY_FIXTURE: LiveFixture = fakeForzaSemanticFixture;

const IRACING_LAST_PIT_FIXTURE: LiveFixture = {
  ...fakeIRacingSemanticFixture,
  frame: { ...fakeIRacingSemanticFixture.frame, context: { ...fakeIRacingSemanticFixture.frame.context, lastPitTires: fakeLastPitTires } },
  view: { ...fakeIRacingSemanticFixture.view, lastPitTires: fakeLastPitTires },
};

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
    { id: "radar-1", widget: "radar", enabled: true, monitor: null, x: 1300, y: 640, width: 360, height: 360, opacity: 1 },
  ],
};

const STORY_GAME_ID = "f1-2025";
const SAVED_LAYOUT_ID = "story-race";

function makeQueryClient(host: OverlayHostStatus, layout: OverlayLayoutV1, selection: string): QueryClient {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  queryClient.setQueryData(["settings"], DEFAULT_DISPLAY_SETTINGS);
  const active: ActiveOverlayLayout = { gameId: STORY_GAME_ID, selection, layout };
  queryClient.setQueryData<DisplayedOverlayLayout>(OVERLAY_DISPLAYED_LAYOUT_QUERY_KEY, active);
  queryClient.setQueryData<ActiveOverlayLayout>(overlayActiveLayoutQueryKey(STORY_GAME_ID), active);
  queryClient.setQueryData<OverlayPresetV1[]>(overlayPresetsQueryKey(STORY_GAME_ID), [
    { id: SAVED_LAYOUT_ID, gameId: STORY_GAME_ID, name: "Race", layout, updatedAt: "2026-01-01T00:00:00.000Z" },
  ]);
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

function WidgetPreview({ widget, sample = false }: { widget: OverlayWidget; sample?: boolean }) {
  const config: OverlayConfig = { widget, unit: "metric" };
  const data = useOverlayData(config);
  const size = OVERLAY_WIDGET_SIZES[widget];
  const scale = Math.min(1, PREVIEW_MAX_WIDTH / size.width);
  return (
    <figure className="m-0 space-y-1">
      <figcaption className="text-xs font-medium text-app-text-secondary">{overlayWidgetCopy(widget).title}</figcaption>
      <div className="relative" style={{ width: size.width * scale, height: size.height * scale }}>
        <StreamOverlay config={config} data={data} sample={sample} />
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

function StoryShell({ host, layout = SAMPLE_LAYOUT, selection = SAVED_LAYOUT_ID, children }: { host: OverlayHostStatus; layout?: OverlayLayoutV1; selection?: string; children: ReactNode }) {
  const [queryClient] = useState(() => makeQueryClient(host, layout, selection));
  return (
    <QueryClientProvider client={queryClient}>
      {/* The app stylesheet hides body overflow, so the story scrolls its own container. */}
      <div className="h-screen overflow-y-auto bg-app-bg text-app-text">{children}</div>
    </QueryClientProvider>
  );
}

const SAMPLE_WIDGETS = ["experiment", "recap", "electronics", "damage", "standings", "inputs", "trackmap", "fuel"] as const satisfies readonly OverlayWidget[];
const TIMING_WIDGETS = ["relative", "delta", "segments", "session", "flags"] as const satisfies readonly OverlayWidget[];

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
      <WidgetGallery fixture={getF1OverlayFixture()} widgets={OVERLAY_WIDGETS} />
    </StoryShell>
  ),
};

const STACKED_COLUMN = ["relative", "laps", "fuel", "ers"] as const satisfies readonly OverlayWidget[];
const STACKED_WIDE_COLUMN = ["delta", "driving", "inputs", "sectors"] as const satisfies readonly OverlayWidget[];
const STACKED_ROW = ["brakepoints", "throttlepoints", "weather"] as const satisfies readonly OverlayWidget[];
const STACKED_OPACITY = 0.9;

function StackedWidget({ widget, stacked }: { widget: OverlayWidget; stacked: boolean }) {
  const config: OverlayConfig = { widget, unit: "metric", opacity: STACKED_OPACITY };
  const data = useOverlayData(config);
  return (
    <div className="group/overlay relative shrink-0" style={OVERLAY_WIDGET_SIZES[widget]} data-join-top={stacked || undefined}>
      <StreamOverlay config={config} data={data} />
    </div>
  );
}

function StackedStory() {
  useLiveStream(getF1OverlayFixture());
  return (
    <div className="min-h-full w-max min-w-full p-10" style={{ background: "linear-gradient(170deg, var(--metric-rain) 0%, var(--app-text) 35%, var(--status-success) 55%, var(--app-text-dim) 100%)" }}>
      <div className="flex items-start gap-10">
        <div>{STACKED_COLUMN.map((widget, index) => <StackedWidget key={widget} widget={widget} stacked={index > 0} />)}</div>
        <div>{STACKED_WIDE_COLUMN.map((widget, index) => <StackedWidget key={widget} widget={widget} stacked={index > 0} />)}</div>
      </div>
      <div className="mt-10 flex">{STACKED_ROW.map((widget) => <StackedWidget key={widget} widget={widget} stacked={false} />)}</div>
    </div>
  );
}

/** Race widgets placed flush in columns and in a row over a bright picture: one surface, aligned text, no seams. */
export const Stacked: Story = {
  render: () => <StoryShell host={LIVE_HOST}><StackedStory /></StoryShell>,
};

/** Widgets that need a finished session, a running experiment or car systems the live stream lacks, on sample data. */
export const SampleWidgets: Story = {
  render: () => (
    <StoryShell host={LIVE_HOST}>
      <div className="flex flex-wrap items-start gap-6 p-6">
        {SAMPLE_WIDGETS.map((widget) => <WidgetPreview key={widget} widget={widget} sample />)}
      </div>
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

function pitWaitingFixture(): LiveFixture {
  const fixture = getF1OverlayFixture();
  return { ...fixture, frame: { ...fixture.frame, context: { ...fixture.frame.context, pit: null } } };
}

/** Pit estimate before the first completed lap: live fuel and tire gauges, empty lap estimates. */
export const PitEstimateWaiting: Story = {
  render: () => (
    <StoryShell host={LIVE_HOST}>
      <WidgetGallery fixture={pitWaitingFixture()} widgets={["pit"]} />
    </StoryShell>
  ),
};

/** iRacing only measures tires at pit stops, so the widget shows how long the reading has been unchanged. */
export const TiresFromLastPit: Story = {
  render: () => (
    <StoryShell host={LIVE_HOST}>
      <WidgetGallery fixture={IRACING_LAST_PIT_FIXTURE} widgets={["tires"]} />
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

function CanvasStory({ fixture = getF1OverlayFixture() }: { fixture?: LiveFixture | null }) {
  useLiveStream(fixture);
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

const MENU_LAYOUT: OverlayLayoutV1 = {
  version: 1,
  unit: "metric",
  placements: [{ id: "menu-1", widget: "menu", enabled: true, monitor: null, x: 40, y: 40, width: 56, height: 56, opacity: 1 }],
};

/** Desktop overlay canvas in use: the menu button opens the fuel calculator and the other tools. */
export const DesktopCanvasMenu: Story = {
  render: () => (
    <StoryShell host={LIVE_HOST} layout={MENU_LAYOUT}>
      <CanvasStory />
    </StoryShell>
  ),
};

/** Edit mode before the game sends telemetry: placed widgets show their sample design. */
export const DesktopCanvasEditingNoTelemetry: Story = {
  render: () => (
    <StoryShell host={EDITING_HOST} layout={CANVAS_LAYOUT}>
      <CanvasStory fixture={null} />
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

/** Streaming page: sample widget previews and OBS browser-source URLs. */
export const StreamingTab: Story = {
  render: () => (
    <StoryShell host={LIVE_HOST}>
      <StreamingTabPage />
    </StoryShell>
  ),
};

/** Game overlay page: desktop host controls and the editor on the game's active saved layout. */
export const GameOverlay: Story = {
  render: () => (
    <StoryShell host={LIVE_HOST}>
      <GameOverlayPage />
    </StoryShell>
  ),
};

/** Game overlay page on a starter: read-only, so the page says that saving creates a copy. */
export const GameOverlayStarter: Story = {
  render: () => (
    <StoryShell host={LIVE_HOST} selection={DEFAULT_OVERLAY_SELECTION}>
      <GameOverlayPage />
    </StoryShell>
  ),
};

/** Game overlay page outside RaceIQ Desktop: install notice with the release page link. */
export const GameOverlayDesktopRequired: Story = {
  render: () => (
    <StoryShell host={{ state: "unsupported", reason: "no-desktop-host", editing: false }}>
      <GameOverlayPage />
    </StoryShell>
  ),
};
