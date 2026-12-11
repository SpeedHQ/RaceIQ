import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useOverlayHost } from "@/hooks/useOverlayHost";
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

interface WidgetProps { data: OverlayData; unit: OverlayConfig["unit"]; recapSample?: RecapSample }

/** Widgets that read the timing feed directly and own their unavailable/waiting state. */
type FeedWidgetId = "relative" | "delta" | "session" | "flags";
const FEED_WIDGETS: Record<FeedWidgetId, (props: { unit: OverlayConfig["unit"] }) => ReactNode> = {
  relative: RelativeWidget,
  delta: DeltaWidget,
  session: SessionWidget,
  flags: FlagsWidget,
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

export function StreamOverlay({ config, data, recapSample }: { config: OverlayConfig; data: OverlayData; recapSample?: RecapSample }) {
  const size = OVERLAY_WIDGET_SIZES[config.widget];
  const windowHost = config.host === "window";
  const host = useOverlayHost({ pollMs: windowHost ? 1000 : undefined });
  const editing = windowHost && host.status?.editing === true;
  const canvasRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState<{ width: number; height: number }>(size);
  useLayoutEffect(() => {
    const element = canvasRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      setViewport({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const scale = Math.min(1, viewport.width / size.width, viewport.height / size.height);
  const showStatus = !isFeedWidget(config.widget) && data.status !== "live" && config.widget !== "recap";
  return (
    <div ref={canvasRef} className="absolute inset-0 overflow-hidden bg-transparent">
      <div className="absolute left-0 top-0 p-1" style={{ width: size.width, height: size.height, transform: `scale(${scale})`, transformOrigin: "top left", opacity: config.opacity }}>
        {showStatus ? (
          <OverlayPanel className="h-auto w-auto" bodyClassName="flex items-center gap-2 px-3 py-2 text-app-detail text-app-text-secondary">
            <span aria-hidden="true" className="size-2 rounded-full" style={{ backgroundColor: data.status === "disconnected" ? "var(--severity-critical)" : "var(--severity-caution)" }} />
            <span role="status">{statusText(data.status)}</span>
          </OverlayPanel>
        ) : isFeedWidget(config.widget) ? FEED_WIDGETS[config.widget]({ unit: config.unit }) : WIDGETS[config.widget]({ data, unit: config.unit, recapSample })}
      </div>
      {editing ? <div className="pointer-events-none absolute inset-0 border border-dashed border-app-accent" aria-hidden="true"><span className="absolute left-1 top-1 rounded bg-app-surface/90 px-1 text-[10px] font-medium text-app-accent">{config.widget}</span></div> : null}
    </div>
  );
}
