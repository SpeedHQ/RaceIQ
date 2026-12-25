import { useEffect, useState } from "react";
import { Trash2 } from "lucide-react";
import { BEEP_MAX_FREQUENCY_HZ_MAX, BEEP_MAX_FREQUENCY_HZ_MIN, DEFAULT_BEEP_MAX_FREQUENCY_HZ, DEFAULT_RADAR_SENSITIVITY, RADAR_SENSITIVITY_MAX, RADAR_SENSITIVITY_MIN } from "@raceiq/shared/telemetry/live/radar";
import {
  OVERLAY_MAX_OPACITY,
  OVERLAY_MIN_OPACITY,
  hasAudibleCountdown,
  hasTrackMapZoom,
  isInputMarkerWidget,
  type OverlayLayoutV1,
  type OverlayPlacement,
  type OverlayUnit,

} from "../../contracts/layout";
import { AudibleCountdownToggle } from "./AudibleCountdownToggle";
import { TrackMapZoomSelect } from "./TrackMapZoomSelect";
import { InputMarkerReferenceSelect } from "./InputMarkerReferenceSelect";
import { OverlayPresetControls } from "./OverlayPresetControls";
import { useOverlayLayoutDraft } from "../hooks/useOverlayLayout";
import type { OverlayHost } from "../hooks/useOverlayHost";
import { previewMonitors } from "../lib/overlay-layout-preview";
import { OverlayLayoutPreview, type PreviewBoundsPatch } from "./OverlayLayoutPreview";
import { overlayWidgetAvailability, overlayWidgetCopy } from "./overlay-widget-copy";
import {
  removePlacement,
  setLayoutUnit,
  setPlacementAudibleCountdown,
  setPlacementMapZoom,
  setPlacementMapZoomLevel,
  setPlacementReference,
  updatePlacement,
} from "../lib/overlay-layout-edit";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { Switch } from "@raceiq/client-ui/switch";

function RadarWidgetSettings() {
  const { displaySettings } = useSettings();
  const saveSettings = useSaveSettings();
  const savedSensitivity = displaySettings.radioProximityRadarSensitivity ?? DEFAULT_RADAR_SENSITIVITY;
  const savedMaxFrequency = displaySettings.radioProximityBeepMaxFrequencyHz ?? DEFAULT_BEEP_MAX_FREQUENCY_HZ;
  const [sensitivity, setSensitivity] = useState(savedSensitivity);
  const [maxFrequency, setMaxFrequency] = useState(savedMaxFrequency);
  useEffect(() => setSensitivity(savedSensitivity), [savedSensitivity]);
  useEffect(() => setMaxFrequency(savedMaxFrequency), [savedMaxFrequency]);
  const commitSensitivity = () => {
    const next = Math.min(RADAR_SENSITIVITY_MAX, Math.max(RADAR_SENSITIVITY_MIN, sensitivity));
    if (next !== savedSensitivity) saveSettings.mutate({ radioProximityRadarSensitivity: next });
  };
  const commitMaxFrequency = () => {
    const next = Math.min(BEEP_MAX_FREQUENCY_HZ_MAX, Math.max(BEEP_MAX_FREQUENCY_HZ_MIN, maxFrequency));
    if (next !== savedMaxFrequency) saveSettings.mutate({ radioProximityBeepMaxFrequencyHz: next });
  };
  return <div className="space-y-3 border-t border-app-border pt-3">
    <label className="block text-xs font-medium">
      <span className="flex justify-between">{m.settings_radio_proximity_radar_sensitivity()}<span className="tabular-nums text-app-text-muted">{Math.round(sensitivity * 100)}%</span></span>
      <input type="range" className="mt-1 w-full accent-app-accent" min={Math.round(RADAR_SENSITIVITY_MIN * 100)} max={Math.round(RADAR_SENSITIVITY_MAX * 100)} step={5} value={Math.round(sensitivity * 100)}
        onChange={(event) => setSensitivity(Number(event.target.value) / 100)} onPointerUp={commitSensitivity} onKeyUp={commitSensitivity} />
    </label>
    <label className="block text-xs font-medium">
      <span className="flex justify-between">{m.settings_radio_proximity_beep_max_frequency()}<span className="tabular-nums text-app-text-muted">{maxFrequency} Hz</span></span>
      <input type="range" className="mt-1 w-full accent-app-accent" min={BEEP_MAX_FREQUENCY_HZ_MIN} max={BEEP_MAX_FREQUENCY_HZ_MAX} step={1} value={maxFrequency}
        onChange={(event) => setMaxFrequency(Number(event.target.value))} onPointerUp={commitMaxFrequency} onKeyUp={commitMaxFrequency} />
    </label>
  </div>;
}


