import { createElement, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";
import { OVERLAY_WIDGET_SIZES, type OverlayConfig, type OverlayWidget } from "../lib/streaming-config";
import type { OverlayData } from "../lib/streaming-data";
import type { ExperimentRunView } from "@raceiq/shared/racing/experiments/run";
import { useVisibleExperimentRun } from "../hooks/useExperimentPanel";
import { SAMPLE_EXPERIMENT_RUN } from "../lib/experiment-run";
import { ExperimentWidget } from "./widgets/ExperimentWidget";
import { PedalInputGraph, SteeringInputGraph } from "./InputGraph";
import { OverlayPanel } from "./overlay-ui";
import { PitWindowWidget, RaceWidget } from "./widgets/DashboardCardWidgets";
import { DamageWidget, ElectronicsWidget, ErsWidget, FuelWidget, TiresWidget } from "./widgets/CarWidgets";
import { DeltaWidget } from "./widgets/DeltaWidget";
import { SegmentsWidget } from "./widgets/SegmentsWidget";
import { DistanceWidget, DrivingWidget, LapsWidget, SectorsWidget, TimingWidget } from "./widgets/DriverWidgets";
import { FlagsWidget } from "./widgets/FlagsWidget";
import { MenuButton } from "./widgets/MenuWidget";
import { RaceTimelineWidget } from "./widgets/RaceTimelineWidget";
import { RaceOrderWidget } from "./widgets/RaceWidgets";
import { RecapWidget, type RecapSample } from "./widgets/RecapWidget";
import { RadarWidget } from "./widgets/RadarWidget";
import { RelativeWidget } from "./widgets/RelativeWidget";
import { SessionWidget } from "./widgets/SessionWidget";
import { GForceWidget, PaceWidget, TrackMapWidget, WeatherConditionsWidget } from "./widgets/VisualWidgets";
import { BrakePointsWidget, FuelGaugeWidget, PitWidget, ThrottlePointsWidget, TireGaugesWidget } from "./widgets/PracticeWidgets";
import { DEFAULT_INPUT_MARKER_REFERENCE, type InputMarkerReference } from "@raceiq/shared/racing/live/input-markers";
import type { TrackMapZoom } from "../../contracts/layout";
import { OverlayEditingContext, OverlaySampleContext } from "../lib/overlay-widgets/sample";
import { getSampleOverlayTelemetry, SAMPLE_RECAP, sampleOverlayData } from "./overlay-sample";
import { m } from "@raceiq/client-platform/messages";

interface WidgetProps { data: OverlayData; unit: OverlayConfig["unit"]; recapSample?: RecapSample; mapZoom: TrackMapZoom; mapZoomLevel?: number }

/** Widgets that read the timing feed directly and own their unavailable/waiting state. */
type FeedWidgetId = "relative" | "radar" | "delta" | "segments" | "session" | "flags" | "brakepoints" | "throttlepoints" | "pit" | "fuelgauge" | "tiregauges" | "pitwindow" | "racetimeline" | "race";
interface FeedWidgetProps { unit: OverlayConfig["unit"]; reference: InputMarkerReference; audibleCountdown: boolean }
const FEED_WIDGETS: Record<FeedWidgetId, ComponentType<FeedWidgetProps>> = {
  relative: RelativeWidget,
  radar: RadarWidget,
  delta: DeltaWidget,
  segments: SegmentsWidget,
  session: SessionWidget,
  flags: FlagsWidget,
  brakepoints: BrakePointsWidget,
  throttlepoints: ThrottlePointsWidget,
  pit: PitWidget,
  fuelgauge: FuelGaugeWidget,
  tiregauges: TireGaugesWidget,
  pitwindow: PitWindowWidget,
  racetimeline: RaceTimelineWidget,
  race: RaceWidget,
};

function isFeedWidget(widget: OverlayWidget): widget is FeedWidgetId {
  return Object.hasOwn(FEED_WIDGETS, widget);
}

const WIDGETS: Record<Exclude<OverlayWidget, FeedWidgetId>, (props: WidgetProps) => ReactNode> = {
  driving: ({ data }) => <DrivingWidget data={data} />,
  inputs: ({ data }) => <PedalInputGraph data={data} />,
  steering: ({ data }) => <SteeringInputGraph data={data} />,
  timing: ({ data }) => <TimingWidget data={data} />,
  laps: ({ data }) => <LapsWidget data={data} />,
  pace: () => <PaceWidget />,
  sectors: ({ data }) => <SectorsWidget data={data} />,
  standings: ({ data }) => <RaceOrderWidget data={data} nearby={false} />,
  nearby: ({ data }) => <RaceOrderWidget data={data} nearby />,
  tires: ({ data, unit }) => <TiresWidget data={data} unit={unit} />,
  fuel: ({ data, unit }) => <FuelWidget data={data} unit={unit} />,
  experiment: () => null,
  menu: () => <MenuButton />,
  damage: ({ data }) => <DamageWidget data={data} />,
  ers: ({ data }) => <ErsWidget data={data} />,
  electronics: ({ data }) => <ElectronicsWidget data={data} />,
  trackmap: ({ data, mapZoom, mapZoomLevel }) => <TrackMapWidget data={data} zoom={mapZoom} zoomLevel={mapZoomLevel} />,
  gforce: ({ data }) => <GForceWidget data={data} />,
  weather: ({ data, unit }) => <WeatherConditionsWidget data={data} unit={unit} />,
  distance: ({ data, unit }) => <DistanceWidget data={data} unit={unit} />,
  recap: ({ data, unit, recapSample }) => <RecapWidget data={data} unit={unit} sample={recapSample} />,
};

function statusText(status: OverlayData["status"]): string {
  return status === "disconnected" ? m.streaming_disconnected() : status === "stale" ? m.streaming_stale() : m.streaming_waiting();
}

type ScaleAxis = "fit" | "width" | "height";

// Content-height widgets (row lists, single-line strips) keep their text size when only the box height changes.
// Segments show fewer cards when narrowed, so their text scales with height alone instead of shrinking.
const SCALE_AXIS: Partial<Record<OverlayWidget, ScaleAxis>> = {
  relative: "width",
  standings: "width",
  nearby: "width",
  session: "width",
  flags: "width",
  delta: "width",
  brakepoints: "width",
  throttlepoints: "width",
  segments: "height",
};

// Widgets whose content still fits when narrower than their recommended size, so a short panel keeps readable text.
const MIN_LAYOUT_WIDTH: Partial<Record<OverlayWidget, number>> = { driving: 520 };

function fitLayout(viewport: { width: number; height: number }, size: { width: number; height: number }, fill: boolean, axis: ScaleAxis, minWidth = size.width) {
  const scale = fill && axis === "width" ? viewport.width / size.width
    : fill && axis === "height" ? viewport.height / size.height
    : Math.min(viewport.width / (fill ? minWidth : size.width), viewport.height / size.height);
  const stretch = fill && scale > 0;
  return { scale, layoutWidth: stretch ? viewport.width / scale : size.width, layoutHeight: stretch ? viewport.height / scale : size.height };
}

function StatusPanel({ status }: { status: OverlayData["status"] }) {
  return (
    <OverlayPanel className="h-auto w-auto" bodyClassName="flex items-center gap-2 px-3 py-2 text-app-detail text-app-text-secondary">
      <span aria-hidden="true" className="size-2 rounded-full" style={{ backgroundColor: status === "disconnected" ? "var(--severity-critical)" : "var(--severity-caution)" }} />
      <span role="status">{statusText(status)}</span>
    </OverlayPanel>
  );
}

/**
 * The one frame every widget sits in; widgets draw content only. A border a flush neighbour already draws
 * is dropped, driven by `data-join-*` on the `group/overlay` placement box.
 */
const OVERLAY_CONTAINER = "absolute inset-0 overflow-hidden border border-app-border bg-app-bg/95 text-app-text backdrop-blur-sm group-data-join-top/overlay:border-t-0 group-data-join-right/overlay:border-r-0 group-data-join-bottom/overlay:border-b-0 group-data-join-left/overlay:border-l-0";

function useElementViewport<T extends HTMLElement>(initial: { width: number; height: number }) {
  const ref = useRef<T>(null);
  const [viewport, setViewport] = useState<{ width: number; height: number }>(initial);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      setViewport({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, viewport };
}

function frameClassName(widget: OverlayConfig["widget"], mapZoom: TrackMapZoom): string {
  if (widget === "menu") return "absolute inset-0 overflow-hidden bg-transparent";
  if (widget === "radar" || (widget === "trackmap" && mapZoom === "proximity")) return "absolute inset-0 overflow-hidden bg-transparent text-app-text";
  return OVERLAY_CONTAINER;
}

function needsStatusPanel(widget: OverlayConfig["widget"], sample: boolean, status: OverlayData["status"]): boolean {
  return !sample && !isFeedWidget(widget) && status !== "live" && widget !== "recap" && widget !== "menu" && widget !== "experiment";
}

interface RenderWidgetOptions extends WidgetProps {
  widget: OverlayConfig["widget"];
  experiment: ExperimentRunView | undefined;
  interactive: boolean;
  sample: boolean;
  reference: InputMarkerReference;
  audibleCountdown: boolean;
}

/** A plain function, not a component: the entries in `WIDGETS` are called inline. */
function renderWidget({ widget, experiment, interactive, sample, reference, audibleCountdown, recapSample, ...props }: RenderWidgetOptions) {
  if (experiment) return <ExperimentWidget run={experiment} interactive={interactive} />;
  if (isFeedWidget(widget)) return createElement(FEED_WIDGETS[widget], { unit: props.unit, reference, audibleCountdown: audibleCountdown && !sample });
  return WIDGETS[widget]({ ...props, recapSample: sample ? SAMPLE_RECAP : recapSample });
}

/**
 * `sample` swaps in placeholder telemetry so the widget's design shows before the game sends any.
 * `fill` stretches the layout to the window; previews turn it off to show the recommended proportions.
 */
function WidgetFrame({ config, data: liveData, recapSample, sample = false, editing = false, fill = true, experiment, interactive = false, reference = DEFAULT_INPUT_MARKER_REFERENCE, audibleCountdown = false, mapZoom = "full", mapZoomLevel }: { experiment?: ExperimentRunView; interactive?: boolean; config: OverlayConfig; data: OverlayData; recapSample?: RecapSample; sample?: boolean; editing?: boolean; fill?: boolean; reference?: InputMarkerReference; audibleCountdown?: boolean; mapZoom?: TrackMapZoom; mapZoomLevel?: number }) {
  // The recap reads finished sessions itself and falls back to `recapSample`; only its telemetry stays live.
  const sampleData = useMemo(() => sample && config.widget !== "recap" ? sampleOverlayData(config.unit) : null, [sample, config.widget, config.unit]);
  const data = sampleData ?? liveData;
  const size = OVERLAY_WIDGET_SIZES[config.widget];
  const { ref: canvasRef, viewport } = useElementViewport<HTMLDivElement>(size);
  // Scale by the tighter axis so text keeps its proportions, then widen the layout along the other axis
  // so the widget fills the whole browser source or overlay window instead of leaving empty space.
  const { scale, layoutWidth, layoutHeight } = fitLayout(viewport, size, fill, SCALE_AXIS[config.widget] ?? "fit", MIN_LAYOUT_WIDTH[config.widget]);
  const showStatus = needsStatusPanel(config.widget, sample, data.status);
  return (
    <div ref={canvasRef} className={frameClassName(config.widget, mapZoom)} style={{ opacity: config.opacity }}>
      <div className="absolute left-0 top-0" style={{ width: layoutWidth, height: layoutHeight, transform: `scale(${scale})`, transformOrigin: "top left" }}>
        {showStatus ? <StatusPanel status={data.status} /> : (
          <OverlayEditingContext.Provider value={editing}>
          <OverlaySampleContext.Provider value={sample ? getSampleOverlayTelemetry() : null}>
            {renderWidget({ widget: config.widget, data, unit: config.unit, experiment, interactive, sample, reference, audibleCountdown, recapSample, mapZoom, mapZoomLevel })}
          </OverlaySampleContext.Provider>
          </OverlayEditingContext.Provider>
        )}
      </div>
    </div>
  );
}

type StreamOverlayProps = Omit<Parameters<typeof WidgetFrame>[0], "experiment">;

function ExperimentOverlay(props: StreamOverlayProps) {
  const run = useVisibleExperimentRun() ?? (props.sample || props.editing ? SAMPLE_EXPERIMENT_RUN : null);
  return run ? <WidgetFrame {...props} experiment={run} /> : null;
}

export function StreamOverlay(props: StreamOverlayProps) {
  return props.config.widget === "experiment" ? <ExperimentOverlay {...props} /> : <WidgetFrame {...props} />;
}
