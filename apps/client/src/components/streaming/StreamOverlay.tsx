import { createElement, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";
import { OVERLAY_WIDGET_SIZES, type OverlayConfig, type OverlayWidget } from "@/lib/streaming-config";
import type { OverlayData } from "@/lib/streaming-data";
import { m } from "@/paraglide/messages";
import { PedalInputGraph, SteeringInputGraph } from "./InputGraph";
import { OverlayPanel } from "./overlay-ui";
import { DamageWidget, ErsWidget, FuelWidget, TiresWidget } from "./widgets/CarWidgets";
import { DeltaWidget } from "./widgets/DeltaWidget";
import { DistanceWidget, DrivingWidget, LapsWidget, SectorsWidget, TimingWidget } from "./widgets/DriverWidgets";
import { FlagsWidget } from "./widgets/FlagsWidget";
import { RaceOrderWidget } from "./widgets/RaceWidgets";
import { RecapWidget, type RecapSample } from "./widgets/RecapWidget";
import { RelativeWidget } from "./widgets/RelativeWidget";
import { SessionWidget } from "./widgets/SessionWidget";
import { GForceWidget, PaceWidget, TrackMapWidget, WeatherConditionsWidget } from "./widgets/VisualWidgets";
import { BrakePointsWidget, PitWidget, ThrottlePointsWidget } from "./widgets/PracticeWidgets";
import { DEFAULT_INPUT_MARKER_REFERENCE, type InputMarkerReference } from "@raceiq/shared/racing/live/input-markers";
import { OverlaySampleContext } from "@/lib/overlay-widgets/sample";
import { SAMPLE_OVERLAY_TELEMETRY, SAMPLE_RECAP, sampleOverlayData } from "./overlay-sample";

interface WidgetProps { data: OverlayData; unit: OverlayConfig["unit"]; recapSample?: RecapSample }

/** Widgets that read the timing feed directly and own their unavailable/waiting state. */
type FeedWidgetId = "relative" | "delta" | "session" | "flags" | "brakepoints" | "throttlepoints" | "pit";
interface FeedWidgetProps { unit: OverlayConfig["unit"]; reference: InputMarkerReference; audibleCountdown: boolean }
const FEED_WIDGETS: Record<FeedWidgetId, ComponentType<FeedWidgetProps>> = {
  relative: RelativeWidget,
  delta: DeltaWidget,
  session: SessionWidget,
  flags: FlagsWidget,
  brakepoints: BrakePointsWidget,
  throttlepoints: ThrottlePointsWidget,
  pit: PitWidget,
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
  damage: ({ data }) => <DamageWidget data={data} />,
  ers: ({ data }) => <ErsWidget data={data} />,
  trackmap: ({ data }) => <TrackMapWidget data={data} />,
  gforce: ({ data }) => <GForceWidget data={data} />,
  weather: ({ data, unit }) => <WeatherConditionsWidget data={data} unit={unit} />,
  distance: ({ data, unit }) => <DistanceWidget data={data} unit={unit} />,
  recap: ({ data, unit, recapSample }) => <RecapWidget data={data} unit={unit} sample={recapSample} />,
};

function statusText(status: OverlayData["status"]): string {
  return status === "disconnected" ? m.streaming_disconnected() : status === "stale" ? m.streaming_stale() : m.streaming_waiting();
}

function fitLayout(viewport: { width: number; height: number }, size: { width: number; height: number }, fill: boolean) {
  const scale = Math.min(viewport.width / size.width, viewport.height / size.height);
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

/**
 * `sample` swaps in placeholder telemetry so the widget's design shows before the game sends any.
 * `fill` stretches the layout to the window; previews turn it off to show the recommended proportions.
 */
export function StreamOverlay({ config, data: liveData, recapSample, sample = false, fill = true, reference = DEFAULT_INPUT_MARKER_REFERENCE, audibleCountdown = false }: { config: OverlayConfig; data: OverlayData; recapSample?: RecapSample; sample?: boolean; fill?: boolean; reference?: InputMarkerReference; audibleCountdown?: boolean }) {
  // The recap reads finished sessions itself and falls back to `recapSample`; only its telemetry stays live.
  const sampleData = useMemo(() => sample && config.widget !== "recap" ? sampleOverlayData(config.unit) : null, [sample, config.widget, config.unit]);
  const data = sampleData ?? liveData;
  const size = OVERLAY_WIDGET_SIZES[config.widget];
  const { ref: canvasRef, viewport } = useElementViewport<HTMLDivElement>(size);
  // Scale by the tighter axis so text keeps its proportions, then widen the layout along the other axis
  // so the widget fills the whole browser source or overlay window instead of leaving empty space.
  const { scale, layoutWidth, layoutHeight } = fitLayout(viewport, size, fill);
  const showStatus = !sample && !isFeedWidget(config.widget) && data.status !== "live" && config.widget !== "recap";
  return (
    <div ref={canvasRef} className="absolute inset-0 overflow-hidden bg-transparent">
      <div className="absolute left-0 top-0" style={{ width: layoutWidth, height: layoutHeight, transform: `scale(${scale})`, transformOrigin: "top left", opacity: config.opacity }}>
        {showStatus ? <StatusPanel status={data.status} /> : (
          <OverlaySampleContext.Provider value={sample ? SAMPLE_OVERLAY_TELEMETRY : null}>
            {isFeedWidget(config.widget) ? createElement(FEED_WIDGETS[config.widget], { unit: config.unit, reference, audibleCountdown: audibleCountdown && !sample }) : WIDGETS[config.widget]({ data, unit: config.unit, recapSample: sample ? SAMPLE_RECAP : recapSample })}
          </OverlaySampleContext.Provider>
        )}
      </div>
    </div>
  );
}
