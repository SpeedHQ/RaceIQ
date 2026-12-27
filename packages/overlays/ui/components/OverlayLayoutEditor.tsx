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
import { OverlaySaveStatus } from "./OverlaySaveStatus";
import { useOverlayLayoutDraft, type OverlayLayoutDraft } from "../hooks/useOverlayLayout";
import { useOverlayPageDocument, type OverlayPageDocument } from "../hooks/useOverlayPageDocument";
import type { OverlayHost } from "../hooks/useOverlayHost";
import { documentName, layoutLabel } from "../lib/overlay-layout-copy";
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

type EditedDocument = NonNullable<OverlayLayoutDraft["document"]>;

function EditOnScreenHint({ running, document, page }: { running: boolean; document: EditedDocument; page: OverlayPageDocument }) {
  return <>
    {!running && <p className="text-xs text-app-text-muted">{m.overlays_streaming_editor_edit_on_screen_hint()}</p>}
    {running && !document.active && page.activeSelection !== null && <p className="text-xs text-app-text-muted">{m.overlays_streaming_editor_edit_on_screen_active({ name: layoutLabel(page.activeSelection, documentName(page.activeSelection, page.presets.data ?? [])) })}</p>}
  </>;
}

function LayoutSaveControls({ draft }: { draft: OverlayLayoutDraft }) {
  const { save, dirty, hasDraft, discard, submit } = draft;
  return <div className="ml-auto flex items-center gap-2">
    {dirty && <span className="text-xs text-app-text-muted">{m.overlays_streaming_editor_unsaved()}</span>}
    <Button type="button" size="sm" variant="app-outline" disabled={!hasDraft || save.isPending} onClick={discard}>{m.overlays_streaming_editor_discard()}</Button>
    <Button type="button" size="sm" disabled={!dirty || save.isPending || draft.activate.isPending} onClick={() => submit()}>{save.isPending ? m.overlays_streaming_editor_saving() : m.overlays_streaming_editor_save()}</Button>
  </div>;
}

function LayoutActionRow({ host, page, draft, document }: { host: OverlayHost; page: OverlayPageDocument; draft: OverlayLayoutDraft; document: EditedDocument }) {
  const running = host.status?.state === "running";
  const editing = host.status?.editing === true;
  return <div className="flex flex-wrap items-center gap-2">
    <Button type="button" size="sm" variant="app-outline" disabled={!running || host.isPending || editing} onClick={() => host.setEditing(true, document.gameId)}>{m.overlays_streaming_editor_edit_on_screen()}</Button>
    <EditOnScreenHint running={running} document={document} page={page} />
    <LayoutSaveControls draft={draft} />
  </div>;
}

function PlacementList({ placements, selectedId, onSelect }: { placements: readonly OverlayPlacement[]; selectedId: string | null; onSelect: (id: string) => void }) {
  if (placements.length === 0) return <p className="text-sm text-app-text-muted">{m.overlays_streaming_editor_empty()}</p>;
  return <ul className="flex flex-wrap gap-1.5">{placements.map((placement) => {
    const title = overlayWidgetCopy(placement.widget).title;
    return <li key={placement.id}><button type="button" aria-pressed={placement.id === selectedId} aria-label={`${m.overlays_streaming_editor_select()}: ${title}`}
      onClick={() => onSelect(placement.id)}
      className={`rounded-md border px-2 py-1 text-xs focus-visible:outline focus-visible:outline-2 focus-visible:outline-app-accent ${placement.id === selectedId ? "border-app-accent bg-app-surface-hover" : "border-app-border hover:bg-app-surface-hover"} ${placement.enabled ? "" : "text-app-text-muted"}`}>{title}</button></li>;
  })}</ul>;
}

function LayoutEditorSection({ host, page, draft }: { host: OverlayHost; page: OverlayPageDocument; draft: OverlayLayoutDraft }) {
  const { document, layout, remoteChanged, edit } = draft;
  const [selectedId, setSelectedId] = useState<string | null>(null);

  if (!document) return <section className="rounded-lg border border-app-border bg-app-surface p-4 text-sm text-app-text-muted">{page.loadFailed ? m.overlays_streaming_editor_load_error() : m.overlays_streaming_editor_loading()}</section>;

  const monitors = previewMonitors(host.status?.monitors);
  const selected = layout.placements.find((placement) => placement.id === selectedId) ?? null;

  function commitBounds(id: string, bounds: PreviewBoundsPatch) {
    edit((current) => updatePlacement(current, id, bounds));
  }

  return <section className="space-y-3 rounded-lg border border-app-border bg-app-surface p-4">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><h2 className="text-sm font-semibold">{m.overlays_streaming_editor_title()}</h2><p className="mt-1 max-w-3xl text-xs text-app-text-muted">{m.overlays_streaming_editor_intro()}</p></div>
      <label className="flex items-center gap-2 text-xs font-medium">{m.overlays_streaming_editor_unit()}
        <select className="rounded-md border border-app-border bg-app-surface px-2 py-1" value={layout.unit} onChange={(event) => edit((current) => setLayoutUnit(current, event.target.value as OverlayUnit))}>
          <option value="metric">{m.streaming_metric()}</option><option value="imperial">{m.streaming_imperial()}</option>
        </select>
      </label>
    </div>
    <LayoutActionRow host={host} page={page} draft={draft} document={document} />
    {remoteChanged && <p role="status" className="text-xs text-app-text-muted">{m.overlays_streaming_editor_remote_changed()}</p>}
    <OverlaySaveStatus draft={draft} />
    <PlacementList placements={layout.placements} selectedId={selectedId} onSelect={setSelectedId} />
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_18rem]">
      <OverlayLayoutPreview placements={layout.placements} monitors={monitors} unit={layout.unit} selectedId={selectedId} onSelect={setSelectedId} onCommit={commitBounds} />
      {selected ? <PlacementInspector placement={selected} edit={edit} /> : <p className="rounded-md border border-dashed border-app-border p-3 text-xs text-app-text-muted">{m.overlays_streaming_editor_select_hint()}</p>}
    </div>
  </section>;
}

export function OverlayLayoutEditor({ host }: { host: OverlayHost }) {
  const page = useOverlayPageDocument(host.status?.monitors ?? []);
  const layoutDraft = useOverlayLayoutDraft(page.document, (stored) => page.pick(stored.gameId, stored.selection));
  const draft: OverlayLayoutDraft = {
    ...layoutDraft,
    edit: (change) => {
      if (layoutDraft.document) page.pick(layoutDraft.document.gameId, layoutDraft.document.selection);
      layoutDraft.edit(change);
    },
  };

  return <>
    {page.gameId !== null && <div className="rounded-lg border border-app-border bg-app-surface p-4">
      <OverlayPresetControls page={page} gameId={page.gameId} draft={draft} />
    </div>}
    <LayoutEditorSection key={page.gameId} host={host} page={page} draft={draft} />
  </>;
}
