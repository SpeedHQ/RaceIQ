import { useEffect, useState } from "react";
import { ChevronRight, Trash2 } from "lucide-react";
import {
  MAX_OVERLAY_PLACEMENTS,
  OVERLAY_MAX_HEIGHT,
  OVERLAY_MAX_OPACITY,
  OVERLAY_MAX_WIDTH,
  OVERLAY_MIN_HEIGHT,
  OVERLAY_MIN_OPACITY,
  OVERLAY_MIN_WIDTH,
  OVERLAY_WIDGETS,
  hasAudibleCountdown,
  hasTrackMapZoom,
  isInputMarkerWidget,
  type OverlayUnit,
  type OverlayWidget,
} from "@raceiq/shared/overlays/layout";
import { getAllGames } from "@raceiq/shared/games/registry";
import { featureFlags } from "@raceiq/runtime-config/feature-flags";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { AudibleCountdownToggle } from "./AudibleCountdownToggle";
import { TrackMapZoomSelect } from "./TrackMapZoomSelect";
import { InputMarkerReferenceSelect } from "./InputMarkerReferenceSelect";
import { OverlayPresetControls } from "./OverlayPresetControls";
import { Switch } from "@/components/ui/switch";
import { m } from "@/paraglide/messages";
import { useOverlayLayoutDraft } from "@/hooks/useOverlayLayout";
import { availableGameIdsForWidget } from "@/lib/overlay-widget-availability";
import {
  addPlacement,
  canAddPlacement,
  clampPlacementField,
  removePlacement,
  setLayoutUnit,
  setPlacementAudibleCountdown,
  setPlacementMapZoom,
  setPlacementReference,
  updatePlacement,
  type EditablePlacementField,
} from "@/lib/overlay-layout-edit";

const WIDGET_COPY: Record<OverlayWidget, { title: () => string; explain: () => string }> = {
  driving: { title: m.streaming_driving_title, explain: m.streaming_driving_description },
  inputs: { title: m.streaming_inputs_title, explain: m.streaming_inputs_description },
  steering: { title: m.streaming_steering_title, explain: m.streaming_steering_description },
  timing: { title: m.streaming_timing_title, explain: m.streaming_timing_description },
  laps: { title: m.streaming_laps_title, explain: m.streaming_laps_description },
  pace: { title: m.streaming_pace_title, explain: m.streaming_pace_description },
  sectors: { title: m.streaming_sectors_title, explain: m.streaming_sectors_description },
  standings: { title: m.streaming_standings_title, explain: m.streaming_standings_description },
  nearby: { title: m.streaming_nearby_title, explain: m.streaming_nearby_description },
  tires: { title: m.streaming_tires_title, explain: m.streaming_tires_description },
  fuel: { title: m.streaming_fuel_title, explain: m.streaming_fuel_description },
  damage: { title: m.streaming_damage_title, explain: m.streaming_damage_description },
  ers: { title: m.streaming_ers_title, explain: m.streaming_ers_description },
  trackmap: { title: m.streaming_trackmap_title, explain: m.streaming_trackmap_description },
  gforce: { title: m.streaming_gforce_title, explain: m.streaming_gforce_description },
  weather: { title: m.streaming_weather_title, explain: m.streaming_weather_description },
  distance: { title: m.streaming_distance_title, explain: m.streaming_distance_description },
  recap: { title: m.streaming_recap_title, explain: m.streaming_recap_description },
  relative: { title: m.overlays_streaming_widget_relative_title, explain: m.overlays_streaming_widget_relative_description },
  radar: { title: m.overlays_streaming_widget_radar_title, explain: m.overlays_streaming_widget_radar_description },
  delta: { title: m.overlays_streaming_widget_delta_title, explain: m.overlays_streaming_widget_delta_description },
  session: { title: m.overlays_streaming_widget_session_title, explain: m.overlays_streaming_widget_session_description },
  flags: { title: m.overlays_streaming_widget_flags_title, explain: m.overlays_streaming_widget_flags_description },
  brakepoints: { title: m.overlays_streaming_widget_brakepoints_title, explain: m.overlays_streaming_widget_brakepoints_description },
  throttlepoints: { title: m.overlays_streaming_widget_throttlepoints_title, explain: m.overlays_streaming_widget_throttlepoints_description },
  pit: { title: m.overlays_streaming_widget_pit_title, explain: m.overlays_streaming_widget_pit_description },
  fuelgauge: { title: m.overlays_streaming_widget_fuelgauge_title, explain: m.overlays_streaming_widget_fuelgauge_description },
  tiregauges: { title: m.overlays_streaming_widget_tiregauges_title, explain: m.overlays_streaming_widget_tiregauges_description },
  segments: { title: m.overlays_streaming_widget_segments_title, explain: m.overlays_streaming_widget_segments_description },
  pitwindow: { title: m.overlays_streaming_widget_pitwindow_title, explain: m.overlays_streaming_widget_pitwindow_description },
  race: { title: m.overlays_streaming_widget_race_title, explain: m.overlays_streaming_widget_race_description },
  menu: {
    title: m.overlays_streaming_widget_menu_title,
    explain: () => featureFlags().racePlanner ? m.overlays_streaming_widget_menu_description() : m.overlays_streaming_widget_menu_description_fuel_only(),
  },
};

