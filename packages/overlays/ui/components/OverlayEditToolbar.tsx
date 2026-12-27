import { useState, type CSSProperties, type HTMLAttributes } from "react";
import { ArrowLeft, Plus, Search, Trash2 } from "lucide-react";
import { MAX_OVERLAY_PLACEMENTS, OVERLAY_WIDGETS, hasAudibleCountdown, hasTrackMapZoom, isInputMarkerWidget, type OverlayWidget } from "../../contracts/layout";
import type { OverlayHost } from "../hooks/useOverlayHost";
import type { OverlayLayoutDraft } from "../hooks/useOverlayLayout";
import { layoutLabel, overlayGameName } from "../lib/overlay-layout-copy";
import { addPlacement, canAddPlacement, removePlacement, setPlacementAudibleCountdown, setPlacementMapZoom, setPlacementMapZoomLevel, setPlacementReference, updatePlacement } from "../lib/overlay-layout-edit";
import { AudibleCountdownToggle } from "./AudibleCountdownToggle";
import { TrackMapZoomSelect } from "./TrackMapZoomSelect";
import { InputMarkerReferenceSelect } from "./InputMarkerReferenceSelect";
import { overlayWidgetAvailability, overlayWidgetCopy } from "./overlay-widget-copy";
import { OverlaySaveStatus } from "./OverlaySaveStatus";
import { OverlayWidgetPreview } from "./OverlayWidgetPreview";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { Input } from "@raceiq/client-ui/input";
import { Switch } from "@raceiq/client-ui/switch";

const TOOLBAR_LIST_MAX_HEIGHT = 560;

type OverlayLoadState = "loading" | "failed" | "loaded";

function matchesWidgetSearch(widget: OverlayWidget, search: string): boolean {
  const needle = search.trim().toLocaleLowerCase();
  if (needle === "") return true;
  const copy = overlayWidgetCopy(widget);
  return `${copy.title} ${copy.explain}`.toLocaleLowerCase().includes(needle);
}

function WidgetSearch({ value, onChange, autoFocus }: { value: string; onChange: (value: string) => void; autoFocus?: boolean }) {
  return <div className="relative">
    <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-app-text-muted" />
    <Input type="search" autoFocus={autoFocus} className="pl-8" value={value} placeholder={m.overlays_toolbar_search_widgets()}
      aria-label={m.overlays_toolbar_search_widgets()} onChange={(event) => onChange(event.target.value)} />
  </div>;
}

function WidgetCatalog({ unit, onBack, onPick }: { unit: OverlayLayoutDraft["layout"]["unit"]; onBack: () => void; onPick: (widget: OverlayWidget) => void }) {
  const [search, setSearch] = useState("");
  const widgets = OVERLAY_WIDGETS.filter((widget) => matchesWidgetSearch(widget, search));
  return <section aria-label={m.overlays_toolbar_catalog_title()} className="space-y-2">
    <div className="flex items-center gap-2">
      <Button type="button" size="sm" variant="app-ghost" onClick={onBack}><ArrowLeft className="size-3.5" />{m.overlays_toolbar_back()}</Button>
      <h2 className="text-sm font-semibold">{m.overlays_toolbar_catalog_title()}</h2>
    </div>
    <WidgetSearch value={search} onChange={setSearch} autoFocus />
    {widgets.length === 0 && <p className="text-sm text-app-text-muted">{m.overlays_toolbar_search_empty()}</p>}
    <ul className="grid grid-cols-2 gap-3">{widgets.map((widget) => {
      const copy = overlayWidgetCopy(widget);
      return <li key={widget} className="min-w-0">
        <button type="button" className="flex h-full w-full flex-col gap-2 rounded-lg border border-app-border bg-app-surface p-3 text-left hover:border-app-accent hover:bg-app-surface-hover"
          onClick={() => onPick(widget)}>
          <span className="block text-sm font-semibold text-app-text">{copy.title}</span>
          <OverlayWidgetPreview config={{ widget, unit }} />
          <span className="block text-xs text-app-text-muted">{copy.explain}</span>
          <span className="mt-auto block text-xs text-app-text-muted">{overlayWidgetAvailability(widget)}</span>
        </button>
      </li>;
    })}</ul>
  </section>;
}

