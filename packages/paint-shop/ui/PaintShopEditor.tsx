import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowLeft, Undo2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { LoadingIndicator } from "@raceiq/client-ui/loading-indicator";
import type { NewPaintLayer, PaintDesign } from "../contracts";
import { AddLayerBar } from "./AddLayerBar";
import { BasePaintEditor } from "./BasePaintEditor";
import { CarStageView } from "./CarStageView";
import type { DesignSession, DesignView, PaintNotice } from "./design-session";
import { ExportDesign } from "./ExportDialog";
import { createGalleryPicture, useGalleryPicture } from "./gallery-picture";
import { WARNING_LABELS, paintErrorText } from "./labels";
import { LayerEditor } from "./LayerEditor";
import { LayerList } from "./LayerList";
import { PaintChat } from "./PaintChat";
import { createPaintStage } from "./painter/paint-stage";
import { placementAt } from "./place-layer";
import { useDesign, useLayerImages, usePaintShopCars } from "./queries";
import { PaintRequestError } from "./rpc";
import { useCarStage, type CarStageHandle, type CreatePaintStage } from "./useCarStage";
import { useDesignSession } from "./useDesignSession";

const CARD = "min-w-0 rounded-app-card bg-app-card p-4";

function noticeText(notice: PaintNotice): string {
  if (notice.kind === "adopted") return m.paint_shop_notice_adopted();
  return notice.kind === "warnings" ? notice.warnings.map((warning) => WARNING_LABELS[warning]()).join(" ") : paintErrorText(notice.code);
}

function GalleryLink() {
  return (
    <Link to="/ac-evo/paint-shop" className="inline-flex items-center gap-1.5 rounded text-app-subtext text-app-text-secondary outline-app-accent hover:text-app-text focus-visible:outline-2">
      <ArrowLeft aria-hidden="true" className="size-4" />{m.paint_shop_all_designs()}
    </Link>
  );
}

interface EditingProps {
  session: DesignSession;
  view: DesignView;
  stage: CarStageHandle["stage"];
}

function EditorHeader({ session, view, stage, carName }: EditingProps & { carName: string }) {
  const { saved, canUndo, restructuring } = view;
  return (
    <header className="min-w-0 space-y-2">
      <GalleryLink />
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold tracking-tight break-words text-app-text">{saved.name}</h1>
          <p className="text-app-subtext text-app-text-muted">{carName}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="app-outline" size="app-lg" disabled={!canUndo || restructuring} onClick={() => session.commit({ type: "undo" })}><Undo2 className="size-4" />{m.paint_shop_undo()}</Button>
          <ExportDesign session={session} stage={stage} />
        </div>
      </div>
    </header>
  );
}

interface PaintPanelProps extends EditingProps {
  selectedId: string | null;
  onSelect(layerId: string | null): void;
}

function PaintPanel({ session, view, selectedId, stage, onSelect }: PaintPanelProps) {
  const { document, notice, restructuring } = view;
  const selected = document.layers.find(({ id }) => id === selectedId);
  const settle = () => session.settle();
  const add = (layer: NewPaintLayer) => session.commit({ type: "add_layer", layer }, (result) => { if (result.layer) onSelect(result.layer.id); });
  return (
    <div className={`${CARD} space-y-5`}>
      <BasePaintEditor base={document.base} onChange={(base) => session.edit({ type: "set_base_paint", base })} onSettle={settle} />
      <section aria-labelledby="paint-shop-layers" className="space-y-2">
        <h2 id="paint-shop-layers" className="text-app-body font-semibold text-app-text">{m.paint_shop_layers()}</h2>
        <AddLayerBar facing={stage && (() => stage.facing())} disabled={restructuring} onAdd={add} />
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
    </div>
  );
}

/** The car of one design, wearing its newest paint and photographed for the gallery. */
function usePaintedCar(session: DesignSession, view: DesignView, createStage: CreatePaintStage): CarStageHandle {
  const queryClient = useQueryClient();
  const [picture] = useState(() => createGalleryPicture(session, queryClient));
  const car = useCarStage(view.saved.carId, createStage, picture);
  const images = useLayerImages(view.document);
  const { stage } = car;
  useEffect(() => stage?.show(view.document, images), [stage, view.document, images]);
  useGalleryPicture(picture, stage, view);
  return car;
}

function DesignEditor({ design, createStage }: { design: PaintDesign; createStage: CreatePaintStage }) {
  const cars = usePaintShopCars();
  const { session, view } = useDesignSession(design);
  const car = usePaintedCar(session, view, createStage);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const { stage } = car;

  const refresh = useCallback(() => session.refresh(), [session]);
  const placeAt = (at: { clientX: number; clientY: number }) => {
    const layer = view.document.layers.find(({ id }) => id === selectedId);
    const point = layer && stage?.pick(at);
    if (!point) return;
    session.commit({ type: "update_layer", layerId: layer.id, patch: { placement: placementAt(stage!.surface, point, layer.placement.side) } });
  };

  const carName = cars.data?.find(({ id }) => id === design.carId)?.name;
  return (
    <>
      <EditorHeader session={session} view={view} stage={stage} carName={carName ?? design.carId} />
      <div className="grid min-w-0 items-start gap-4 @4xl/paint-shop:grid-cols-[19rem_minmax(0,1fr)] @7xl/paint-shop:grid-cols-[19rem_minmax(0,1fr)_22rem]">
        <div className="min-w-0 @4xl/paint-shop:col-start-2 @4xl/paint-shop:row-start-1">
          <CarStageView car={car} onPoint={placeAt} />
        </div>
        <div className="min-w-0 @4xl/paint-shop:col-start-1 @4xl/paint-shop:row-start-1">
          <PaintPanel session={session} view={view} selectedId={selectedId} stage={stage} onSelect={setSelectedId} />
        </div>
        <div className="min-w-0 @4xl/paint-shop:col-span-2 @7xl/paint-shop:col-span-1">
          <PaintChat designId={design.id} carName={carName} onPainted={refresh} className="h-[32rem] @7xl/paint-shop:h-[calc(100dvh-16rem)]" />
        </div>
      </div>
    </>
  );
}

/** What stands in for the editor while there is no design to edit. */
function NoDesign({ missing, loading, onRetry }: { missing: boolean; loading: boolean; onRetry(): void }) {
  return (
    <>
      <GalleryLink />
      {loading && <div className={CARD}><LoadingIndicator label={m.paint_shop_designs_loading()} /></div>}
      {missing && <p role="alert" className={`${CARD} text-app-body text-app-text`}>{m.paint_shop_error_design_not_found()}</p>}
      {!loading && !missing && (
        <div role="alert" className={`${CARD} space-y-3`}>
          <p className="text-app-subtext text-status-danger">{m.paint_shop_designs_failed()}</p>
          <Button variant="app-outline" size="app-lg" onClick={onRetry}>{m.label_retry()}</Button>
        </div>
      )}
    </>
  );
}

/** Paint one design of an installed AC Evo car by hand or by asking the AI. */
export function PaintShopEditor({ designId, createStage = createPaintStage }: { designId: string; createStage?: CreatePaintStage }) {
  const { data: design, error, isPending, refetch } = useDesign(designId);
  const missing = error instanceof PaintRequestError && error.failure.code === "design_not_found";
  return (
    <div className="@container/paint-shop min-w-0 space-y-4">
      {design && !missing
        ? <DesignEditor key={design.id} design={design} createStage={createStage} />
        : <NoDesign missing={missing} loading={isPending} onRetry={() => void refetch()} />}
    </div>
  );
}