export function overlayWidgetCopy(widget: OverlayWidget): { title: string; explain: string } {
  const copy = WIDGET_COPY[widget];
  return { title: copy.title(), explain: copy.explain() };
}

export function overlayWidgetAvailability(widget: OverlayWidget): string {
  const games = getAllGames();
  const names = availableGameIdsForWidget(widget, games.map((game) => game.id)).map((id) => games.find((game) => game.id === id)?.shortName ?? id);
  return names.length > 0 ? m.overlays_streaming_available_for({ games: names.join(", ") }) : m.overlays_streaming_available_none();
}

const FIELD_BOUNDS: Record<EditablePlacementField, { min?: number; max?: number; step: number }> = {
  x: { step: 1 },
  y: { step: 1 },
  width: { min: OVERLAY_MIN_WIDTH, max: OVERLAY_MAX_WIDTH, step: 1 },
  height: { min: OVERLAY_MIN_HEIGHT, max: OVERLAY_MAX_HEIGHT, step: 1 },
  opacity: { min: OVERLAY_MIN_OPACITY, max: OVERLAY_MAX_OPACITY, step: 0.05 },
};

/** Text is held locally while typing; the clamped number is committed on blur. */
function NumberField({ label, field, value, onCommit }: { label: string; field: EditablePlacementField; value: number; onCommit: (value: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const bounds = FIELD_BOUNDS[field];
  function commit() {
    const clamped = clampPlacementField(field, text.trim() === "" ? Number.NaN : Number(text), value);
    setText(String(clamped));
    if (clamped !== value) onCommit(clamped);
  }
  return <label className="block text-xs font-medium">{label}
    <Input type="number" inputMode="decimal" min={bounds.min} max={bounds.max} step={bounds.step} value={text}
      onChange={(event) => setText(event.target.value)} onBlur={commit}
      onKeyDown={(event) => { if (event.key === "Enter") commit(); }} />
  </label>;
}

export function OverlayLayoutEditor() {
  const draft = useOverlayLayoutDraft();
  const { query, save, unavailable, layout, dirty, hasDraft, remoteChanged, edit, discard, submit } = draft;
  const [newWidget, setNewWidget] = useState<OverlayWidget>(OVERLAY_WIDGETS[0]);

  if (unavailable) return null;
  if (query.isPending) return <section className="rounded-lg border border-app-border bg-app-surface p-4 text-sm text-app-text-muted">{m.overlays_streaming_editor_loading()}</section>;
  if (query.isError && !query.data) return <section className="rounded-lg border border-app-border bg-app-surface p-4 text-sm text-app-text-muted">{m.overlays_streaming_editor_load_error()}</section>;

  const atLimit = !canAddPlacement(layout);

  return <section className="space-y-3 rounded-lg border border-app-border bg-app-surface p-4">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><h2 className="text-sm font-semibold">{m.overlays_streaming_editor_title()}</h2><p className="mt-1 max-w-3xl text-xs text-app-text-muted">{m.overlays_streaming_editor_intro()}</p></div>
      <label className="flex items-center gap-2 text-xs font-medium">{m.overlays_streaming_editor_unit()}
        <select className="rounded-md border border-app-border bg-app-surface px-2 py-1" value={layout.unit} onChange={(event) => edit((current) => setLayoutUnit(current, event.target.value as OverlayUnit))}>
          <option value="metric">{m.streaming_metric()}</option><option value="imperial">{m.streaming_imperial()}</option>
        </select>
      </label>
    </div>
    <OverlayPresetControls draft={draft} />
    {layout.placements.length === 0 && <p className="text-sm text-app-text-muted">{m.overlays_streaming_editor_empty()}</p>}
    {layout.placements.length > 0 && <ul className="divide-y divide-app-border rounded-md border border-app-border">{layout.placements.map((placement) => {
      const title = overlayWidgetCopy(placement.widget).title;
      const monitor = placement.monitor ?? m.overlays_streaming_editor_monitor_primary();
      return <li key={placement.id}><Collapsible>
        <div className="flex items-center gap-2 px-2 py-1.5">
          <CollapsibleTrigger aria-label={`${m.common_edit()}: ${title}`}
            className="group flex min-w-0 flex-1 items-center gap-2 rounded px-1 py-0.5 text-left hover:bg-app-surface-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-app-accent">
            <ChevronRight className="size-3.5 shrink-0 text-app-text-muted transition-transform group-data-[panel-open]:rotate-90" />
            <span className={`truncate text-sm font-medium ${placement.enabled ? "" : "text-app-text-muted"}`}>{title}</span>
            <span className="ml-auto hidden shrink-0 text-xs tabular-nums text-app-text-muted sm:inline">{placement.width}×{placement.height} · {monitor}</span>
          </CollapsibleTrigger>
          <Switch aria-label={`${m.overlays_streaming_editor_enabled()}: ${title}`} checked={placement.enabled}
            onCheckedChange={(checked) => edit((current) => updatePlacement(current, placement.id, { enabled: checked }))} />
          <Button type="button" size="icon-sm" variant="app-ghost" aria-label={`${m.overlays_streaming_editor_remove()}: ${title}`}
            onClick={() => edit((current) => removePlacement(current, placement.id))}><Trash2 className="size-3.5" /></Button>
        </div>
        <CollapsibleContent className="space-y-2 border-t border-app-border px-3 py-3">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            {(["x", "y", "width", "height", "opacity"] as const).map((field) => <NumberField key={field} field={field} value={placement[field]}
              label={{ x: m.overlays_streaming_editor_x(), y: m.overlays_streaming_editor_y(), width: m.overlays_streaming_editor_width(), height: m.overlays_streaming_editor_height(), opacity: m.overlays_streaming_editor_opacity() }[field]}
              onCommit={(value) => edit((current) => updatePlacement(current, placement.id, { [field]: value }))} />)}
            <div className="text-xs font-medium">{m.overlays_streaming_editor_monitor()}<p className="mt-2 text-sm text-app-text-muted">{monitor}</p></div>
          </div>
          {isInputMarkerWidget(placement.widget) && <InputMarkerReferenceSelect widgetTitle={title} value={placement.reference}
            onChange={(reference) => edit((current) => setPlacementReference(current, placement.id, reference))} />}
          {hasAudibleCountdown(placement.widget) && <AudibleCountdownToggle widgetTitle={title} checked={placement.audibleCountdown === true}
            onChange={(checked) => edit((current) => setPlacementAudibleCountdown(current, placement.id, checked))} />}
          {hasTrackMapZoom(placement.widget) && <TrackMapZoomSelect widgetTitle={title} value={placement.mapZoom}
            onChange={(mapZoom) => edit((current) => setPlacementMapZoom(current, placement.id, mapZoom))} />}
        </CollapsibleContent>
      </Collapsible></li>;
    })}</ul>}
    <div className="flex flex-wrap items-end gap-2">
      <label className="text-xs font-medium">{m.overlays_streaming_editor_widget()}
        <select className="mt-1 block rounded-md border border-app-border bg-app-surface px-2 py-1.5 text-sm" value={newWidget} onChange={(event) => setNewWidget(event.target.value as OverlayWidget)}>
          {OVERLAY_WIDGETS.map((widget) => <option key={widget} value={widget}>{overlayWidgetCopy(widget).title}</option>)}
        </select>
      </label>
      <Button type="button" size="sm" disabled={atLimit} onClick={() => edit((current) => addPlacement(current, newWidget, crypto.randomUUID()))}>{m.overlays_streaming_editor_add()}</Button>
      {atLimit && <p className="text-xs text-app-text-muted">{m.overlays_streaming_editor_limit_reached({ max: MAX_OVERLAY_PLACEMENTS })}</p>}
    </div>
    {remoteChanged && <p role="status" className="text-xs text-app-text-muted">{m.overlays_streaming_editor_remote_changed()}</p>}
    {save.isError && <p role="alert" className="text-sm text-destructive">{m.overlays_streaming_editor_save_error()}</p>}
    <div className="flex items-center gap-2">
      <Button type="button" size="sm" disabled={!dirty || save.isPending} onClick={() => submit()}>{save.isPending ? m.overlays_streaming_editor_saving() : m.overlays_streaming_editor_save()}</Button>
      <Button type="button" size="sm" variant="app-outline" disabled={!hasDraft || save.isPending} onClick={discard}>{m.overlays_streaming_editor_discard()}</Button>
      {dirty && <span className="text-xs text-app-text-muted">{m.overlays_streaming_editor_unsaved()}</span>}
    </div>
  </section>;
}