function PlacementList({ placements, edit }: { placements: OverlayLayoutDraft["layout"]["placements"]; edit: OverlayLayoutDraft["edit"] }) {
  const [search, setSearch] = useState("");
  if (placements.length === 0) return null;
  const visible = placements.filter((placement) => matchesWidgetSearch(placement.widget, search));
  return <div className="space-y-2">
    <WidgetSearch value={search} onChange={setSearch} />
    {visible.length === 0 && <p className="text-sm text-app-text-muted">{m.overlays_toolbar_search_empty()}</p>}
    <ul className="space-y-2">{visible.map((placement) => {
    const title = overlayWidgetCopy(placement.widget).title;
    return <li key={placement.id} className="flex flex-wrap items-center gap-2 rounded-md border border-app-border bg-app-surface px-3 py-2">
      <span className="min-w-0 flex-1 truncate text-sm font-medium">{title}</span>
      <Switch aria-label={`${m.overlays_streaming_editor_enabled()}: ${title}`} checked={placement.enabled}
        onCheckedChange={(checked) => edit((current) => updatePlacement(current, placement.id, { enabled: checked }))} />
      <Button type="button" size="icon-sm" variant="app-ghost" aria-label={`${m.overlays_streaming_editor_remove()}: ${title}`}
        onClick={() => edit((current) => removePlacement(current, placement.id))}><Trash2 className="size-3.5" /></Button>
      {isInputMarkerWidget(placement.widget) && <InputMarkerReferenceSelect className="basis-full" widgetTitle={title} value={placement.reference}
        onChange={(reference) => edit((current) => setPlacementReference(current, placement.id, reference))} />}
      {hasAudibleCountdown(placement.widget) && <AudibleCountdownToggle className="basis-full" widgetTitle={title} checked={placement.audibleCountdown === true}
        onChange={(checked) => edit((current) => setPlacementAudibleCountdown(current, placement.id, checked))} />}
      {hasTrackMapZoom(placement.widget) && <TrackMapZoomSelect className="basis-full" widgetTitle={title} value={placement.mapZoom}
        onChange={(mapZoom) => edit((current) => setPlacementMapZoom(current, placement.id, mapZoom))} 
        level={placement.mapZoomLevel} onLevelChange={(level) => edit((current) => setPlacementMapZoomLevel(current, placement.id, level))} />}
    </li>;
    })}</ul>
  </div>;
}

function ToolbarBody({ draft, loadState, catalogOpen, onCatalogOpenChange }: { draft: OverlayLayoutDraft; loadState: OverlayLoadState; catalogOpen: boolean; onCatalogOpenChange: (open: boolean) => void }) {
  const { document, layout, edit } = draft;
  if (!document && loadState === "loading") return <p className="text-sm text-app-text-muted">{m.overlays_streaming_editor_loading()}</p>;
  if (!document && loadState === "failed") return <p className="text-sm text-app-text-muted">{m.overlays_streaming_editor_load_error()}</p>;
  if (!document) return <p className="text-sm text-app-text-muted">{m.overlays_toolbar_no_game()}</p>;
  if (catalogOpen) {
    return <WidgetCatalog unit={layout.unit} onBack={() => onCatalogOpenChange(false)}
      onPick={(widget) => { edit((current) => addPlacement(current, widget, crypto.randomUUID())); onCatalogOpenChange(false); }} />;
  }
  const atLimit = !canAddPlacement(layout);
  return <div className="space-y-3">
    <Button type="button" size="sm" variant="app-primary" className="w-full" disabled={atLimit} onClick={() => onCatalogOpenChange(true)}><Plus className="size-3.5" />{m.overlays_toolbar_add()}</Button>
    {atLimit && <p className="text-xs text-app-text-muted">{m.overlays_streaming_editor_limit_reached({ max: MAX_OVERLAY_PLACEMENTS })}</p>}
    {layout.placements.length === 0 && <p className="text-sm text-app-text-muted">{m.overlays_streaming_editor_empty()}</p>}
    <PlacementList placements={layout.placements} edit={edit} />
  </div>;
}

