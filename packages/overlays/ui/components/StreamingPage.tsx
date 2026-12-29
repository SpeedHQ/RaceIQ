import { useMemo, useState } from "react";
import { Video } from "lucide-react";
import { buildOverlayUrl, type OverlayConfig, type OverlayWidget } from "../lib/streaming-config";
import { OVERLAY_WIDGETS, OVERLAY_WIDGET_SIZES, hasTrackMapZoom, isInputMarkerWidget, type TrackMapZoom } from "../../contracts/layout";
import { DEFAULT_INPUT_MARKER_REFERENCE, type InputMarkerReference } from "@raceiq/shared/racing/live/input-markers";
import { InputMarkerReferenceSelect } from "./InputMarkerReferenceSelect";
import { TrackMapZoomSelect } from "./TrackMapZoomSelect";
import { OVERLAY_WIDGET_REQUIRED_SEMANTICS } from "../../contracts/overlay-widget-availability";
import { overlayWidgetAvailability, overlayWidgetCopy } from "./overlay-widget-copy";
import { OverlayWidgetPreview } from "./OverlayWidgetPreview";
import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";

const WIDGETS: readonly { widget: OverlayWidget; width: number; height: number; title: () => string; explain: () => string }[] = OVERLAY_WIDGETS.filter((widget) => widget !== "menu").map((widget) => ({
  widget,
  ...OVERLAY_WIDGET_SIZES[widget],
  title: () => overlayWidgetCopy(widget).title,
  explain: () => overlayWidgetCopy(widget).explain,
}));


export function StreamingPage() {
  const { displaySettings } = useSettings();
  const [unit, setUnit] = useState<"metric" | "imperial">(displaySettings.unit);
  const [feedback, setFeedback] = useState<Record<string, "copied" | "manual" | undefined>>({});
  const [references, setReferences] = useState<Partial<Record<OverlayWidget, InputMarkerReference>>>({});
  const [zooms, setZooms] = useState<Partial<Record<OverlayWidget, TrackMapZoom>>>({});
  const [zoomLevels, setZoomLevels] = useState<Partial<Record<OverlayWidget, number>>>({});
  const urls = useMemo(() => Object.fromEntries(WIDGETS.map(({ widget }) => {
    const url = new URL(buildOverlayUrl(window.location.origin, { widget, unit, ...(hasTrackMapZoom(widget) && zooms[widget] === "proximity" ? { zoom: "proximity" as const, zoomLevel: zoomLevels[widget] } : {}) }));
    if (isInputMarkerWidget(widget)) url.searchParams.set("reference", references[widget] ?? DEFAULT_INPUT_MARKER_REFERENCE);
    return [widget, url.toString()];
  })) as Record<OverlayWidget, string>, [unit, references, zooms, zoomLevels]);
  async function copyUrl(widget: OverlayWidget) {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("clipboard unavailable");
      await navigator.clipboard.writeText(urls[widget]);
      setFeedback((current) => ({ ...current, [widget]: "copied" }));
    } catch {
      setFeedback((current) => ({ ...current, [widget]: "manual" }));
    }
  }
  return <main className="mx-auto w-full max-w-6xl space-y-6 p-4 sm:p-6">
    <header className="flex flex-wrap items-start justify-between gap-4"><div><h1 className="text-xl font-semibold">{m.streaming_title()}</h1><p className="mt-1 max-w-3xl text-sm text-app-text-muted">{m.streaming_intro()}</p></div><label className="flex items-center gap-2 text-sm">{m.streaming_units()}<select className="rounded-md border border-app-border bg-app-surface px-3 py-2" value={unit} onChange={(event) => setUnit(event.target.value as "metric" | "imperial")}><option value="metric">{m.streaming_metric()}</option><option value="imperial">{m.streaming_imperial()}</option></select></label></header>
    <section className="rounded-lg border border-app-border bg-app-surface p-4"><h2 className="mb-2 text-sm font-semibold">{m.streaming_obs_steps_title()}</h2><ol className="list-inside list-decimal space-y-1 text-sm text-app-text-secondary"><li>{m.streaming_obs_step_one()}</li><li>{m.streaming_obs_step_two()}</li><li>{m.streaming_obs_step_three()}</li><li>{m.streaming_obs_step_four()}</li></ol><p className="mt-3 text-xs text-app-text-muted">{m.streaming_game_running_note()}</p><p className="mt-1 text-xs text-app-text-muted">{m.streaming_f1_semantics_note()}</p></section>
    <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">{WIDGETS.map(({ widget, width, height, title, explain }) => {
      const config: OverlayConfig = { widget, unit };
      return <article key={widget} className="min-w-0 rounded-lg border border-app-border bg-app-surface p-4"><div className="flex items-center gap-2"><Video className="size-4 text-app-accent"/><h2 className="font-semibold">{title()}</h2></div><p className="my-2 min-h-10 text-sm text-app-text-muted">{explain()}</p>{isInputMarkerWidget(widget) && <InputMarkerReferenceSelect className="mb-2" widgetTitle={title()} value={references[widget]} onChange={(reference) => setReferences((current) => ({ ...current, [widget]: reference }))}/>}{hasTrackMapZoom(widget) && <TrackMapZoomSelect className="mb-2" widgetTitle={title()} value={zooms[widget]} onChange={(zoom) => setZooms((current) => ({ ...current, [widget]: zoom }))} level={zoomLevels[widget]} onLevelChange={(level) => setZoomLevels((current) => ({ ...current, [widget]: level }))}/>}<OverlayWidgetPreview config={config} reference={references[widget]} mapZoom={zooms[widget]} mapZoomLevel={zoomLevels[widget]}/>{OVERLAY_WIDGET_REQUIRED_SEMANTICS[widget] !== undefined && <p className="mt-2 text-xs text-app-text-muted">{overlayWidgetAvailability(widget)}</p>}<p className="mt-2 text-xs text-app-text-muted">{m.streaming_recommended_size({ width, height })} · {m.streaming_fps()}</p><label className="mt-3 block text-xs font-medium">{m.streaming_source_url()}<input readOnly value={urls[widget]} onFocus={(event) => event.currentTarget.select()} className="mt-1 w-full rounded-md border border-app-border bg-app-bg px-2 py-2 font-mono text-xs" aria-label={m.streaming_source_url()}/></label><div className="mt-2 flex flex-wrap gap-2"><Button variant="app-outline" size="app-sm" onClick={() => void copyUrl(widget)}>{m.streaming_copy_url()}</Button><a className="inline-flex min-h-8 items-center rounded-md border border-app-border px-3 text-xs font-medium hover:bg-app-surface-hover" href={urls[widget]} target="_blank" rel="noopener noreferrer">{m.streaming_open_preview()}</a></div>{feedback[widget] && <p className="mt-2 text-xs" role="status">{feedback[widget] === "copied" ? m.streaming_copy_success() : m.streaming_manual_copy()}</p>}</article>;
    })}</section>
  </main>;
}
