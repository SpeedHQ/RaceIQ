import { useOverlayData } from "../hooks/useOverlayData";
import type { InputMarkerReference } from "@raceiq/shared/racing/live/input-markers";
import type { TrackMapZoom } from "../../contracts/layout";

import type { OverlayConfig } from "../lib/streaming-config";
import { SAMPLE_RECAP } from "./overlay-sample";
import { StreamOverlay } from "./StreamOverlay";
import { m } from "@raceiq/client-platform/messages";

const CHECKERBOARD = "linear-gradient(45deg,color-mix(in srgb,var(--app-text) 8%,transparent) 25%,transparent 25%),linear-gradient(-45deg,color-mix(in srgb,var(--app-text) 8%,transparent) 25%,transparent 25%),linear-gradient(45deg,transparent 75%,color-mix(in srgb,var(--app-text) 8%,transparent) 75%),linear-gradient(-45deg,transparent 75%,color-mix(in srgb,var(--app-text) 8%,transparent) 75%)";

/** Widget on a transparency checkerboard; shows sample data until the game sends live telemetry. */
export function OverlayWidgetPreview({ config, reference, mapZoom, mapZoomLevel }: { config: OverlayConfig; reference?: InputMarkerReference; mapZoom?: TrackMapZoom; mapZoomLevel?: number }) {
  const liveData = useOverlayData(config);
  const sample = liveData.status !== "live";
  return <div className="relative aspect-video overflow-hidden rounded-md" style={{ backgroundColor: "transparent", backgroundImage: CHECKERBOARD, backgroundSize: "16px 16px", backgroundPosition: "0 0,0 8px,8px -8px,-8px 0" }}>
    <div className="absolute inset-0 origin-top-left" style={{ transform: "scale(.55)", width: "182%", height: "182%" }}><StreamOverlay config={config} data={liveData} recapSample={SAMPLE_RECAP} sample={sample} fill={false} reference={reference} mapZoom={mapZoom} mapZoomLevel={mapZoomLevel} /></div>
    {sample && config.widget !== "recap" && <span className="absolute bottom-2 right-2 rounded bg-app-surface/90 px-2 py-1 text-xs font-medium text-app-text">{m.streaming_sample_data()}</span>}
  </div>;
}
