import { Plus } from "lucide-react";
import { useState } from "react";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import { LoadingIndicator } from "@raceiq/client-ui/loading-indicator";
import type { DesignSummary } from "../contracts";
import { GalleryGrid, type GalleryDesign } from "./GalleryGrid";
import { requestErrorText } from "./labels";
import { NewDesignDialog } from "./NewDesignDialog";
import { useDeleteDesign, useGallery, usePaintShopCars } from "./queries";
import { designPictureUrl } from "./rpc";

const CARD = "min-w-0 rounded-app-card bg-app-card p-4";

function DeleteDesignDialog({ design, onClose, onDelete }: { design: DesignSummary; onClose(): void; onDelete(): void }) {
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{m.paint_shop_delete_design({ name: design.name })}</DialogTitle>
          <DialogDescription>{m.paint_shop_delete_design_help()}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="app-outline" onClick={onClose}>{m.common_cancel()}</Button>
          <Button variant="app-danger" onClick={onDelete}>{m.common_delete()}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Every saved design with the names and pictures its card shows. */
function useGalleryDesigns(pictureUrl: typeof designPictureUrl) {
  const gallery = useGallery();
  const cars = usePaintShopCars();
  const designs = gallery.data?.map((design): GalleryDesign => {
    const car = cars.data?.find(({ id }) => id === design.carId);
    return {
      ...design,
      carName: car?.name ?? design.carId,
      carImageUrl: car?.imageModel ? `/game-images/ac-evo/cars/ac-evo-${car.imageModel}.png` : null,
      pictureUrl: design.previewRevision === null ? null : pictureUrl(design.id, design.previewRevision),
    };
  });
  return { designs, loading: gallery.isPending, failed: gallery.isError && !gallery.data, retry: () => void gallery.refetch() };
}

/** The start page of the Paint Shop: every saved design, and the way to a new one. */
export function PaintShopGallery({ pictureUrl = designPictureUrl }: { pictureUrl?: typeof designPictureUrl }) {
  const { designs, loading, failed, retry } = useGalleryDesigns(pictureUrl);
  const remove = useDeleteDesign();
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<DesignSummary>();
  const empty = designs?.length === 0;
  const newDesign = <Button variant="app-outline" size="app-lg" onClick={() => setCreating(true)}><Plus className="size-4" />{m.paint_shop_new_design()}</Button>;
  return (
    <div className="@container/paint-shop min-w-0 space-y-4">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold tracking-tight text-app-text">{m.paint_shop_title()}</h1>
        {!empty && newDesign}
      </div>
      {remove.error && <p role="alert" className="text-app-subtext text-status-danger">{requestErrorText(remove.error)}</p>}
      {loading && <div className={CARD}><LoadingIndicator label={m.paint_shop_designs_loading()} /></div>}
      {failed && (
        <div role="alert" className={`${CARD} space-y-3`}>
          <p className="text-app-subtext text-status-danger">{m.paint_shop_designs_failed()}</p>
          <Button variant="app-outline" size="app-lg" onClick={retry}>{m.label_retry()}</Button>
        </div>
      )}
      {empty && (
        <div className={`${CARD} space-y-3`}>
          <h2 className="text-app-body font-semibold text-app-text">{m.paint_shop_gallery_empty()}</h2>
          <p className="text-app-subtext text-app-text-muted">{m.paint_shop_no_designs_help()}</p>
          {newDesign}
        </div>
      )}
      {designs && !empty && <GalleryGrid designs={designs} onDelete={setDeleting} />}
      <NewDesignDialog open={creating} initialName={m.paint_shop_design_default({ number: (designs?.length ?? 0) + 1 })} onOpenChange={setCreating} />
      {deleting && <DeleteDesignDialog design={deleting} onClose={() => setDeleting(undefined)} onDelete={() => { remove.mutate(deleting.id); setDeleting(undefined); }} />}
    </div>
  );
}