function PlacementInspector({ placement, edit }: { placement: OverlayPlacement; edit: (fn: (layout: OverlayLayoutV1) => OverlayLayoutV1) => void }) {
  const title = overlayWidgetCopy(placement.widget).title;
  return <div className="space-y-3 rounded-md border border-app-border p-3">
    <div className="flex items-start justify-between gap-2">
      <div className="min-w-0"><h3 className="truncate text-sm font-semibold">{title}</h3><p className="mt-0.5 text-xs text-app-text-muted">{overlayWidgetAvailability(placement.widget)}</p></div>
      <Button type="button" size="icon-sm" variant="app-ghost" aria-label={`${m.overlays_streaming_editor_remove()}: ${title}`}
        onClick={() => edit((current) => removePlacement(current, placement.id))}><Trash2 className="size-3.5" /></Button>
    </div>
    <div className="flex items-center justify-between gap-2 text-xs font-medium">{m.overlays_streaming_editor_enabled()}
      <Switch aria-label={`${m.overlays_streaming_editor_enabled()}: ${title}`} checked={placement.enabled}
        onCheckedChange={(checked) => edit((current) => updatePlacement(current, placement.id, { enabled: checked }))} />
    </div>
    <label className="block text-xs font-medium">
      <span className="flex justify-between">{m.overlays_streaming_editor_opacity()}<span className="tabular-nums text-app-text-muted">{Math.round(placement.opacity * 100)}%</span></span>
      <input type="range" className="mt-1 w-full accent-app-accent" min={OVERLAY_MIN_OPACITY} max={OVERLAY_MAX_OPACITY} step={0.05} value={placement.opacity}
        onChange={(event) => edit((current) => updatePlacement(current, placement.id, { opacity: Number(event.target.value) }))} />
    </label>
    {isInputMarkerWidget(placement.widget) && <InputMarkerReferenceSelect widgetTitle={title} value={placement.reference}
      onChange={(reference) => edit((current) => setPlacementReference(current, placement.id, reference))} />}
    {hasAudibleCountdown(placement.widget) && <AudibleCountdownToggle widgetTitle={title} checked={placement.audibleCountdown === true}
      onChange={(checked) => edit((current) => setPlacementAudibleCountdown(current, placement.id, checked))} />}
    {hasTrackMapZoom(placement.widget) && <TrackMapZoomSelect widgetTitle={title} value={placement.mapZoom}
      onChange={(mapZoom) => edit((current) => setPlacementMapZoom(current, placement.id, mapZoom))} 
      level={placement.mapZoomLevel} onLevelChange={(level) => edit((current) => setPlacementMapZoomLevel(current, placement.id, level))} />}
    {placement.widget === "radar" && <RadarWidgetSettings />}
  </div>;
}

