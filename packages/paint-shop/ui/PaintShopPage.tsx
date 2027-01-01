import { Undo2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useCarsForGame } from "@raceiq/client-platform/hooks/catalog-queries";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { Label } from "@raceiq/client-ui/label";
import { LoadingIndicator } from "@raceiq/client-ui/loading-indicator";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import type { NewPaintLayer, PaintDesign, PaintDocument, PaintSide } from "../contracts";
import { AddLayerBar } from "./AddLayerBar";
import { BasePaintEditor } from "./BasePaintEditor";
import { CarStageView } from "./CarStageView";
import { DesignPicker, NewDesignForm } from "./DesignPicker";
import type { DesignSession, PaintNotice } from "./design-session";
import { ExportDesign } from "./ExportDialog";
import { WARNING_LABELS, paintErrorText } from "./labels";
import { LayerEditor } from "./LayerEditor";
import { LayerList } from "./LayerList";
import { PaintChat } from "./PaintChat";
import { createPaintStage } from "./painter/paint-stage";
import { placementAt } from "./place-layer";
import { useCreateDesign, useDeleteDesign, useDesigns, useLayerImages } from "./queries";
import { PaintRequestError } from "./rpc";
import { useCarStage, type CarStageHandle, type CreatePaintStage } from "./useCarStage";
import { useDesignSession } from "./useDesignSession";

const GAME_ID = "ac-evo";
const PLAIN_CAR: PaintDocument = { base: { color: "#ffffff", finish: "gloss" }, layers: [] };
const CARD = "min-w-0 rounded-app-card bg-app-card p-4";

export interface PaintShopSelection {
  carId: string | null;
  /** Null opens the car's newest design. */
  designId: string | null;
}

interface PaintShopPageProps {
  selection: PaintShopSelection;
  onSelectionChange(selection: PaintShopSelection): void;
  createStage?: CreatePaintStage;
}

function noticeText(notice: PaintNotice): string {
  if (notice.kind === "adopted") return m.paint_shop_notice_adopted();
  return notice.kind === "warnings" ? notice.warnings.map((warning) => WARNING_LABELS[warning]()).join(" ") : paintErrorText(notice.code);
}

interface PaintPanelProps {
  session: DesignSession;
  view: ReturnType<DesignSession["read"]>;
  selectedId: string | null;
  side: PaintSide;
  stage: CarStageHandle["stage"];
  onSelect(layerId: string | null): void;
}

function PaintPanel({ session, view, selectedId, side, stage, onSelect }: PaintPanelProps) {
  const { document, notice, restructuring, canUndo } = view;
  const selected = document.layers.find(({ id }) => id === selectedId);
  const settle = () => session.settle();
  const add = (layer: NewPaintLayer) => session.commit({ type: "add_layer", layer }, (result) => { if (result.layer) onSelect(result.layer.id); });
  return (
    <div className={`${CARD} space-y-5`}>
      <BasePaintEditor base={document.base} onChange={(base) => session.edit({ type: "set_base_paint", base })} onSettle={settle} />
      <section aria-labelledby="paint-shop-layers" className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h2 id="paint-shop-layers" className="text-app-body font-semibold text-app-text">{m.paint_shop_layers()}</h2>
          <Button variant="app-outline" size="app-md" disabled={!canUndo || restructuring} onClick={() => session.commit({ type: "undo" })}><Undo2 className="size-3.5" />{m.paint_shop_undo()}</Button>
        </div>
        <AddLayerBar side={side} disabled={!stage || restructuring} onAdd={add} />
        <LayerList
          layers={document.layers}
          selectedId={selectedId}
          disabled={restructuring}
          onSelect={onSelect}
          onReorder={(layerIds) => session.commit({ type: "reorder_layers", layerIds })}
          onRemove={(layerId) => session.commit({ type: "remove_layer", layerId })}
        />
      </section>
      {notice && <p role="status" className="text-app-label text-status-warning">{noticeText(notice)}</p>}
      {selected && <LayerEditor key={selected.id} layer={selected} onChange={(patch) => session.edit({ type: "update_layer", layerId: selected.id, patch })} onSettle={settle} />}
      <ExportDesign session={session} stage={stage} />
    </div>
  );
}

/** The designs of the picked car, the open one, and the requests that change the list. */
function useCarDesigns({ carId, designId }: PaintShopSelection, onSelectionChange: PaintShopPageProps["onSelectionChange"]) {
  const designs = useDesigns(carId);
  const create = useCreateDesign();
  const remove = useDeleteDesign();
  const pick = (next: string | null) => onSelectionChange({ carId, designId: next });
  return {
    designs,
    design: designs.data?.find(({ id }) => id === designId) ?? designs.data?.[0],
    creating: create.isPending,
    error: create.error ?? remove.error,
    pick,
    create: (name: string) => create.mutate({ carId: carId!, name }, { onSuccess: ({ id }) => pick(id) }),
    remove: (unwanted: PaintDesign) => remove.mutate(unwanted, { onSuccess: () => pick(null) }),
  };
}

function useStagePaint(stage: CarStageHandle["stage"], document: PaintDocument, images: ReturnType<typeof useLayerImages>, side: PaintSide) {
  useEffect(() => stage?.show(document, images), [stage, document, images]);
  useEffect(() => stage?.look(side), [stage, side]);
}