/**
 * Edit-mode panel drawn inside the overlay canvas next to the game overlays. Widgets are moved and
 * resized by dragging them on the canvas; this panel adds widgets from the catalog, shows, hides or
 * removes them, and saves. The canvas positions the panel and wires `headerProps` to drag it.
 */
export function OverlayEditToolbar({ draft, loadState, host, style, maxHeight, headerProps }: {
  draft: OverlayLayoutDraft;
  loadState: OverlayLoadState;
  host: OverlayHost;
  style?: CSSProperties;
  /** Tallest the panel may grow, in CSS pixels, so it stays on screen; the body scrolls past it. */
  maxHeight: number;
  headerProps?: HTMLAttributes<HTMLElement>;
}) {
  const { document, save, activate, dirty, hasDraft, discard, submit } = draft;
  const [catalogOpen, setCatalogOpen] = useState(false);
  const busy = save.isPending || activate.isPending || host.isPending;

  function done() {
    if (dirty) submit(() => host.setEditing(false));
    else host.setEditing(false);
  }

  const body = <ToolbarBody draft={draft} loadState={loadState} catalogOpen={catalogOpen} onCatalogOpenChange={setCatalogOpen} />;
  return <aside style={{ ...style, maxHeight: catalogOpen ? maxHeight : Math.min(TOOLBAR_LIST_MAX_HEIGHT, maxHeight) }}
    className={`pointer-events-auto absolute z-50 flex flex-col overflow-hidden rounded-lg border border-app-border bg-app-bg text-app-text shadow-2xl ${catalogOpen ? "w-[760px] -translate-x-[190px]" : "w-[380px]"}`}>
    <header {...headerProps} className={`border-b border-app-border p-3 ${headerProps?.className ?? ""}`}>
      <h1 className="text-sm font-semibold">{m.overlays_toolbar_title()}</h1>
      {document && <p className="mt-1 text-xs font-medium">{m.overlays_toolbar_editing({ name: layoutLabel(document.selection, document.name), game: overlayGameName(document.gameId) })}</p>}
      <p className="mt-1 text-xs text-app-text-muted">{m.overlays_toolbar_hint()}</p>
    </header>
    <div className="min-h-0 flex-1 overflow-y-auto p-3">{body}</div>
    <footer className="space-y-2 border-t border-app-border p-3">
      <OverlaySaveStatus draft={draft} />
      {document && !document.active && <Button type="button" size="sm" variant="app-primary" disabled={busy} onClick={draft.use}>{m.overlays_presets_use_for({ game: overlayGameName(document.gameId) })}</Button>}
      {dirty && <p className="text-xs text-app-text-muted">{m.overlays_streaming_editor_unsaved()}</p>}
      <div className="flex items-center gap-2">
        <Button type="button" size="sm" variant="app-primary" disabled={!dirty || busy} onClick={() => submit()}>{save.isPending ? m.overlays_streaming_editor_saving() : m.overlays_streaming_editor_save()}</Button>
        <Button type="button" size="sm" variant="app-outline" disabled={!hasDraft || busy} onClick={discard}>{m.overlays_streaming_editor_discard()}</Button>
        <Button type="button" size="sm" variant="app-outline" className="ml-auto" disabled={busy} onClick={done}>{m.overlays_toolbar_done()}</Button>
      </div>
    </footer>
  </aside>;
}
