import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { OVERLAY_WIDGET_SIZES, type OverlayConfig } from "@/lib/streaming-config";
import type { OverlayData } from "@/lib/streaming-data";
import { m } from "@/paraglide/messages";
import { PedalInputGraph, SteeringInputGraph } from "./InputGraph";
import { OverlayPanel } from "./overlay-ui";
import { DamageWidget, ErsWidget, FuelWidget, TiresWidget } from "./widgets/CarWidgets";
import { DistanceWidget, DrivingWidget, LapsWidget, SectorsWidget, TimingWidget } from "./widgets/DriverWidgets";
import { RaceOrderWidget } from "./widgets/RaceWidgets";
import { RecapWidget, type RecapSample } from "./widgets/RecapWidget";
import { GForceWidget, PaceWidget, TrackMapWidget, WeatherConditionsWidget } from "./widgets/VisualWidgets";

interface WidgetProps { data: OverlayData; unit: OverlayConfig["unit"]; recapSample?: RecapSample }

const WIDGETS: Record<OverlayConfig["widget"], (props: WidgetProps) => ReactNode> = {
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
  fuel: ({ data }) => <FuelWidget data={data} />,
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
  const showStatus = data.status !== "live" && config.widget !== "recap";
  return (
    <div ref={canvasRef} className="absolute inset-0 overflow-hidden">
      <div className="absolute left-0 top-0 p-1" style={{ width: size.width, height: size.height, transform: `scale(${scale})`, transformOrigin: "top left" }}>
        {showStatus ? (
          <OverlayPanel className="h-auto w-auto" bodyClassName="flex items-center gap-2 px-3 py-2 text-app-detail text-app-text-secondary">
            <span aria-hidden="true" className="size-2 rounded-full" style={{ backgroundColor: data.status === "disconnected" ? "var(--severity-critical)" : "var(--severity-caution)" }} />
            <span role="status">{statusText(data.status)}</span>
          </OverlayPanel>
        ) : WIDGETS[config.widget]({ data, unit: config.unit, recapSample })}
      </div>
    </div>
  );
}