function CarPicker({ cars, carId, onPick }: { cars: ReturnType<typeof useCarsForGame>["data"]; carId: string | null; onPick(carId: string | null): void }) {
  return (
    <div className="flex w-full max-w-xs flex-col gap-1.5">
      <Label htmlFor="paint-shop-car" className="text-app-label text-app-text-secondary">{m.label_car()}</Label>
      <SearchSelect
        id="paint-shop-car"
        ariaLabel={m.label_car()}
        placeholder={m.tune_search_car_placeholder()}
        value={carId ?? ""}
        onChange={(next) => { if (next !== carId) onPick(next || null); }}
        options={(cars ?? []).map(({ id, name }) => ({ value: id, label: name }))}
        fallbackLabel={carId ?? undefined}
        disabled={!cars}
        clearOnOpen
      />
    </div>
  );
}

function RequestErrors({ carsFailed, error }: { carsFailed: boolean; error: Error | null }) {
  return (
    <>
      {carsFailed && <p role="alert" className="text-app-subtext text-status-danger">{m.paint_shop_cars_failed()}</p>}
      {error && <p role="alert" className="text-app-subtext text-status-danger">{paintErrorText(error instanceof PaintRequestError ? error.failure.code : undefined)}</p>}
    </>
  );
}

/** What stands in for the paint panel while the car has no design to open. */
function DesignsState({ library, car }: { library: ReturnType<typeof useCarDesigns>; car: CarStageHandle }) {
  const { designs, design, creating, create } = library;
  if (designs.isPending) return <div className={CARD}><LoadingIndicator label={m.paint_shop_designs_loading()} /></div>;
  return (
    <>
      {designs.isError && (
        <div role="alert" className={`${CARD} space-y-3`}>
          <p className="text-app-subtext text-status-danger">{m.paint_shop_designs_failed()}</p>
          <Button variant="app-outline" size="app-lg" onClick={() => void designs.refetch()}>{m.label_retry()}</Button>
        </div>
      )}
      {designs.data && !design && car.status !== "unsupported" && (
        <div className={`${CARD} space-y-3`}>
          <h2 className="text-app-body font-semibold text-app-text">{m.paint_shop_no_designs()}</h2>
          <p className="text-app-subtext text-app-text-muted">{m.paint_shop_no_designs_help()}</p>
          <NewDesignForm initialName={m.paint_shop_design_default({ number: 1 })} disabled={car.status !== "ready" || creating} onCreate={create} />
        </div>
      )}
    </>
  );
}

/** Paint an installed AC Evo car by hand or by asking the AI. */
export function PaintShopPage({ selection, onSelectionChange, createStage = createPaintStage }: PaintShopPageProps) {
  const { carId } = selection;
  const cars = useCarsForGame(GAME_ID);
  const library = useCarDesigns(selection, onSelectionChange);
  const { designs, design } = library;
  const car = useCarStage(carId, createStage);
  const { session, view } = useDesignSession(design);
  const document = view?.document ?? PLAIN_CAR;
  const images = useLayerImages(document);
  const [side, setSide] = useState<PaintSide>("left");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const { stage } = car;
  useStagePaint(stage, document, images, side);

  const refresh = useCallback(() => session?.refresh(), [session]);
  const placeAt = (at: { clientX: number; clientY: number }) => {
    const layer = document.layers.find(({ id }) => id === selectedId);
    const point = layer && stage?.pick(at);
    if (!point) return;
    session?.commit({ type: "update_layer", layerId: layer.id, patch: { placement: placementAt(stage!.surface, point, layer.placement.side) } });
  };

  const carName = cars.data?.find(({ id }) => id === carId)?.name;
  const canPaint = car.status === "ready";
  return (
    <div className="@container/paint-shop min-w-0 space-y-4">
      <h1 className="text-xl font-semibold tracking-tight text-app-text">{m.paint_shop_title()}</h1>
      <div className="flex min-w-0 flex-wrap items-end gap-4">
        <CarPicker cars={cars.data} carId={carId} onPick={(next) => onSelectionChange({ carId: next, designId: null })} />
        {design && designs.data && (
          <DesignPicker key={carId} designs={designs.data} design={design} canCreate={canPaint && !library.creating} onPick={library.pick} onCreate={library.create} onDelete={library.remove} />
        )}
      </div>
      <RequestErrors carsFailed={cars.isError} error={library.error} />
      <div className="grid min-w-0 items-start gap-4 @4xl/paint-shop:grid-cols-[19rem_minmax(0,1fr)] @7xl/paint-shop:grid-cols-[19rem_minmax(0,1fr)_22rem]">
        <div className="min-w-0 @4xl/paint-shop:col-start-2 @4xl/paint-shop:row-start-1">
          <CarStageView car={car} onPoint={placeAt} onLook={(next) => { setSide(next); stage?.look(next); }} />
        </div>
        {carId && <div className="min-w-0 @4xl/paint-shop:col-start-1 @4xl/paint-shop:row-start-1">
          <DesignsState library={library} car={car} />
          {session && view && <PaintPanel session={session} view={view} selectedId={selectedId} side={side} stage={stage} onSelect={setSelectedId} />}
        </div>}
        {design && (
          <div className="min-w-0 @4xl/paint-shop:col-span-2 @7xl/paint-shop:col-span-1">
            <PaintChat key={design.id} designId={design.id} carName={carName} onPainted={refresh} className="h-[32rem] @7xl/paint-shop:h-[calc(100dvh-16rem)]" />
          </div>
        )}
      </div>
    </div>
  );
}