export function OverlayLayoutEditor({ host }: { host: OverlayHost }) {
  const draft = useOverlayLayoutDraft();
  const { query, save, unavailable, layout, dirty, hasDraft, remoteChanged, edit, discard, submit } = draft;
  const [selectedId, setSelectedId] = useState<string | null>(null);

  if (unavailable) return null;
  if (query.isPending) return <section className="rounded-lg border border-app-border bg-app-surface p-4 text-sm text-app-text-muted">{m.overlays_streaming_editor_loading()}</section>;
  if (query.isError && !query.data) return <section className="rounded-lg border border-app-border bg-app-surface p-4 text-sm text-app-text-muted">{m.overlays_streaming_editor_load_error()}</section>;

  const monitors = previewMonitors(host.status?.monitors);
  const selected = layout.placements.find((placement) => placement.id === selectedId) ?? null;
  const running = host.status?.state === "running";
  const editing = host.status?.editing === true;

  function commitBounds(id: string, bounds: PreviewBoundsPatch) {
    edit((current) => updatePlacement(current, id, bounds));
  }

  return <>
  <div className="rounded-lg border border-app-border bg-app-surface p-4">
    <OverlayPresetControls draft={draft} />
  </div>
  <section className="space-y-3 rounded-lg border border-app-border bg-app-surface p-4">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><h2 className="text-sm font-semibold">{m.overlays_streaming_editor_title()}</h2><p className="mt-1 max-w-3xl text-xs text-app-text-muted">{m.overlays_streaming_editor_intro()}</p></div>
      <label className="flex items-center gap-2 text-xs font-medium">{m.overlays_streaming_editor_unit()}
        <select className="rounded-md border border-app-border bg-app-surface px-2 py-1" value={layout.unit} onChange={(event) => edit((current) => setLayoutUnit(current, event.target.value as OverlayUnit))}>
          <option value="metric">{m.streaming_metric()}</option><option value="imperial">{m.streaming_imperial()}</option>
        </select>
      </label>
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" size="sm" variant="app-outline" disabled={!running || host.isPending || editing} onClick={() => host.setEditing(true)}>{m.overlays_streaming_editor_edit_on_screen()}</Button>
      {!running && <p className="text-xs text-app-text-muted">{m.overlays_streaming_editor_edit_on_screen_hint()}</p>}
      <div className="ml-auto flex items-center gap-2">
        {dirty && <span className="text-xs text-app-text-muted">{m.overlays_streaming_editor_unsaved()}</span>}
        <Button type="button" size="sm" variant="app-outline" disabled={!hasDraft || save.isPending} onClick={discard}>{m.overlays_streaming_editor_discard()}</Button>
        <Button type="button" size="sm" disabled={!dirty || save.isPending} onClick={() => submit()}>{save.isPending ? m.overlays_streaming_editor_saving() : m.overlays_streaming_editor_save()}</Button>
      </div>
    </div>
    {remoteChanged && <p role="status" className="text-xs text-app-text-muted">{m.overlays_streaming_editor_remote_changed()}</p>}
    {save.isError && <p role="alert" className="text-sm text-destructive">{m.overlays_streaming_editor_save_error()}</p>}
    {layout.placements.length === 0 && <p className="text-sm text-app-text-muted">{m.overlays_streaming_editor_empty()}</p>}
    {layout.placements.length > 0 && <ul className="flex flex-wrap gap-1.5">{layout.placements.map((placement) => {
      const title = overlayWidgetCopy(placement.widget).title;
      return <li key={placement.id}><button type="button" aria-pressed={placement.id === selectedId} aria-label={`${m.overlays_streaming_editor_select()}: ${title}`}
        onClick={() => setSelectedId(placement.id)}
        className={`rounded-md border px-2 py-1 text-xs focus-visible:outline focus-visible:outline-2 focus-visible:outline-app-accent ${placement.id === selectedId ? "border-app-accent bg-app-surface-hover" : "border-app-border hover:bg-app-surface-hover"} ${placement.enabled ? "" : "text-app-text-muted"}`}>{title}</button></li>;
    })}</ul>}
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_18rem]">
      <OverlayLayoutPreview placements={layout.placements} monitors={monitors} unit={layout.unit} selectedId={selectedId} onSelect={setSelectedId} onCommit={commitBounds} />
      {selected ? <PlacementInspector placement={selected} edit={edit} /> : <p className="rounded-md border border-dashed border-app-border p-3 text-xs text-app-text-muted">{m.overlays_streaming_editor_select_hint()}</p>}
    </div>
  </section>
  </>;
}
